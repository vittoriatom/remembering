// =====================================================================
//  MOTORE AUDIO GENERATIVO SPAZIALIZZATO (Tone.js)
//  - Guidato dallo schema JSON di profilo (rootNote, global, anchors[])
//  - Spazializzazione 3D reale con Tone.Panner3D (HRTF) per ogni ancora
//  - Aggiornamento Tone.getListener() ad ogni frame dalla camera
//  - Smoothing IIR sui pesi w (distanza + direzione sguardo)
//  - Modulazione continua da moodAt (luce/calore -> cutoff, open -> reverb, detail -> density)
//  - Cleanup completo con disposeAudio()
// =====================================================================
import * as Tone from 'tone';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const VALID_WAVES = new Set(['sine', 'triangle', 'sawtooth', 'square', 'fatsine', 'fattriangle']);

let audioUnlocked = false;
let buildGeneration = 0;
let state = null;
let muted = false;

function getTransport() {
  return Tone.getTransport ? Tone.getTransport() : Tone.Transport;
}

function getDest() {
  return Tone.getDestination ? Tone.getDestination() : Tone.Destination;
}

function safeNote(note, fallback = 'D4') {
  try {
    if (typeof note === 'string' && note.trim()) {
      Tone.Frequency(note.trim()).toFrequency();
      return note.trim();
    }
  } catch { /* fallback */ }
  return fallback;
}

function safeNotes(notes, fallback) {
  if (!Array.isArray(notes) || !notes.length) return fallback;
  const cleaned = notes.map(n => safeNote(n, '')).filter(Boolean);
  return cleaned.length ? cleaned : fallback;
}

function makeLeadVoice(type, targetNode, volDb, registerNode) {
  let synth;
  const kind = (type || 'warm').toLowerCase();
  switch (kind) {
    case 'bell':
      synth = new Tone.FMSynth({
        harmonicity: 3.01,
        modulationIndex: 10,
        oscillator: { type: 'sine' },
        envelope: { attack: 0.008, decay: 1.8, sustain: 0, release: 2.8 },
        modulation: { type: 'triangle' },
        modulationEnvelope: { attack: 0.004, decay: 0.45, sustain: 0, release: 0.6 },
      });
      break;
    case 'glass':
    case 'chime':
      synth = new Tone.FMSynth({
        harmonicity: 5.02,
        modulationIndex: 5.5,
        oscillator: { type: 'sine' },
        envelope: { attack: 0.02, decay: 1.4, sustain: 0.05, release: 2.4 },
        modulation: { type: 'sine' },
        modulationEnvelope: { attack: 0.01, decay: 0.35, sustain: 0, release: 0.5 },
      });
      break;
    case 'pluck':
      synth = new Tone.PluckSynth({
        attackNoise: 1.0,
        dampening: 3600,
        resonance: 0.94,
      });
      break;
    case 'keys':
    case 'piano':
      synth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.012, decay: 1.2, sustain: 0.15, release: 1.5 },
      });
      break;
    default: // 'warm'
      synth = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.07, decay: 0.55, sustain: 0.32, release: 1.7 },
      });
      break;
  }
  synth.volume.value = clamp(volDb ?? -14, -36, -4);
  synth.connect(targetNode);
  registerNode(synth);

  return {
    play(note, durSec, time, vel) {
      if (kind === 'pluck') {
        synth.triggerAttack(note, time);
      } else {
        synth.triggerAttackRelease(note, clamp(durSec, 0.12, 4.0), time, vel);
      }
    },
  };
}

