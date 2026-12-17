// =====================================================================
//  CLIENT AUDIO LEGGERO (Web Audio API, nessuna sintesi nel browser)
//  La musica è generata da Stable Audio 3 sul server (cartella server/).
//  Il browser:
//  - chiede al server una "radio" infinita per ogni ancora dello spazio;
//  - scarica le clip pronte e le concatena con un crossfade;
//  - spazializza ogni radio in 3D (PannerNode HRTF) nel punto dell'ancora;
//  - mescola le radio in base a distanza e direzione dello sguardo
//    (smoothing IIR dei pesi, come nel motore precedente).
// =====================================================================

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Indirizzo del server audio: ?server=http://ip:8787, oppure VITE_AUDIO_SERVER_URL,
// altrimenti la stessa origine della pagina (server Python o proxy di Vite).
const params = new URLSearchParams(location.search);
const SERVER = (params.get('server') || import.meta.env?.VITE_AUDIO_SERVER_URL || '').replace(/\/+$/, '');
const api = path => `${SERVER}${path}`;
export const serverLabel = SERVER || location.origin;

// Codice d'accesso (server avviato con --public o --access-code): arriva nel link
// come ?code=..., oppure lo scrive il visitatore. Il browser lo ricorda e lo
// toglie dalla barra degli indirizzi.
const CODE_KEY = 'remembering.accessCode';
let accessCode = '';
try { accessCode = localStorage.getItem(CODE_KEY) || ''; } catch { /* storage bloccato */ }
if (params.has('code')) {
  setAccessCode(params.get('code'));
  params.delete('code');
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);
}

export function setAccessCode(code) {
  accessCode = (code || '').trim();
  try {
    if (accessCode) localStorage.setItem(CODE_KEY, accessCode);
    else localStorage.removeItem(CODE_KEY);
  } catch { /* storage bloccato */ }
}
const codeHeaders = () => (accessCode ? { 'X-Access-Code': accessCode } : {});

const POLL_MS = 1500;
const POLL_FAST_MS = 400;       // polling rapido finché non arrivano le prime clip di tutte le ancore
const SCHED_MS = 250;
const LOOKAHEAD = 2.0;          // s: quando programmare la clip successiva
const FIRST_FADE = 0.6;         // s: fade-in della prima clip di ogni ancora
const PRESENCE = 0.12;          // le ancore lontane restano udibili, piano e ovattate
const FAR_CUTOFF = 900;         // Hz, lontano
const NEAR_CUTOFF = 16000;      // Hz, vicino

let ctx = null;
let master = null;
let reverbSend = null;
let convolver = null;
let crossfade = 6;

let session = null;             // { id, onState, pollTimer, failures, lastState }
const channels = new Map();     // anchorId -> canale audio
let schedTimer = null;
let rampTimer = 0;

