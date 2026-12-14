// =====================================================================
//  GENERATORE DI PROFILO MUSICALE (Gemini Flash + Fallback deterministico)
//  Traduce { memoryText, spaceFeatures, anchors } nel JSON strutturato
//  garantendo sempre la stessa tonica condivisa (rootNote) tra tutte le ancore.
// =====================================================================

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NOTE_TO_SEMI = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

const SCALES = {
  majorPent:  [0, 2, 4, 7, 9, 12],
  lydian:     [0, 2, 4, 6, 7, 9, 11, 12],
  major:      [0, 2, 4, 5, 7, 9, 11, 12],
  mixolydian: [0, 2, 4, 5, 7, 9, 10, 12],
  dorian:     [0, 2, 3, 5, 7, 9, 10, 12],
  aeolian:    [0, 2, 3, 5, 7, 8, 10, 12],
  phrygian:   [0, 1, 3, 5, 7, 8, 10, 12],
  sus2:       [0, 2, 7, 9, 12, 14],
};

const VALID_LEAD_TYPES = new Set(['bell', 'pluck', 'warm', 'glass', 'chime', 'keys', 'piano']);
const VALID_PERC_KINDS = new Set(['tinkle', 'chime', 'timpani', 'drum', 'pulse', 'shaker', 'brush', 'tick', 'none']);
const VALID_WAVES = new Set(['sine', 'triangle', 'sawtooth', 'square', 'fatsine', 'fattriangle']);
const NOTE_RE = /^[A-G][#b]?[1-6]$/;
const ROOT_RE = /^[A-G][#b]?$/;

export function transposeNote(rootNote, baseOctave, semitones) {
  const rootSemi = NOTE_TO_SEMI[rootNote] ?? 2; // D fallback
  const midi = (baseOctave + 1) * 12 + rootSemi + semitones;
  const clamped = clamp(midi, 24, 96); // C1 .. C7
  const name = NOTE_NAMES[clamped % 12];
  const oct = Math.floor(clamped / 12) - 1;
  return `${name}${oct}`;
}

function buildScale(rootNote, baseOctave, scaleName) {
  const steps = SCALES[scaleName] || SCALES.dorian;
  return steps.map(s => transposeNote(rootNote, baseOctave, s));
}

// 5 archetipi emotivi ben differenziati (tonica, modo, BPM, pad, timbri, percussioni)
const MOOD_PRESETS = {
  calma: {
    label: 'Calma sospesa',
    keywords: [
      'calma', 'pace', 'quiete', 'silenzio', 'lento', 'respiro', 'mare', 'nuvole',
      'mattina', 'sereno', 'riposo', 'tranquillo', 'dolce', 'armonia', 'lago',
      'calm', 'peace', 'quiet', 'still', 'gentle', 'soft', 'slow', 'breath', 'serene',
    ],
    root: 'C',
    bpm: 58,
    padWave: 'sine',
    padIntervals: [0, 7, 12, 14, 16],
    padCutoff: 1100,
    padAttack: 3.4,
    padRelease: 5.0,
    padVol: -18,
    reverbBias: 0.12,
    voices: [
      { type: 'glass', scale: 'lydian',    oct: 4, density: 0.28, dur: 2.2, cutoff: 2200, vol: -15, perc: { kind: 'tinkle', every: 4, prob: 0.20, vol: -26 }, bpmOff: -2 },
      { type: 'warm',  scale: 'majorPent', oct: 3, density: 0.26, dur: 2.0, cutoff: 1350, vol: -13, perc: { kind: 'none',   every: 4, prob: 0.0,  vol: -30 }, bpmOff: -4 },
      { type: 'bell',  scale: 'sus2',      oct: 4, density: 0.24, dur: 2.4, cutoff: 2000, vol: -15, perc: { kind: 'tinkle', every: 3, prob: 0.18, vol: -26 }, bpmOff: 0  },
      { type: 'keys',  scale: 'majorPent', oct: 4, density: 0.30, dur: 1.6, cutoff: 1700, vol: -14, perc: { kind: 'shaker', every: 4, prob: 0.16, vol: -28 }, bpmOff: 2  },
    ],
  },
  nostalgia: {
    label: 'Nostalgia calda',
    keywords: [
      'nostalgia', 'ricordo', 'passato', 'infanzia', 'nonna', 'nonno', 'vecchio', 'legno',
      'polvere', 'autunno', 'sera', 'tramonto', 'pioggia', 'malinconia', 'casa', 'foto',
      'lontano', 'tempo', 'lettera', 'finestra', 'pomeriggio', 'odore',
      'nostalgia', 'memory', 'childhood', 'old', 'wood', 'autumn', 'rain', 'dusk', 'melancholy', 'home',
    ],
    root: 'D',
    bpm: 66,
    padWave: 'triangle',
    padIntervals: [0, 7, 10, 14, 15],
    padCutoff: 1250,
    padAttack: 2.7,
    padRelease: 4.4,
    padVol: -17,
    reverbBias: 0.08,
    voices: [
      { type: 'keys',  scale: 'dorian',    oct: 4, density: 0.34, dur: 1.5, cutoff: 1950, vol: -13, perc: { kind: 'shaker', every: 3, prob: 0.22, vol: -26 }, bpmOff: -2 },
      { type: 'warm',  scale: 'aeolian',   oct: 3, density: 0.30, dur: 1.8, cutoff: 1400, vol: -12, perc: { kind: 'timpani', every: 4, prob: 0.22, vol: -22 }, bpmOff: -5 },
      { type: 'pluck', scale: 'dorian',    oct: 4, density: 0.38, dur: 1.1, cutoff: 2300, vol: -12, perc: { kind: 'tinkle', every: 3, prob: 0.22, vol: -24 }, bpmOff: 3  },
      { type: 'bell',  scale: 'dorian',    oct: 4, density: 0.28, dur: 2.0, cutoff: 2100, vol: -15, perc: { kind: 'tinkle', every: 4, prob: 0.24, vol: -25 }, bpmOff: 0  },
    ],
  },
  gioia: {
    label: 'Luce e meraviglia',
    keywords: [
      'gioia', 'felice', 'festa', 'sole', 'estate', 'luce', 'caldo', 'risate', 'gioco',
      'colore', 'vivo', 'energia', 'giardino', 'primavera', 'sorriso', 'amici', 'amore',
      'musica', 'danza', 'chiaro', 'oro', 'dorato', 'bello',
      'joy', 'happy', 'sun', 'summer', 'bright', 'laugh', 'vivid', 'play', 'garden', 'spring', 'love', 'light', 'gold',
    ],
    root: 'F',
    bpm: 90,
    padWave: 'fattriangle',
    padIntervals: [0, 4, 7, 11, 14],
    padCutoff: 2300,
    padAttack: 1.5,
    padRelease: 3.2,
    padVol: -18,
    reverbBias: -0.04,
    voices: [
      { type: 'pluck', scale: 'lydian',    oct: 4, density: 0.52, dur: 0.85, cutoff: 3400, vol: -11, perc: { kind: 'shaker', every: 2, prob: 0.42, vol: -23 }, bpmOff: 6  },
      { type: 'bell',  scale: 'majorPent', oct: 4, density: 0.44, dur: 1.4,  cutoff: 3600, vol: -13, perc: { kind: 'tinkle', every: 2, prob: 0.38, vol: -21 }, bpmOff: 4  },
      { type: 'keys',  scale: 'major',     oct: 4, density: 0.46, dur: 1.0,  cutoff: 2800, vol: -12, perc: { kind: 'shaker', every: 2, prob: 0.34, vol: -24 }, bpmOff: 2  },
      { type: 'glass', scale: 'majorPent', oct: 5, density: 0.38, dur: 1.5,  cutoff: 4000, vol: -14, perc: { kind: 'tinkle', every: 2, prob: 0.35, vol: -22 }, bpmOff: -2 },
    ],
  },
  tensione: {
    label: 'Tensione e mistero',
    keywords: [
      'tensione', 'paura', 'buio', 'ombra', 'notte', 'vuoto', 'freddo', 'abbandono',
      'eco', 'mistero', 'strano', 'inquieto', 'rotto', 'cemento', 'inverno', 'solitudine',
      'labirinto', 'ansia', 'perduto', 'cupo', 'sotterraneo', 'crisi', 'tempesta',
      'tension', 'fear', 'dark', 'shadow', 'night', 'empty', 'cold', 'eerie', 'mystery', 'alone', 'winter', 'void', 'storm',
    ],
    root: 'Eb',
    bpm: 54,
    padWave: 'fatsine',
    padIntervals: [0, 7, 10, 13, 15],
    padCutoff: 780,
    padAttack: 3.6,
    padRelease: 5.2,
    padVol: -16,
    reverbBias: 0.16,
    voices: [
      { type: 'warm',  scale: 'phrygian', oct: 3, density: 0.30, dur: 2.1, cutoff: 1050, vol: -11, perc: { kind: 'timpani', every: 4, prob: 0.45, vol: -15 }, bpmOff: -4 },
      { type: 'glass', scale: 'phrygian', oct: 4, density: 0.25, dur: 2.3, cutoff: 1900, vol: -14, perc: { kind: 'shaker',  every: 3, prob: 0.28, vol: -25 }, bpmOff: 4  },
      { type: 'bell',  scale: 'aeolian',  oct: 4, density: 0.28, dur: 2.0, cutoff: 1700, vol: -14, perc: { kind: 'timpani', every: 3, prob: 0.36, vol: -16 }, bpmOff: 2  },
      { type: 'pluck', scale: 'aeolian',  oct: 3, density: 0.36, dur: 0.9, cutoff: 1600, vol: -12, perc: { kind: 'shaker',  every: 2, prob: 0.30, vol: -24 }, bpmOff: 8  },
    ],
  },
  sogno: {
    label: 'Sogno etereo',
    keywords: [
      'sogno', 'onirico', 'sospeso', 'spazio', 'stelle', 'infinito', 'vento', 'cielo',
      'acqua', 'riflesso', 'specchio', 'fluttuare', 'etereo', 'bianco', 'nebbia', 'aria',
      'volo', 'luce', 'vetro', 'cristallo', 'silenzioso',
      'dream', 'ethereal', 'float', 'sky', 'stars', 'infinite', 'mist', 'fog', 'water', 'mirror', 'drift', 'surreal', 'glass',
    ],
    root: 'A',
    bpm: 68,
    padWave: 'fatsine',
    padIntervals: [0, 7, 14, 18, 19],
    padCutoff: 1750,
    padAttack: 3.1,
    padRelease: 5.4,
    padVol: -18,
    reverbBias: 0.18,
    voices: [
      { type: 'glass', scale: 'lydian',     oct: 5, density: 0.32, dur: 2.3, cutoff: 3200, vol: -14, perc: { kind: 'tinkle', every: 3, prob: 0.34, vol: -23 }, bpmOff: -2 },
      { type: 'bell',  scale: 'sus2',       oct: 4, density: 0.30, dur: 2.2, cutoff: 2600, vol: -14, perc: { kind: 'tinkle', every: 4, prob: 0.28, vol: -24 }, bpmOff: 0  },
      { type: 'warm',  scale: 'lydian',     oct: 3, density: 0.28, dur: 2.0, cutoff: 1650, vol: -13, perc: { kind: 'none',   every: 4, prob: 0.0,  vol: -30 }, bpmOff: -4 },
      { type: 'pluck', scale: 'mixolydian', oct: 4, density: 0.36, dur: 1.3, cutoff: 2500, vol: -13, perc: { kind: 'shaker', every: 3, prob: 0.24, vol: -26 }, bpmOff: 4  },
    ],
  },
};

function detectMoodKey(memoryText, sf) {
  const txt = (memoryText || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (txt.trim().length > 0) {
    let bestKey = null, bestHits = 0;
    for (const [key, preset] of Object.entries(MOOD_PRESETS)) {
      let hits = 0;
      for (const kw of preset.keywords) {
        if (txt.includes(kw)) hits++;
      }
      if (hits > bestHits) { bestHits = hits; bestKey = key; }
    }
    if (bestKey) return bestKey;
  }

  // Se il testo è vuoto o privo di parole chiave dirette, lascia parlare lo spazio 3D
  if (sf.bright < 0.40 && sf.warm < 0.50) return 'tensione';
  if (sf.bright > 0.58 && sf.warm > 0.54) return 'gioia';
  if (sf.open > 0.72 && sf.warm < 0.52) return 'sogno';
  if (sf.warm >= 0.52) return 'nostalgia';
  return 'calma';
}

export function buildLocalProfile({ memoryText = '', spaceFeatures, anchors = [] }) {
  const sf = spaceFeatures || {
    bright: 0.5, warm: 0.5, sat: 0.35, open: 0.5, detail: 0.4,
    reverbSuggested: { decay: 4.8, wet: 0.45 },
  };
  const moodKey = detectMoodKey(memoryText, sf);
  const preset = MOOD_PRESETS[moodKey];
  const rootNote = preset.root;

  const revBase = sf.reverbSuggested || { decay: 4.8, wet: 0.45 };
  const reverbDecay = +clamp(revBase.decay + preset.reverbBias * 4.5, 1.8, 8.8).toFixed(2);
  const reverbWet = +clamp(revBase.wet + preset.reverbBias, 0.2, 0.78).toFixed(2);

  const globalBpm = Math.round(clamp(preset.bpm + (sf.bright - 0.5) * 14 + (sf.detail - 0.5) * 8, 48, 114));
  const padCutoff = Math.round(clamp(preset.padCutoff * (0.75 + sf.bright * 0.55) * (1.1 - sf.warm * 0.2), 450, 4200));

  const profileAnchors = anchors.map((a, idx) => {
    const af = a.features || sf;
    const v = preset.voices[idx % preset.voices.length];
    const localDensity = +clamp(v.density * (0.72 + af.detail * 0.55), 0.14, 0.75).toFixed(2);
    const localCutoff = Math.round(clamp(v.cutoff * (0.7 + af.bright * 0.65), 600, 6200));
    const localBpm = Math.round(clamp(globalBpm + v.bpmOff + (af.bright - 0.5) * 8, 46, 118));
    return {
      id: a.id,
      title: a.title || `Zona ${idx + 1}`,
      text: memoryText
        ? `${a.title} · ${preset.label}`
        : `${a.title} (${preset.label})`,
      pos: a.pos,
      radius: a.radius,
      bpm: localBpm,
      lead: {
        type: v.type,
        notes: buildScale(rootNote, v.oct, v.scale),
        density: localDensity,
        dur: v.dur,
        cutoff: localCutoff,
        vol: v.vol,
      },
      perc: {
        kind: v.perc.kind,
        every: v.perc.every,
        prob: +clamp(v.perc.prob * (0.75 + af.sat * 0.5), 0, 0.75).toFixed(2),
        vol: v.perc.vol,
      },
    };
  });

  const profile = {
    rootNote,
    moodLabel: preset.label,
    global: {
      bpm: globalBpm,
      reverbDecay,
      reverbWet,
      droneNotes: [transposeNote(rootNote, 2, 0), transposeNote(rootNote, 2, 7)],
      pad: {
        notes: preset.padIntervals.map(iv => transposeNote(rootNote, 3, iv)),
        wave: preset.padWave,
        cutoff: padCutoff,
        attack: preset.padAttack,
        release: preset.padRelease,
        vol: preset.padVol,
      },
    },
    anchors: profileAnchors,
  };

  return { profile, source: 'local', moodLabel: preset.label, warning: null };
}

// =====================================================================
//  VALIDAZIONE E SANITIZZAZIONE DEL JSON RESTITUITO DALL'LLM
// =====================================================================
function normalizeNoteToken(n) {
  if (typeof n !== 'string') return '';
  const s = n.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!s) return '';
  return s[0].toUpperCase() + s.slice(1);
}

function filterNotes(arr, fallback) {
  if (!Array.isArray(arr)) return fallback;
  const ok = arr.map(normalizeNoteToken).filter(n => NOTE_RE.test(n));
  return ok.length >= 2 ? ok : fallback;
}

function sanitizeProfile(raw, fallbackProfile, origAnchors) {
  if (!raw || typeof raw !== 'object') return null;

  const rawRoot = normalizeNoteToken(raw.rootNote);
  const rootNote = ROOT_RE.test(rawRoot) ? rawRoot : fallbackProfile.rootNote;

  const rg = raw.global && typeof raw.global === 'object' ? raw.global : {};
  const rp = rg.pad && typeof rg.pad === 'object' ? rg.pad : {};
  const fg = fallbackProfile.global;

  const droneNotes = filterNotes(rg.droneNotes, [transposeNote(rootNote, 2, 0), transposeNote(rootNote, 2, 7)]);
  const padNotes = filterNotes(rp.notes, fg.pad.notes);

  const rawAnchors = Array.isArray(raw.anchors) ? raw.anchors : [];
  const anchors = origAnchors.map((orig, idx) => {
    const fb = fallbackProfile.anchors[idx];
    const ra = rawAnchors.find(x => x && x.id === orig.id) || rawAnchors[idx] || {};
    const rl = ra.lead && typeof ra.lead === 'object' ? ra.lead : {};
    const rpc = ra.perc && typeof ra.perc === 'object' ? ra.perc : {};

    const leadType = VALID_LEAD_TYPES.has((rl.type || '').toLowerCase())
      ? rl.type.toLowerCase()
      : fb.lead.type;
    const percKind = VALID_PERC_KINDS.has((rpc.kind || '').toLowerCase())
      ? rpc.kind.toLowerCase()
      : fb.perc.kind;

    return {
      id: orig.id,
      title: (typeof ra.title === 'string' && ra.title.trim()) ? ra.title.trim().slice(0, 42) : fb.title,
      text: (typeof ra.text === 'string' && ra.text.trim()) ? ra.text.trim().slice(0, 140) : fb.text,
      // Mantiene sempre le coordinate e il raggio fisici calcolati da analyze.js
      pos: orig.pos,
      radius: orig.radius,
      bpm: Math.round(clamp(Number(ra.bpm) || fb.bpm, 46, 120)),
      lead: {
        type: leadType,
        notes: filterNotes(rl.notes, fb.lead.notes),
        density: +clamp(Number(rl.density) || fb.lead.density, 0.12, 0.8).toFixed(2),
        dur: +clamp(Number(rl.dur) || fb.lead.dur, 0.25, 3.0).toFixed(2),
        cutoff: Math.round(clamp(Number(rl.cutoff) || fb.lead.cutoff, 350, 7500)),
        vol: Math.round(clamp(Number(rl.vol) || fb.lead.vol, -30, -8)),
      },
      perc: {
        kind: percKind,
        every: Math.max(1, Math.min(8, Math.round(Number(rpc.every) || fb.perc.every))),
        prob: +clamp(Number(rpc.prob ?? fb.perc.prob), 0, 0.78).toFixed(2),
        vol: Math.round(clamp(Number(rpc.vol) || fb.perc.vol, -34, -10)),
      },
    };
  });

  const moodLabel = (typeof raw.moodLabel === 'string' && raw.moodLabel.trim())
    ? raw.moodLabel.trim().slice(0, 36)
    : fallbackProfile.moodLabel;

  return {
    rootNote,
    moodLabel,
    global: {
      bpm: Math.round(clamp(Number(rg.bpm) || fg.bpm, 46, 120)),
      reverbDecay: +clamp(Number(rg.reverbDecay) || fg.reverbDecay, 1.8, 9.0).toFixed(2),
      reverbWet: +clamp(Number(rg.reverbWet) || fg.reverbWet, 0.15, 0.82).toFixed(2),
      droneNotes,
      pad: {
        notes: padNotes,
        wave: VALID_WAVES.has(rp.wave) ? rp.wave : fg.pad.wave,
        cutoff: Math.round(clamp(Number(rp.cutoff) || fg.pad.cutoff, 350, 6000)),
        attack: +clamp(Number(rp.attack) || fg.pad.attack, 0.4, 5.0).toFixed(2),
        release: +clamp(Number(rp.release) || fg.pad.release, 1.0, 6.5).toFixed(2),
        vol: Math.round(clamp(Number(rp.vol) || fg.pad.vol, -30, -10)),
      },
    },
    anchors,
  };
}

// =====================================================================
//  CHIAMATA A GEMINI FLASH (REST diretto, zero dipendenze esterne)
//  Preferisce gemini-flash-lite-latest per latenza ~1-2s, disabilita/minimizza
//  il thinking quando supportato e fa auto-discovery su /v1beta/models se serve.
// =====================================================================
const DEFAULT_GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];
let discoveredFlashModel = null;

function buildGeminiPrompt({ memoryText, spaceFeatures, anchors }) {
  const anchorSummary = anchors.map(a => ({
    id: a.id,
    zoneHint: a.title,
    features: a.features,
  }));

  return `Sei un sound designer e compositore di musica generativa ambient/cinematografica per "Remembering", un'esperienza 3D esplorabile in cuffia.
Dato il ricordo testuale dell'utente e le caratteristiche fisiche/cromatiche estratte dallo spazio 3D, genera un profilo musicale JSON espressivo e coerente.

RICORDO DELL'UTENTE:
"${memoryText || 'Nessun testo fornito: interpreta direttamente la geometria e i colori dello spazio.'}"

FEATURE GLOBALI DELLO SPAZIO 3D (valori 0..1 dove non diversamente indicato):
${JSON.stringify(spaceFeatures)}

ANCORE SPAZIALI RILEVATE NELLO SPAZIO (genera una voce distinta per ognuna mantenendo lo stesso "id"):
${JSON.stringify(anchorSummary)}

REGOLE MUSICALI OBBLIGATORIE:
1. REGOLA ARMONICA FONDAMENTALE: scegli UNA SOLA "rootNote" (es. "C", "D", "Eb", "F", "G", "A") e assicurati che "droneNotes", "pad.notes" e tutte le "anchors[].lead.notes" appartengano a scale/modi centrati su QUELLA STESSA TONICA, così che le sovrapposizioni spaziali non stonino mai.
2. Differenza reale tra le ancore: varia timbro ("bell" | "pluck" | "warm" | "glass" | "keys"), registro (ottave 3..5), densità, cutoff e percussione ("tinkle" | "timpani" | "shaker" | "none") in base alle feature locali di ogni ancora e a sfumature del ricordo.
3. Inventa un breve "title" evocativo in italiano (2-4 parole) per ogni ancora coerente col ricordo e con la sua zona.
4. Restituisci SOLO JSON valido con questa struttura esatta:
{
  "rootNote": "D",
  "moodLabel": "Breve etichetta mood (2-3 parole)",
  "global": {
    "bpm": 68,
    "reverbDecay": 5.2,
    "reverbWet": 0.48,
    "droneNotes": ["D2", "A2"],
    "pad": { "notes": ["D3", "A3", "D4", "F#4"], "wave": "triangle", "cutoff": 1400, "attack": 2.5, "release": 4.0, "vol": -18 }
  },
  "anchors": [
    {
      "id": "a1",
      "title": "Finestra sul cortile",
      "text": "Breve evocazione di questa zona",
      "bpm": 70,
      "lead": { "type": "bell", "notes": ["D4", "E4", "F#4", "A4", "B4", "D5"], "density": 0.35, "dur": 1.8, "cutoff": 2400, "vol": -14 },
      "perc": { "kind": "tinkle", "every": 2, "prob": 0.25, "vol": -24 }
    }
  ]
}`;
}

async function discoverFlashModel(apiKey, timeoutMs = 8000) {
  if (discoveredFlashModel) return discoveredFlashModel;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const candidates = (data.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => (m.name || '').replace(/^models\//, ''))
      .filter(name => /gemini/i.test(name) && !/embedding|imagen|veo|tts|audio|live|aqa/i.test(name));
    const preferred = candidates.find(n => /flash-lite/i.test(n))
      || candidates.find(n => /flash/i.test(n))
      || candidates[0]
      || null;
    if (preferred) discoveredFlashModel = preferred;
    return preferred;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiRequest(model, apiKey, prompt, thinkingConfig, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      responseMimeType: 'application/json',
      temperature: 0.8,
      maxOutputTokens: 1024,
    };
    if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      }),
    });
    if (!res.ok) {
      let detail = '';
      try {
        const errJson = await res.json();
        detail = errJson?.error?.message || '';
      } catch { /* ignore */ }
      const err = new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const textPart = parts.find(p => p && !p.thought && typeof p.text === 'string') || parts[0];
    const text = textPart?.text;
    if (!text) throw new Error('risposta vuota');
    const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    return JSON.parse(cleaned);
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiOnce(model, apiKey, prompt) {
  // Prova a ridurre/disabilitare il thinking per avere risposte rapide (~1-3s);
  // se un modello rifiuta thinkingConfig con HTTP 400, ripiega automaticamente sulla config successiva fino a nessuna thinkingConfig.
  const configs = [
    { thinkingBudget: 0 },
    { thinkingLevel: 'minimal' },
    { thinkingLevel: 'low' },
    null,
  ];
  let lastErr = null;
  for (const cfg of configs) {
    try {
      return await callGeminiRequest(model, apiKey, prompt, cfg, 25000);
    } catch (err) {
      lastErr = err;
      const isKeyErr = /api.?key/i.test(err?.message || '');
      if (cfg !== null && err?.status === 400 && !isKeyErr) continue;
      throw err;
    }
  }
  throw lastErr;
}

export async function generateMusicProfile({ memoryText = '', spaceFeatures, anchors = [], apiKey = '', useAI = true }) {
  const local = buildLocalProfile({ memoryText, spaceFeatures, anchors });
  const envKey = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) || '';
  const envModel = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_MODEL) || '';
  const key = (apiKey || envKey || '').trim();

  // Evita chiamate inutili a Gemini se non è stato inserito un ricordo o se useAI è disattivato
  if (!useAI || !key || !memoryText.trim()) return local;

  const prompt = buildGeminiPrompt({ memoryText, spaceFeatures, anchors });
  const modelsToTry = [];
  if (envModel.trim()) modelsToTry.push(envModel.trim());
  if (discoveredFlashModel && !modelsToTry.includes(discoveredFlashModel)) modelsToTry.push(discoveredFlashModel);
  for (const m of DEFAULT_GEMINI_MODELS) {
    if (!modelsToTry.includes(m)) modelsToTry.push(m);
  }

  let lastErr = null;
  let saw404 = false;
  for (const model of modelsToTry) {
    try {
      const raw = await callGeminiOnce(model, key, prompt);
      const sanitized = sanitizeProfile(raw, local.profile, anchors);
      if (sanitized) {
        return {
          profile: sanitized,
          source: 'gemini',
          modelUsed: model,
          moodLabel: sanitized.moodLabel || local.moodLabel,
          warning: null,
        };
      }
    } catch (err) {
      lastErr = err;
      if (err?.status === 404) saw404 = true;
      const retryable = err?.name === 'AbortError' || err?.status === 404 || err?.status === 429 || err?.status === 503;
      if (!retryable) break;
    }
  }

  // Se tutti gli alias hanno restituito 404, scopre dinamicamente un modello disponibile per questa API key
  if (saw404) {
    const autoModel = await discoverFlashModel(key);
    if (autoModel && !modelsToTry.includes(autoModel)) {
      try {
        const raw = await callGeminiOnce(autoModel, key, prompt);
        const sanitized = sanitizeProfile(raw, local.profile, anchors);
        if (sanitized) {
          return {
            profile: sanitized,
            source: 'gemini',
            modelUsed: autoModel,
            moodLabel: sanitized.moodLabel || local.moodLabel,
            warning: null,
          };
        }
      } catch (err) {
        lastErr = err;
      }
    }
  }

  console.warn('Gemini non disponibile, uso fallback locale:', lastErr?.message || lastErr);
  const shortReason = lastErr?.name === 'AbortError'
    ? 'timeout'
    : (lastErr?.status ? `HTTP ${lastErr.status}` : (lastErr?.message || 'errore API'));
  return {
    ...local,
    warning: `Fallback locale (${shortReason})`,
  };
}