function makePercVoice(percCfg, rootNote, leadNotes, targetNode, registerNode) {
  if (!percCfg || !percCfg.kind || percCfg.kind === 'none') return null;
  const kind = percCfg.kind.toLowerCase();
  const volDb = clamp(percCfg.vol ?? -24, -40, -8);

  if (kind === 'timpani' || kind === 'drum' || kind === 'pulse') {
    const synth = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 2,
      envelope: { attack: 0.002, decay: 0.65, sustain: 0, release: 0.9 },
    });
    synth.volume.value = volDb;
    synth.connect(targetNode);
    registerNode(synth);
    const lowNote = safeNote(`${rootNote}2`, 'D2');
    return {
      trigger(time, vel) {
        synth.triggerAttackRelease(lowNote, '8n', time, vel);
      },
    };
  }

  if (kind === 'shaker' || kind === 'brush' || kind === 'tick') {
    const filt = new Tone.Filter(3400, 'bandpass');
    filt.Q.value = 1.8;
    const synth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.004, decay: 0.06, sustain: 0, release: 0.04 },
    });
    synth.volume.value = volDb;
    synth.connect(filt);
    filt.connect(targetNode);
    registerNode(synth);
    registerNode(filt);
    return {
      trigger(time, vel) {
        synth.triggerAttackRelease('32n', time, vel * 0.6);
      },
    };
  }

  // Default: 'tinkle' / 'chime'
  const synth = new Tone.FMSynth({
    harmonicity: 3.5,
    modulationIndex: 7,
    oscillator: { type: 'sine' },
    envelope: { attack: 0.002, decay: 0.45, sustain: 0, release: 0.65 },
    modulationEnvelope: { attack: 0.002, decay: 0.18, sustain: 0, release: 0.2 },
  });
  synth.volume.value = volDb;
  synth.connect(targetNode);
  registerNode(synth);
  const hiNotes = leadNotes.map(n => {
    try { return Tone.Frequency(n).transpose(12).toNote(); } catch { return `${rootNote}6`; }
  });
  return {
    trigger(time, vel) {
      synth.triggerAttackRelease(pick(hiNotes), '16n', time, vel * 0.75);
    },
  };
}

let pendingDisposals = new Set();

function finalizeDispose(oldState) {
  const { nodes, transport } = oldState;
  for (const node of nodes) {
    try { node.disconnect?.(); } catch { /* ignore */ }
    try { node.dispose?.(); } catch { /* ignore */ }
  }
  // Ferma il Transport globale solo se nessun nuovo profilo è attivo
  if (!state) {
    try { transport.stop(); } catch { /* ignore */ }
    try { transport.cancel(0); } catch { /* ignore */ }
  }
}