// ---------------------------------------------------------------- server
async function fetchJSON(path, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(api(path), {
      ...options,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...codeHeaders(), ...(options.headers || {}) },
    });
    if (!res.ok) {
      let detail = '';
      try {
        const d = (await res.json()).detail;
        detail = Array.isArray(d) ? d.map(x => `${(x.loc || []).join('.')}: ${x.msg}`).join('; ') : (d || '');
      } catch { /* ignore */ }
      const err = new Error(detail || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function checkServer() {
  try {
    return await fetchJSON('/api/health', { cache: 'no-store' }, 4000);
  } catch (err) {
    return { ok: false, unreachable: true, error: err.name === 'AbortError' ? 'timeout' : err.message };
  }
}

function stopRemote(id) {
  if (!id) return;
  // sendBeacon non può aggiungere header: il codice va nell'indirizzo.
  const url = api(`/api/sessions/${id}/stop`) + (accessCode ? `?code=${encodeURIComponent(accessCode)}` : '');
  try {
    if (navigator.sendBeacon && navigator.sendBeacon(url, '')) return;
  } catch { /* ignore */ }
  fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
}
addEventListener('pagehide', () => stopRemote(session?.id));

// ----------------------------------------------------------- grafo audio
function makeImpulse(seconds) {
  const rate = ctx.sampleRate;
  const len = Math.max(1, Math.floor(rate * seconds));
  const buf = ctx.createBuffer(2, len, rate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
  }
  return buf;
}

function ensureContext() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  ctx = new AC({ latencyHint: 'playback' });
  const comp = new DynamicsCompressorNode(ctx, { threshold: -14, knee: 10, ratio: 3, attack: 0.01, release: 0.4 });
  comp.connect(ctx.destination);
  master = new GainNode(ctx, { gain: 0 });          // il volume sale solo quando si entra nello spazio (resumeAudio)
  master.connect(comp);
  convolver = new ConvolverNode(ctx, { buffer: makeImpulse(3.0) });
  convolver.connect(master);
  reverbSend = new GainNode(ctx, { gain: 0.22 });
  reverbSend.connect(convolver);
  return ctx;
}

export async function unlockAudio() {
  ensureContext();
  if (ctx.state !== 'running') await ctx.resume();
}

// Riverbero del luogo: più grande e più aperto = coda più lunga (le clip hanno già il loro).
function setRoom(spaceFeatures) {
  if (!ctx || !spaceFeatures) return;
  const decay = clamp((spaceFeatures.reverbSuggested?.decay ?? 4) * 0.6, 1.2, 5.5);
  convolver.buffer = makeImpulse(decay);
  const wet = clamp(0.12 + (spaceFeatures.open ?? 0.5) * 0.22, 0.1, 0.36);
  reverbSend.gain.setTargetAtTime(wet, ctx.currentTime, 0.5);
}

function rampParam(param, value, timeConstant = 0.12) {
  const now = ctx.currentTime;
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
  param.setTargetAtTime(value, now, timeConstant);
}

// Crossfade a potenza quasi costante con due rampe lineari (0.707 a metà).
function fade(param, from, to, t, dur) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else { param.cancelScheduledValues(t); }
  param.setValueAtTime(from, t);
  param.linearRampToValueAtTime(from + (to - from) * (to > from ? 0.707 : 0.293), t + dur / 2);
  param.linearRampToValueAtTime(to, t + dur);
}

function createChannel(a) {
  const pos = a.pos;
  const panner = new PannerNode(ctx, {
    panningModel: 'HRTF',
    distanceModel: 'inverse',
    refDistance: 1.4,
    maxDistance: Math.max(20, (a.radius || 6) * 3),
    rolloffFactor: 0.35,
    positionX: pos[0], positionY: pos[1], positionZ: pos[2],
  });
  const gain = new GainNode(ctx, { gain: 0 });
  const filter = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: FAR_CUTOFF, Q: 0.4 });
  const send = new GainNode(ctx, { gain: 0.35 });
  // Presa per l'analisi del ritmo: prima del filtro e del volume di distanza,
  // così i pallini seguono la musica dell'ancora anche quando è lontana.
  const tap = new GainNode(ctx, { gain: 1 });
  const analyser = new AnalyserNode(ctx, { fftSize: 1024, smoothingTimeConstant: 0 });
  tap.connect(filter);
  tap.connect(analyser);
  filter.connect(gain);
  gain.connect(panner);
  panner.connect(master);
  panner.connect(send);
  send.connect(reverbSend);
  return {
    id: a.id,
    pos,
    radius: clamp(Number(a.radius) || 6, 2, 40),
    title: a.title || a.id,
    panner, gain, filter, send, tap, analyser,
    beat: newBeatState(analyser),
    clips: new Map(),            // index -> { index, url, seconds, buffer, loading, failed }
    playing: [],                 // clip in riproduzione/programmate
    lastIndex: -1,               // ultima clip programmata (della sessione corrente)
    switchPending: false,        // nuova sessione: passa alla sua prima clip appena pronta
    smoothW: 0,
    targetW: 0,
    energy: 0.7,
  };
}

function disposeChannel(ch, fadeSec = 0.6) {
  const now = ctx.currentTime;
  for (const p of ch.playing) {
    try { fade(p.gain.gain, p.gain.gain.value, 0, now, fadeSec); p.src.stop(now + fadeSec + 0.05); } catch { /* ignore */ }
  }
  setTimeout(() => {
    for (const n of [ch.tap, ch.analyser, ch.filter, ch.gain, ch.panner, ch.send]) { try { n.disconnect(); } catch { /* ignore */ } }
  }, (fadeSec + 0.2) * 1000);
}

// ------------------------------------------------------- clip e scheduler
// Le clip arrivano compresse (MP3, ~1 MB/min) e vengono decodificate solo poco
// prima di servire: un minuto decodificato occupa ~23 MB, così il browser ne
// tiene al massimo un paio per ancora.
const DECODE_AHEAD = 12;        // s prima del crossfade

async function fetchClip(ch, clip, sessionId) {
  clip.loading = true;
  let loaded = false;
  try {
    const res = await fetch(api(clip.url), { cache: 'no-store', headers: codeHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    if (session?.id === sessionId) {
      clip.bytes = bytes;
      loaded = true;
    }
  } catch (err) {
    clip.failed = (clip.failed || 0) + 1;
    console.warn(`Clip #${clip.index} not downloaded:`, err.message || err);
  } finally {
    clip.loading = false;
  }
  if (loaded) prepareClips(ch);
}

async function decodeClip(ch, clip, sessionId) {
  clip.decoding = true;
  let decoded = false;
  try {
    const bytes = clip.bytes;
    clip.bytes = null;                      // decodeAudioData stacca l'ArrayBuffer
    const buffer = await ctx.decodeAudioData(bytes);
    if (session?.id === sessionId) {
      clip.buffer = buffer;
      decoded = true;
    }
  } catch (err) {
    clip.failed = (clip.failed || 0) + 1;
    console.warn(`Clip #${clip.index} not decoded:`, err.message || err);
  } finally {
    clip.decoding = false;
  }
  if (decoded) scheduleChannel(ch);
}

// Ultima clip programmata della sessione corrente (-1 finché non si passa alla nuova).
const baseIndex = ch => (ch.switchPending ? -1 : ch.lastIndex);

function prepareClips(ch) {
  if (!session) return;
  const base = baseIndex(ch);
  const pending = [...ch.clips.values()]
    .filter(c => c.index > base && c.index <= base + 2 && (c.failed || 0) < 3)
    .sort((x, y) => x.index - y.index);
  // 1. scarica in anticipo i byte compressi
  let inFlight = pending.filter(c => c.loading).length;
  for (const c of pending) {
    if (inFlight >= 2) break;
    if (!c.bytes && !c.buffer && !c.loading && !c.decoding) { inFlight++; fetchClip(ch, c, session.id); }
  }
  // 2. decodifica solo la prossima, quando si avvicina il suo momento
  const next = pending.find(c => c.bytes || c.buffer || c.decoding);
  if (!next || next.buffer || next.decoding || !next.bytes) return;
  const cur = ch.playing[ch.playing.length - 1];
  if (!cur || ch.switchPending || ctx.currentTime >= cur.end - crossfade - DECODE_AHEAD) {
    decodeClip(ch, next, session.id);
  }
}

function nextReady(ch, after) {
  let best = null;
  for (const c of ch.clips.values()) {
    if (c.index > after && (c.failed || 0) < 3 && (!best || c.index < best.index)) best = c;
  }
  return best?.buffer ? best : null;       // in ordine: non saltare una clip non ancora pronta
}

function startClip(ch, clip, t, prev) {
  const src = new AudioBufferSourceNode(ctx, { buffer: clip.buffer });
  const g = new GainNode(ctx, { gain: 0 });
  src.connect(g);
  g.connect(ch.tap);
  const fadeIn = prev ? crossfade : FIRST_FADE;
  fade(g.gain, 0, 1, t, fadeIn);
  if (prev) {
    fade(prev.gain.gain, 1, 0, t, crossfade);
    try { prev.src.stop(t + crossfade + 0.05); } catch { /* ignore */ }
    prev.end = Math.min(prev.end, t + crossfade);
  }
  src.start(t);
  const item = { src, gain: g, start: t, end: t + clip.buffer.duration, index: clip.index, buffer: clip.buffer };
  src.onended = () => {
    try { src.disconnect(); g.disconnect(); } catch { /* ignore */ }
    ch.playing = ch.playing.filter(p => p !== item);
  };
  ch.playing.push(item);
  ch.lastIndex = Math.max(ch.lastIndex, clip.index);
  // Le clip già programmate vivono nella loro sorgente: il resto si può liberare.
  for (const c of [...ch.clips.values()]) if (c.index <= ch.lastIndex) ch.clips.delete(c.index);
}

function scheduleChannel(ch) {
  const now = ctx.currentTime;
  const cur = ch.playing[ch.playing.length - 1];

  if (ch.switchPending) {
    const first = nextReady(ch, -1);
    if (first) {
      ch.switchPending = false;
      ch.lastIndex = -1;
      startClip(ch, first, now + 0.03, cur);
      return;
    }
  }

  if (!cur) {
    const first = nextReady(ch, ch.lastIndex);
    if (first) startClip(ch, first, now + 0.03, null);
    return;
  }

  const startAt = cur.end - crossfade;
  if (now < startAt - LOOKAHEAD) return;
  // La clip successiva non è ancora arrivata? Ripeti quella corrente: mai silenzio.
  const next = (!ch.switchPending && nextReady(ch, ch.lastIndex))
    || { index: cur.index, buffer: cur.buffer, repeat: true };
  startClip(ch, next, Math.max(startAt, now + 0.05), cur);
}

function schedulerTick() {
  if (!ctx || !session) return;
  for (const ch of channels.values()) {
    prepareClips(ch);
    scheduleChannel(ch);
  }
}

// ------------------------------------------------------------ sessione
function applyState(state) {
  if (!session || state.id !== session.id) return;
  session.lastState = state;
  if (Number.isFinite(state.crossfade)) crossfade = clamp(state.crossfade, 1, 15);
  for (const st of state.streams || []) {
    const ch = channels.get(st.id);
    if (!ch) continue;
    ch.title = st.title || ch.title;
    // Energia chiesta dal server nel prompt ("Low/Medium/High energy"): quanto la musica
    // può muovere i pallini. Un ambient a bassa energia li sfiora appena.
    const m = /\b(low|medium|high)\s+energy\b/i.exec(st.prompt || '');
    if (m) ch.energy = { low: 0.3, medium: 0.7, high: 1 }[m[1].toLowerCase()];
    const base = baseIndex(ch);
    let added = false;
    for (const c of st.clips || []) {
      if (!ch.clips.has(c.index) && c.index > base) {
        ch.clips.set(c.index, { index: c.index, url: c.url, seconds: c.seconds, bytes: null, buffer: null });
        added = true;
      }
    }
    if (added) prepareClips(ch);
  }
  session.onState?.(state);
}

function needsFastPoll(state) {
  if (!state) return true;
  if (state.status === 'queued' || state.status === 'composing') return true;
  const streams = state.streams || [];
  return streams.length > 0 && streams.some(st => !(st.clips && st.clips.length));
}

function scheduleNextPoll() {
  if (!session) return;
  if (session.pollTimer) clearTimeout(session.pollTimer);
  const delay = needsFastPoll(session.lastState) ? POLL_FAST_MS : POLL_MS;
  session.pollTimer = setTimeout(poll, delay);
}

async function poll() {
  if (!session) return;
  const id = session.id;
  session.pollTimer = null;
  const played = {}, weights = {};
  for (const ch of channels.values()) {
    if (!ch.switchPending && ch.lastIndex >= 0) played[ch.id] = ch.lastIndex;
    weights[ch.id] = +ch.smoothW.toFixed(3);
  }
  try {
    const state = await fetchJSON(`/api/sessions/${id}/poll`, {
      method: 'POST',
      body: JSON.stringify({ played, weights }),
    }, 8000);
    if (session?.id !== id) return;
    session.failures = 0;
    applyState(state);
    if (state.status === 'error' || state.status === 'stopped') {
      stopPolling();
      return;
    }
  } catch (err) {
    if (session?.id !== id) return;
    session.failures = (session.failures || 0) + 1;
    if (err.status === 404 || err.status === 401) {
      stopPolling();
      session.onState?.({ id, status: 'lost', message: err.status === 401
        ? 'Access code no longer valid: enter it again'
        : 'Session expired on the server: the music will be generated again' });
      return;
    } else if (session.failures >= 2) {
      session.onState?.({ ...(session.lastState || {}), id, status: 'offline', message: 'Audio server unreachable' });
    }
  }
  if (session?.id === id) scheduleNextPoll();
}

function stopPolling() {
  if (session?.pollTimer) clearTimeout(session.pollTimer);
  if (session) session.pollTimer = null;
}

/**
 * Chiede al server la musica per questo spazio. Se c'è già musica, continua a
 * suonare finché le prime clip della nuova sessione non sono pronte.
 */
export async function startSession({ memoryText, spaceFeatures, anchors, images, onState }) {
  ensureContext();
  const state = await fetchJSON('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({
      memoryText,
      spaceFeatures,
      anchors: anchors.map(a => ({ id: a.id, title: a.title, features: a.features })),
      images,
      replaces: session?.id || null,   // libera subito il posto della musica precedente
    }),
  }, 30000);

  const oldId = session?.id;
  stopPolling();
  session = { id: state.id, onState, pollTimer: null, failures: 0, lastState: null };
  if (oldId) stopRemote(oldId);

  const ids = new Set(anchors.map(a => a.id));
  for (const [id, ch] of channels) {
    if (!ids.has(id)) { disposeChannel(ch); channels.delete(id); }
  }
  for (const a of anchors) {
    let ch = channels.get(a.id);
    if (ch && ch.pos.every((v, i) => Math.abs(v - a.pos[i]) < 1e-3)) {
      ch.clips.clear();
      ch.switchPending = ch.playing.length > 0;
      if (!ch.switchPending) ch.lastIndex = -1;
    } else {
      if (ch) disposeChannel(ch);
      ch = createChannel(a);
      channels.set(a.id, ch);
    }
  }
  setRoom(spaceFeatures);
  applyState(state);
  scheduleNextPoll();
  if (!schedTimer) schedTimer = setInterval(schedulerTick, SCHED_MS);
  return state;
}