export function disposeAudio(fadeSec = 0.45) {
  buildGeneration++;
  if (!state) return;

  const oldState = state;
  state = null;

  // Ferma subito i loop così non partono nuove note durante il fade-out
  for (const loop of oldState.loops) {
    try { loop.stop(0); } catch { /* ignore */ }
    try { loop.dispose(); } catch { /* ignore */ }
  }

  try { oldState.drone?.releaseAll?.(); } catch { /* ignore */ }
  try { oldState.pad?.releaseAll?.(); } catch { /* ignore */ }

  if (fadeSec > 0.02 && oldState.master?.gain) {
    try {
      const now = Tone.now();
      oldState.master.gain.cancelScheduledValues(now);
      oldState.master.gain.setValueAtTime(Math.max(0.0001, oldState.master.gain.value), now);
      oldState.master.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch { /* fallback to immediate dispose */ }

    const timer = setTimeout(() => {
      pendingDisposals.delete(timer);
      finalizeDispose(oldState);
    }, Math.round((fadeSec + 0.08) * 1000));
    pendingDisposals.add(timer);
  } else {
    finalizeDispose(oldState);
  }
}

export async function unlockAudio() {
  await Tone.start();
  audioUnlocked = true;
}

export async function startAudioProfile(profile) {
  await unlockAudio();
  await applyAudioProfile(profile);
}

export async function applyAudioProfile(profile) {
  if (!audioUnlocked || !profile) return;

  disposeAudio();
  const myGen = buildGeneration;
  const isStale = () => myGen !== buildGeneration;

  const nodes = [];
  const loops = [];
  const registerNode = n => { if (n) nodes.push(n); return n; };

  const rootNote = (typeof profile.rootNote === 'string' && /^[A-G][#b]?$/.test(profile.rootNote.trim()))
    ? profile.rootNote.trim()
    : 'D';
  const gCfg = profile.global || {};
  const padCfg = gCfg.pad || {};

  const baseBpm = clamp(gCfg.bpm ?? 72, 42, 130);
  const reverbDecay = clamp(gCfg.reverbDecay ?? 5.0, 1.5, 9.5);
  const baseReverbWet = clamp(gCfg.reverbWet ?? 0.45, 0.1, 0.85);

  const limiter = registerNode(new Tone.Limiter(-2).toDestination());
  const master = registerNode(new Tone.Gain(0.0001).connect(limiter));

  const reverb = registerNode(new Tone.Reverb({ decay: reverbDecay, wet: 1 }));
  await reverb.generate();
  if (isStale()) {
    for (const n of nodes) { try { n.disconnect?.(); n.dispose?.(); } catch { /* ignore */ } }
    return;
  }
  reverb.connect(master);

  // Fade-in morbido del master sul nuovo spazio
  master.gain.rampTo(0.88, 0.9);

  const reverbSend = registerNode(new Tone.Gain(baseReverbWet).connect(reverb));
  const globalBus = registerNode(new Tone.Gain(1).connect(master));
  globalBus.connect(reverbSend);

  // ---- Drone globale (tonica condivisa) ----
  const droneNotes = safeNotes(gCfg.droneNotes, [`${rootNote}2`, `${rootNote}3`]);
  const droneFilter = registerNode(new Tone.Filter(480, 'lowpass').connect(globalBus));
  const drone = registerNode(new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'sine' },
    envelope: { attack: 4.5, decay: 0, sustain: 1, release: 4.0 },
  }));
  drone.volume.value = -25;
  drone.connect(droneFilter);
  drone.triggerAttack(droneNotes);

  // ---- Pad globale con filtro passa-basso dinamico ----
  const padNotes = safeNotes(padCfg.notes, [`${rootNote}3`, `${rootNote}4`]);
  const padWave = VALID_WAVES.has(padCfg.wave) ? padCfg.wave : 'triangle';
  const basePadCutoff = clamp(padCfg.cutoff ?? 1400, 260, 8000);
  const padFilter = registerNode(new Tone.Filter(basePadCutoff, 'lowpass').connect(globalBus));
  const pad = registerNode(new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: padWave },
    envelope: {
      attack: clamp(padCfg.attack ?? 2.5, 0.2, 6.0),
      decay: 0.6,
      sustain: 0.78,
      release: clamp(padCfg.release ?? 4.0, 0.5, 7.0),
    },
  }));
  pad.volume.value = clamp(padCfg.vol ?? -18, -36, -6);
  pad.connect(padFilter);

  // Stato condiviso letto dai loop
  const liveMood = { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5, detail: 0.4 };

  const padLoop = new Tone.Loop(time => {
    const n = padNotes.length;
    let chord;
    if (n <= 3) {
      chord = [...new Set(padNotes)];
    } else {
      const i1 = 1 + Math.floor(Math.random() * (n - 1));
      const i2 = 1 + (i1 % (n - 1));
      chord = [...new Set([padNotes[0], padNotes[i1], padNotes[i2]])];
    }
    pad.triggerAttackRelease(chord, '2m', time, 0.55);
  }, '2m');
  padLoop.start(0);
  loops.push(padLoop);

  // ---- Canali spazializzati per ogni ancora (Panner3D HRTF) ----
  const anchorChannels = [];
  const rawAnchors = Array.isArray(profile.anchors) ? profile.anchors.slice(0, 4) : [];

  for (const a of rawAnchors) {
    const rawPos = Array.isArray(a.pos) && a.pos.length === 3 ? a.pos : [0, 1.6, 0];
    const pos = rawPos.map((v, idx) => (Number.isFinite(Number(v)) ? Number(v) : (idx === 1 ? 1.6 : 0)));
    const radius = clamp(Number.isFinite(Number(a.radius)) ? Number(a.radius) : 6.0, 2.0, 40.0);
    const anchorBpm = clamp(a.bpm ?? baseBpm, 42, 130);
    const leadCfg = a.lead || {};
    const percCfg = a.perc || null;

    const panner = registerNode(new Tone.Panner3D({
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: 1.4,
      maxDistance: Math.max(20, radius * 3),
      rolloffFactor: 0.35,
      positionX: pos[0],
      positionY: pos[1],
      positionZ: pos[2],
    }));
    panner.connect(master);

    // Send moderato al riverbero per preservare la direzione HRTF in cuffia
    const anchorRevSend = registerNode(new Tone.Gain(0.38).connect(reverbSend));
    panner.connect(anchorRevSend);

    const anchorGain = registerNode(new Tone.Gain(0.0001).connect(panner));
    const baseCutoff = clamp(leadCfg.cutoff ?? 2200, 300, 10000);
    const anchorFilter = registerNode(new Tone.Filter(baseCutoff, 'lowpass').connect(anchorGain));

    const leadNotes = safeNotes(leadCfg.notes, [`${rootNote}4`, `${rootNote}5`]);
    const leadVoice = makeLeadVoice(leadCfg.type, anchorFilter, leadCfg.vol ?? -14, registerNode);
    const percVoice = makePercVoice(percCfg, rootNote, leadNotes, anchorFilter, registerNode);

    const ch = {
      id: a.id || `a${anchorChannels.length + 1}`,
      title: a.title || '',
      pos,
      radius,
      bpm: anchorBpm,
      baseCutoff,
      leadDensity: clamp(leadCfg.density ?? 0.35, 0.05, 0.9),
      leadDur: clamp(leadCfg.dur ?? 1.4, 0.15, 3.5),
      percEvery: Math.max(1, Math.round(percCfg?.every ?? 2)),
      percProb: clamp(percCfg?.prob ?? 0.25, 0.02, 0.9),
      gain: anchorGain,
      filter: anchorFilter,
      panner,
      smoothW: 0,
      targetW: 0,
    };

    // Loop melodico dell'ancora (random walk melodico sulle note dell'ancora)
    let deg = Math.floor(leadNotes.length / 2);
    const leadLoop = new Tone.Loop(time => {
      if (ch.smoothW < 0.035) return;
      const effDensity = clamp(ch.leadDensity * (0.58 + 0.92 * liveMood.detail), 0.06, 0.95);
      if (Math.random() > effDensity) return;
      deg = clamp(deg + pick([-2, -1, -1, 0, 1, 1, 2]), 0, leadNotes.length - 1);
      const vel = clamp(0.45 + Math.random() * 0.4, 0.2, 0.95);
      leadVoice.play(leadNotes[deg], ch.leadDur, time, vel);
    }, '8n');
    leadLoop.start(0);
    loops.push(leadLoop);

    // Loop percussivo / accenti dell'ancora
    if (percVoice) {
      let step = 0;
      const percLoop = new Tone.Loop(time => {
        step++;
        if (ch.smoothW < 0.05) return;
        if (step % ch.percEvery !== 0) return;
        const effProb = clamp(ch.percProb * (0.65 + 0.75 * liveMood.detail), 0.04, 0.9);
        if (Math.random() > effProb) return;
        percVoice.trigger(time, 0.4 + Math.random() * 0.4);
      }, '8n');
      percLoop.start(0);
      loops.push(percLoop);
    }

    anchorChannels.push(ch);
  }

  const transport = getTransport();
  if (transport.state === 'started') {
    transport.bpm.rampTo(baseBpm, 0.8);
  } else {
    transport.bpm.value = baseBpm;
    transport.start();
  }

  getDest().mute = muted;

  state = {
    nodes,
    loops,
    master,
    drone,
    pad,
    padFilter,
    basePadCutoff,
    reverbSend,
    baseReverbWet,
    baseBpm,
    liveMood,
    anchorChannels,
    transport,
    rampTimer: 0,
  };
}