export function hasSession() {
  return !!session;
}

// ------------------------------------------------- pausa (schermata iniziale)
// Tornando al menu la musica sfuma e si ferma: il contesto audio viene sospeso, così le clip
// restano esattamente dove sono. La sessione sul server resta viva (il polling continua e,
// non avanzando la riproduzione, il server smette di generare oltre le clip già pronte):
// rientrando senza cambiare nulla la musica riprende dallo stesso punto, nello stesso stile,
// senza nuova generazione. Dopo IDLE_DISPOSE_MS di pausa la sessione viene chiusa.
const PAUSE_FADE = 1.6;               // s: fade-out quando si torna al menu
const RESUME_FADE = 2.2;              // s: fade-in quando si rientra
const IDLE_DISPOSE_MS = 10 * 60 * 1000;
let paused = false;
let pauseTimer = 0;
let idleTimer = 0;
const MASTER_GAIN = 0.9;

function rampMaster(to, seconds) {
  if (!ctx || !master) return;
  const g = master.gain, now = ctx.currentTime;
  if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(now); else g.cancelScheduledValues(now);
  g.setValueAtTime(g.value, now);
  g.linearRampToValueAtTime(to, now + seconds);
}

export function pauseAudio() {
  if (!ctx || paused || !channels.size) return;
  paused = true;
  clearTimeout(pauseTimer);
  rampMaster(0, PAUSE_FADE);
  pauseTimer = setTimeout(() => { if (paused && ctx.state === 'running') ctx.suspend().catch(() => {}); }, PAUSE_FADE * 1000 + 100);
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (paused) disposeAudio(); }, IDLE_DISPOSE_MS);
}

// fresh = true: la musica sta per essere rigenerata, quella vecchia non deve più suonare
export async function resumeAudio({ fresh = false } = {}) {
  ensureContext();
  clearTimeout(pauseTimer);
  clearTimeout(idleTimer);
  if (fresh) {
    for (const ch of channels.values()) disposeChannel(ch, 0.05);
    channels.clear();
  }
  if (ctx.state !== 'running') await ctx.resume();
  paused = false;
  rampMaster(MASTER_GAIN, RESUME_FADE);
}

export function disposeAudio() {
  clearTimeout(pauseTimer);
  clearTimeout(idleTimer);
  paused = false;
  const id = session?.id;
  stopPolling();
  session = null;
  if (id) stopRemote(id);
  if (ctx) for (const ch of channels.values()) disposeChannel(ch, 0.45);
  channels.clear();
  if (schedTimer) { clearInterval(schedTimer); schedTimer = null; }
}

// ------------------------------------------------------- frame by frame
// ------------------------------------------------------ ritmo per i pallini
// Ogni ancora ha un AnalyserNode. A ogni frame si misurano:
//  - level:  inviluppo del volume, normalizzato (anche la musica quieta si muove)
//  - beat:   impulso 0..1 sui colpi nei bassi (onset), che decade in fretta
//  - age:    secondi dall'ultimo colpo (per l'onda che parte dall'ancora)
//  - rhythm: 0..1, quanto gli attacchi nei bassi si ripetono a un periodo fisso
//            (autocorrelazione: musica ritmica ~1, ambient e note sparse ~0)
//  - hit:    forza dell'ultimo colpo già pesata per rhythm
//  - fronts: gli ultimi FRONTS colpi [{ age, hit }]: ogni fronte d'onda viaggia
//            per conto suo e non sparisce quando ne parte uno nuovo
const BEAT_MIN_GAP = 0.28;      // s: al massimo ~210 colpi al minuto
const BEAT_DECAY = 7;           // 1/s: quanto in fretta si spegne l'impulso
const FRONTS = 8;               // fronti d'onda vivi insieme per ancora (anche a 200 BPM
                                // il più vecchio, quando viene sostituito, è già spento)