export function updateAudio({ dt, cameraPos, cameraForward, cameraUp, mood }) {
  if (!state) return;

  // 1. Aggiorna listener 3D (HRTF) dalla camera
  const listener = Tone.getListener ? Tone.getListener() : null;
  if (listener && listener.positionX) {
    const now = Tone.now();
    listener.positionX.setTargetAtTime(cameraPos.x, now, 0.02);
    listener.positionY.setTargetAtTime(cameraPos.y, now, 0.02);
    listener.positionZ.setTargetAtTime(cameraPos.z, now, 0.02);
    listener.forwardX.setTargetAtTime(cameraForward.x, now, 0.02);
    listener.forwardY.setTargetAtTime(cameraForward.y, now, 0.02);
    listener.forwardZ.setTargetAtTime(cameraForward.z, now, 0.02);
    listener.upX.setTargetAtTime(cameraUp.x, now, 0.02);
    listener.upY.setTargetAtTime(cameraUp.y, now, 0.02);
    listener.upZ.setTargetAtTime(cameraUp.z, now, 0.02);
  }

  // 2. Aggiorna mood live (usato dai loop per la densità)
  const lm = state.liveMood;
  lm.bright = mood.bright;
  lm.sat = mood.sat;
  lm.warm = mood.warm;
  lm.open = mood.open;
  lm.detail = mood.detail;

  // 3. Calcola pesi target w (distanza + direzione dello sguardo) con smoothing IIR del 1° ordine
  const alpha = 1 - Math.exp(-dt / 0.85);
  let bpmNum = state.baseBpm * 0.6;
  let bpmDen = 0.6;

  for (const ch of state.anchorChannels) {
    const dx = ch.pos[0] - cameraPos.x;
    const dy = ch.pos[1] - cameraPos.y;
    const dz = ch.pos[2] - cameraPos.z;
    const dist = Math.hypot(dx, dy, dz);

    const t = clamp(1 - dist / ch.radius, 0, 1);
    const distWeight = t * t * (3 - 2 * t); // smoothstep

    let facingFactor = 1;
    if (dist > 0.05) {
      const dot = clamp((dx * cameraForward.x + dy * cameraForward.y + dz * cameraForward.z) / dist, -1, 1);
      const gaze = 0.45 + 0.55 * ((dot + 1) * 0.5);
      // Molto vicini all'ancora il suono resta avvolgente anche ruotando la testa
      const nearBlend = clamp(dist / 1.2, 0, 1);
      facingFactor = 1 - nearBlend * (1 - gaze);
    }

    ch.targetW = distWeight * facingFactor;
    ch.smoothW += (ch.targetW - ch.smoothW) * alpha;

    bpmNum += ch.bpm * ch.smoothW;
    bpmDen += ch.smoothW;
  }

  // 4. Rampa morbida su guadagni, filtri, riverbero e BPM (~10 Hz per efficienza AudioParam)
  state.rampTimer += dt;
  if (state.rampTimer < 0.09) return;
  state.rampTimer = 0;

  // Luminosità apre il filtro, calore lo rende più morbido/rotondo
  const brightMul = 0.55 + lm.bright * 0.95;
  const warmMul = 1.15 - lm.warm * 0.30;
  const colorMul = brightMul * warmMul;

  const padFreq = clamp(state.basePadCutoff * colorMul, 240, 9000);
  state.padFilter.frequency.rampTo(padFreq, 0.35);

  const wetTarget = clamp(state.baseReverbWet * (0.65 + 0.75 * lm.open), 0.12, 0.9);
  state.reverbSend.gain.rampTo(wetTarget, 0.45);

  const bpmTarget = clamp((bpmNum / bpmDen) * (0.9 + 0.2 * lm.bright), 44, 132);
  state.transport.bpm.rampTo(bpmTarget, 1.0);

  for (const ch of state.anchorChannels) {
    ch.gain.gain.rampTo(Math.max(0.0001, ch.smoothW), 0.14);
    const anchorFreq = clamp(ch.baseCutoff * colorMul * (0.45 + 0.55 * ch.smoothW), 260, 11000);
    ch.filter.frequency.rampTo(anchorFreq, 0.25);
  }
}

export function toggleMute() {
  muted = !muted;
  if (audioUnlocked) getDest().mute = muted;
  return muted;
}

export function isAudioReady() {
  return audioUnlocked && !!state;
}

export function getAnchorWeights() {
  if (!state) return [];
  return state.anchorChannels.map(ch => ({ id: ch.id, w: ch.smoothW }));
}