const FLUX_RATE = 50;           // campioni al secondo della curva degli attacchi
const FLUX_LEN = 200;           // 4 s di storia

function newBeatState(analyser) {
  return {
    freq: new Float32Array(analyser.frequencyBinCount),
    time: new Float32Array(analyser.fftSize),
    env: 0, peak: 1e-4,          // inviluppo del volume e suo massimo recente
    low: 0, lowMean: 0, lowVar: 0,
    level: 0, beat: 0, age: 99, sinceBeat: 99,
    flux: new Float32Array(FLUX_LEN), fluxPos: 0, fluxAcc: 0, fluxClock: 0, acfClock: 0,
    rhythm: 0, hit: 0,
    fronts: Array.from({ length: FRONTS }, () => ({ age: 99, hit: 0 })),
    frontNext: 0,
  };
}

function analyzeChannel(ch, dt) {
  const b = ch.beat;
  for (const f of b.fronts) f.age = Math.min(f.age + dt, 99);
  if (!ch.playing.length) {
    b.level *= Math.exp(-dt * 3);
    b.beat *= Math.exp(-dt * BEAT_DECAY);
    b.age += dt;
    b.sinceBeat += dt;
    b.rhythm *= Math.exp(-dt / 3);
    return;
  }
  const a = ch.analyser;
  // Volume (RMS) con attacco rapido e rilascio lento, normalizzato sul massimo recente.
  a.getFloatTimeDomainData(b.time);
  let sum = 0;
  for (let i = 0; i < b.time.length; i += 2) sum += b.time[i] * b.time[i];
  const rms = Math.sqrt(sum / (b.time.length / 2));
  const k = rms > b.env ? 1 - Math.exp(-dt / 0.03) : 1 - Math.exp(-dt / 0.18);
  b.env += (rms - b.env) * k;
  b.peak = Math.max(b.env, b.peak * Math.exp(-dt / 8), 0.01);
  // Solo la parte sopra il "fondo" della traccia: così il respiro segue le dinamiche.
  b.level = clamp((b.env / b.peak - 0.45) / 0.55, 0, 1);

  // Energia dei bassi (~40-190 Hz): un colpo è un salto sopra la media recente.
  a.getFloatFrequencyData(b.freq);
  const binHz = ctx.sampleRate / a.fftSize;
  const lo = Math.max(1, Math.floor(40 / binHz));
  const hi = Math.max(lo + 1, Math.ceil(190 / binHz));
  let low = 0;
  for (let i = lo; i <= hi; i++) low += Math.pow(10, b.freq[i] / 20);
  low /= (hi - lo + 1);
  const rise = low - b.low;
  b.low = low;
  const m = 1 - Math.exp(-dt / 1.2);
  const dev = low - b.lowMean;
  b.lowMean += dev * m;
  b.lowVar += (dev * dev - b.lowVar) * m;
  const threshold = b.lowMean + 1.3 * Math.sqrt(b.lowVar);

  b.sinceBeat += dt;
  b.age += dt;
  b.beat *= Math.exp(-dt * BEAT_DECAY);
  if (low > threshold && rise > 0 && b.sinceBeat > BEAT_MIN_GAP && low > b.lowMean * 1.15) {
    const strength = clamp((low - b.lowMean) / (Math.sqrt(b.lowVar) * 3 + 1e-6), 0.35, 1);
    b.beat = Math.max(b.beat, strength);
    b.hit = strength * b.rhythm * b.rhythm;
    const f = b.fronts[b.frontNext];          // sostituisce il fronte più vecchio
    f.age = 0;
    f.hit = b.hit;
    b.frontNext = (b.frontNext + 1) % FRONTS;
    b.sinceBeat = 0;
    b.age = 0;
  }

  // Curva degli attacchi (solo le salite dell'energia dei bassi), campionata a 50 Hz.
  b.fluxAcc += Math.max(0, rise);
  b.fluxClock += dt;
  while (b.fluxClock >= 1 / FLUX_RATE) {
    b.fluxClock -= 1 / FLUX_RATE;
    b.flux[b.fluxPos] = b.fluxAcc;
    b.fluxPos = (b.fluxPos + 1) % FLUX_LEN;
    b.fluxAcc = 0;
  }
  // Ogni 0.25 s: autocorrelazione tra 0.3 e 1.2 s di ritardo (50-200 BPM).
  b.acfClock += dt;
  if (b.acfClock >= 0.25) {
    b.acfClock = 0;
    const peak = fluxPeriodicity(b);
    const target = clamp((peak - 0.12) / 0.4, 0, 1);
    b.rhythm += (target - b.rhythm) * (1 - Math.exp(-0.25 / 4));
  }
}

function fluxPeriodicity(b) {
  const x = b.flux, n = FLUX_LEN;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (x[i] - mean) * (x[i] - mean);
  if (v <= 1e-12) return 0;
  let best = 0;
  const minLag = Math.round(0.3 * FLUX_RATE), maxLag = Math.round(1.2 * FLUX_RATE);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let r = 0;
    for (let i = 0; i + lag < n; i++) {
      // buffer circolare: si parte dal campione più vecchio (fluxPos)
      const a = x[(b.fluxPos + i) % n] - mean;
      const c = x[(b.fluxPos + i + lag) % n] - mean;
      r += a * c;
    }
    r = (r / (n - lag)) / (v / n);
    if (r > best) best = r;
  }
  return best;
}

/** Ritmo di ogni ancora, per animare i pallini: [{ id, pos, radius, level, beat, age, rhythm, hit, energy, fronts }] */
export function getMusicPulse() {
  return [...channels.values()].map(ch => ({
    id: ch.id, pos: ch.pos, radius: ch.radius,
    level: ch.beat.level, beat: ch.beat.beat, age: ch.beat.age,
    rhythm: ch.beat.rhythm, hit: ch.beat.hit, energy: ch.energy,
    fronts: ch.beat.fronts,
  }));
}

export function updateAudio({ dt, cameraPos, cameraForward, cameraUp }) {
  if (!ctx || !channels.size) return;
  for (const ch of channels.values()) analyzeChannel(ch, dt);

  // 1. Ascoltatore 3D (HRTF) dalla camera
  const L = ctx.listener;
  const now = ctx.currentTime;
  if (L.positionX) {
    L.positionX.setTargetAtTime(cameraPos.x, now, 0.02);
    L.positionY.setTargetAtTime(cameraPos.y, now, 0.02);
    L.positionZ.setTargetAtTime(cameraPos.z, now, 0.02);
    L.forwardX.setTargetAtTime(cameraForward.x, now, 0.02);
    L.forwardY.setTargetAtTime(cameraForward.y, now, 0.02);
    L.forwardZ.setTargetAtTime(cameraForward.z, now, 0.02);
    L.upX.setTargetAtTime(cameraUp.x, now, 0.02);
    L.upY.setTargetAtTime(cameraUp.y, now, 0.02);
    L.upZ.setTargetAtTime(cameraUp.z, now, 0.02);
  } else if (L.setPosition) {      // Firefox
    L.setPosition(cameraPos.x, cameraPos.y, cameraPos.z);
    L.setOrientation(cameraForward.x, cameraForward.y, cameraForward.z, cameraUp.x, cameraUp.y, cameraUp.z);
  }

  // 2. Pesi delle ancore: distanza (smoothstep) × direzione dello sguardo, con smoothing IIR
  const alpha = 1 - Math.exp(-dt / 0.85);
  for (const ch of channels.values()) {
    const dx = ch.pos[0] - cameraPos.x;
    const dy = ch.pos[1] - cameraPos.y;
    const dz = ch.pos[2] - cameraPos.z;
    const dist = Math.hypot(dx, dy, dz);
    const t = clamp(1 - dist / ch.radius, 0, 1);
    const distWeight = t * t * (3 - 2 * t);
    let facing = 1;
    if (dist > 0.05) {
      const dot = clamp((dx * cameraForward.x + dy * cameraForward.y + dz * cameraForward.z) / dist, -1, 1);
      const gaze = 0.45 + 0.55 * ((dot + 1) * 0.5);
      const nearBlend = clamp(dist / 1.2, 0, 1);   // vicinissimi: avvolgente anche girando la testa
      facing = 1 - nearBlend * (1 - gaze);
    }
    ch.targetW = distWeight * facing;
    ch.smoothW += (ch.targetW - ch.smoothW) * alpha;
  }

  // 3. Guadagni e filtri (~10 Hz): vicino = pieno e chiaro, lontano = piano e ovattato
  rampTimer += dt;
  if (rampTimer < 0.09) return;
  rampTimer = 0;
  for (const ch of channels.values()) {
    const w = ch.smoothW;
    rampParam(ch.gain.gain, PRESENCE + (1 - PRESENCE) * w, 0.12);
    rampParam(ch.filter.frequency, FAR_CUTOFF * Math.pow(NEAR_CUTOFF / FAR_CUTOFF, w), 0.2);
  }
}

export function isAudioReady() {
  for (const ch of channels.values()) if (ch.playing.length) return true;
  return false;
}

export function getAnchorWeights() {
  return [...channels.values()].map(ch => ({ id: ch.id, w: ch.smoothW }));
}

// Per il debug in console: window.remembering.audio()
export function getAudioDebug() {
  return {
    context: ctx?.state || 'none',
    session: session?.id || null,
    status: session?.lastState?.status || null,
    channels: [...channels.values()].map(ch => ({
      id: ch.id,
      w: +ch.smoothW.toFixed(2),
      playing: ch.playing.length,
      clip: ch.lastIndex,
      fetched: [...ch.clips.values()].filter(c => c.bytes).map(c => c.index),
      decoded: [...ch.clips.values()].filter(c => c.buffer).map(c => c.index),
    })),
  };
}
