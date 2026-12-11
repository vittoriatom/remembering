import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import * as Tone from 'tone';

// =====================================================================
//  IMPOSTAZIONI DEL MODELLO (si cambiano per ogni scansione)
// =====================================================================
const MODEL_FILE = '/piano1.glb';
const TARGET_HEIGHT = null;               // null = scala originale (la Picture Gallery usava 7.1)
const FLOOR_Y = 4.5;                      // altezza del pavimento di questo piano
const START_AT = [1.25, 11.5];            // x, z di partenza (Morning Room)
const BOUNDS = { minX: -12, maxX: 13.5, minZ: -8, maxZ: 24 };   // per non uscire dal piano
const SKIP_NAMES = /floor.?plan|mirror/i; // oggetti da non trasformare in punti (planimetria, specchio)
const TOTAL_POINTS = 3000000;             // più punti = ambiente più leggibile, ma più pesante (prova 1500000 se è lento)
const START_POS = [0, 1.6, 6];            // solo per la stanza di prova

// Le sale: rettangoli x/z sul pavimento (servono per il nome della sala e per la mappa)
const ROOMS = [
  { name: 'Great Drawing Room', x: [-5.1, 7.5],   z: [15.4, 23.2], note: 'La sala più sontuosa della casa: feste, musica e balli, in stile barocco.' },
  { name: 'Armoury',            x: [5.5, 13.0],   z: [7.7, 14.7],  note: 'La parte principale della collezione di armi e armature antiche di Wilhelmina.' },
  { name: 'Dining Room',        x: [-11.7, -4.9], z: [-3.5, 7.6],  note: 'I pasti di ogni giorno e le cene di festa, con un tavolo che arrivava a 30 ospiti.' },
  { name: 'Morning Room',       x: [-2.6, 5.1],   z: [8.2, 14.8],  note: 'Qui Wilhelmina riceveva le visite e sbrigava la corrispondenza.' },
  { name: 'Upper Vestibule',    x: [-11.5, -3.0], z: [7.3, 15.9],  note: "L'ingresso principale, con i ritratti degli antenati lungo le scale." },
  { name: 'Smoking Room',       x: [7.7, 13.1],   z: [15.5, 23.1], note: 'Dopo cena i signori fumavano e chiacchieravano; di solito era il salotto di famiglia.' },
  { name: 'Small Drawing Room', x: [-11.4, -5.3], z: [15.9, 22.9], note: 'Dopo cena le signore si ritiravano qui, tra bevande e conversazione.' },
  { name: 'Billiard Room',      x: [7.3, 13.1],   z: [-1.2, 6.8],  note: 'Per socializzare tra signori: chi non giocava guardava dalla panca a muro.' },
  { name: 'Porcelain Room',     x: [6.6, 13.3],   z: [-6.6, -1.8], note: 'Costruita per la collezione di porcellane europee: più di 500 pezzi.' },
  { name: 'Serving Room',       x: [-11.7, -4.2], z: [-7.5, -3.8], note: "Qui i domestici lucidavano l'argenteria e rifinivano i piatti prima di servirli." },
];
ROOMS.forEach(r => (r.w = 0));

// =====================================================================
//  MUSICA DI OGNI SALA
//  Tutte le sale condividono la stessa nota di base (RE) cambiando modo e carattere,
//  così le sfumature tra una sala e l'altra non stonano.
//  Si può cambiare tutto da qui: bpm (velocità), density (quante note), vol (volume in dB),
//  reverb (quanta eco, da 0 a 1), notes (le note disponibili, dalla più grave alla più acuta).
//  lead.type: bell | pluck | harpsichord | warm | brass | strings
//  perc.kind: timpani | clang | tick | click | tinkle
// =====================================================================
const MUSIC = {
  'Small Drawing Room': {   // intima, conversazione a bassa voce
    bpm: 66, reverb: 0.5,
    pad:  { notes: ['G3', 'B3', 'D4', 'F#4'], vol: -17, attack: 3, release: 4, every: 8 },
    lead: { type: 'bell', notes: ['F#4', 'A4', 'B4', 'D5', 'E5', 'F#5'], density: 0.28, dur: 3, vol: -16 },
  },
  'Great Drawing Room': {   // barocco, festa e danza
    bpm: 104, reverb: 0.6,
    pad:  { notes: ['D3', 'A3', 'D4', 'F#4'], vol: -18, attack: 1.5, every: 4 },
    lead: { type: 'harpsichord', notes: ['D4', 'E4', 'F#4', 'G4', 'A4', 'B4', 'C#5', 'D5', 'E5'], density: 0.75, dur: 0.6, vol: -15 },
    bass: { notes: ['D2', 'A2', 'D2', 'F#2'], vol: -14, prob: 0.9 },
  },
  'Smoking Room': {         // caldo, lento, fumo e chiacchiere
    bpm: 58, reverb: 0.45,
    pad:  { notes: ['D3', 'F3', 'A3', 'C4'], vol: -16, attack: 3.5, release: 4, every: 8, wave: 'triangle' },
    lead: { type: 'warm', notes: ['D3', 'F3', 'G3', 'A3', 'C4', 'D4'], density: 0.2, dur: 2.5, vol: -14 },
    bass: { notes: ['D2', 'A2'], vol: -16, prob: 0.2 },
  },
  'Armoury': {              // solenne, metallico, tamburi
    bpm: 72, reverb: 0.7,
    pad:  { notes: ['D2', 'A2', 'D3', 'F3'], vol: -15, attack: 2.5, release: 4, every: 8 },
    lead: { type: 'brass', notes: ['D3', 'Eb3', 'F3', 'A3', 'Bb3'], density: 0.12, dur: 2.5, vol: -13 },
    perc: [
      { kind: 'timpani', note: 'D2', every: 2, prob: 0.45, vol: -10 },
      { kind: 'clang', note: 'A3', every: 4, prob: 0.2, vol: -24 },
    ],
  },
  'Morning Room': {         // mattina ordinata, penna e orologio
    bpm: 88, reverb: 0.35,
    pad:  { notes: ['D3', 'F#3', 'A3', 'E4'], vol: -19, attack: 2, release: 3, every: 8 },
    lead: { type: 'pluck', notes: ['D5', 'E5', 'F#5', 'A5', 'B5'], density: 0.4, dur: 0.5, vol: -12 },
    perc: [{ kind: 'tick', every: 1, prob: 1, vol: -22 }],
  },
  'Upper Vestibule': {      // cerimoniale, marmo, grande eco
    bpm: 54, reverb: 1.0,
    pad:  { notes: ['D3', 'A3', 'D4', 'F#4', 'A4'], vol: -16, attack: 4, release: 5, every: 8 },
    lead: { type: 'strings', notes: ['A4', 'D5', 'E5', 'F#5', 'A5'], density: 0.1, dur: 4, vol: -16 },
    perc: [{ kind: 'timpani', note: 'D2', every: 8, prob: 0.3, vol: -16 }],
  },
  'Dining Room': {          // conviviale, liuto e tavola apparecchiata
    bpm: 104, reverb: 0.4,
    pad:  { notes: ['D3', 'A3', 'C4', 'F#4'], vol: -19, attack: 1.5, release: 3, every: 4 },
    lead: { type: 'pluck', notes: ['D4', 'E4', 'F#4', 'A4', 'B4', 'C5', 'D5'], density: 0.6, dur: 0.5, vol: -12 },
    bass: { notes: ['D2', 'D2', 'A2', 'C3'], vol: -15, prob: 0.85 },
  },
  'Serving Room': {         // argenteria, andirivieni veloce
    bpm: 126, reverb: 0.15,
    lead: { type: 'pluck', notes: ['A4', 'D5', 'E5', 'F#5', 'A5', 'B5'], density: 0.45, dur: 0.2, vol: -14 },
    perc: [
      { kind: 'tinkle', notes: ['D6', 'A6', 'F#6', 'E6'], every: 0.5, prob: 0.3, vol: -24 },
      { kind: 'click', every: 1, prob: 0.35, vol: -22 },
    ],
  },
  'Porcelain Room': {       // fragile, vetro, campanelle acute
    bpm: 60, reverb: 0.9,
    pad:  { notes: ['D4', 'F#4', 'A4', 'C#5'], vol: -22, attack: 4, release: 5, every: 8 },
    lead: { type: 'bell', notes: ['A5', 'B5', 'D6', 'E6', 'F#6'], density: 0.22, dur: 3, vol: -18 },
  },
  'Billiard Room': {        // rilassato, swing, colpi di stecca
    bpm: 92, reverb: 0.3, swing: 0.25,
    pad:  { notes: ['D3', 'F3', 'A3', 'C4', 'E4'], vol: -21, attack: 2, release: 3, every: 8, wave: 'triangle' },
    lead: { type: 'pluck', notes: ['A3', 'C4', 'D4', 'F4', 'G4', 'A4'], density: 0.28, dur: 0.5, vol: -12 },
    bass: { notes: ['D2', 'F2', 'G2', 'A2', 'C3', 'A2', 'G2', 'F2'], vol: -14, prob: 0.9 },
    perc: [{ kind: 'click', every: 1, prob: 0.28, vol: -18 }],
  },
};

let eyeY = 1.6;
let modelLoaded = false;

// =====================================================================
//  PUNTI DI INTERESSE PER LA MUSICA (per ora solo quelli della stanza di prova)
// =====================================================================
const ANCHORS = [
  { id: 'q1', title: 'Quadro 1 · Calma blu', pos: [-4, 1.6, -8], axis: 'z', color: 0x3a6ea5,
    radius: 6, bpm: 54, wave: 'triangle', density: 0.25,
    chord: ['D3', 'F3', 'A3', 'C4'], melody: ['D4', 'F4', 'A4', 'C5', 'E4'] },
  { id: 'q2', title: 'Quadro 2 · Tensione rossa', pos: [4, 1.6, -8], axis: 'z', color: 0xd14b3a,
    radius: 6, bpm: 110, wave: 'sawtooth', density: 0.7,
    chord: ['E3', 'G3', 'Bb3'], melody: ['E4', 'G4', 'Bb4', 'C#5', 'D5'] },
  { id: 'q3', title: 'Quadro 3 · Luce gialla', pos: [-7, 1.6, 0], axis: 'x', color: 0xe3b93c,
    radius: 6, bpm: 84, wave: 'triangle', density: 0.45,
    chord: ['C3', 'E3', 'G3', 'B3'], melody: ['C4', 'E4', 'G4', 'A4', 'D5'] },
];
ANCHORS.forEach(a => (a.w = 0));

// =====================================================================
//  SCENA
// =====================================================================
const BG = 0x0b0b0f;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 200);
camera.position.set(...START_POS);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.domElement.id = 'scene';
document.body.appendChild(renderer.domElement);
const PR = renderer.getPixelRatio();

// =====================================================================
//  EFFETTO A PALLINI
//   - pallini piccoli ma mai più piccoli di uMinSize (così le pareti lontane restano visibili)
//   - luce "torcia": le superfici di fronte a te sono più chiare di quelle di taglio
//   - più contrasto e toni scuri schiariti
//   - nebbia: ciò che è lontano sfuma nello sfondo, e si capisce meglio la profondità
// =====================================================================
let dotSize = 14;
const dotMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uSize:     { value: dotSize * PR },
    uMinSize:  { value: 1.6 * PR },
    uMaxSize:  { value: 14 * PR },
    uBg:       { value: new THREE.Color(BG) },
    uFogNear:  { value: 5 },
    uFogFar:   { value: 26 },
    uFogAmt:   { value: 0.85 },
    uContrast: { value: 1.25 },
  },
  vertexColors: true,
  vertexShader: `
    uniform float uSize;
    uniform float uMinSize;
    uniform float uMaxSize;
    varying vec3 vColor;
    varying float vDepth;
    varying float vShade;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vec3 n = normalize(normalMatrix * normal);
      float facing = abs(dot(n, normalize(-mv.xyz)));
      vShade = 0.55 + 0.45 * facing;
      vColor = color;
      vDepth = -mv.z;
      gl_PointSize = clamp(uSize / -mv.z, uMinSize, uMaxSize);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform vec3 uBg;
    uniform float uFogNear;
    uniform float uFogFar;
    uniform float uFogAmt;
    uniform float uContrast;
    varying vec3 vColor;
    varying float vDepth;
    varying float vShade;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      if (dot(c, c) > 0.25) discard;
      vec3 col = pow(vColor, vec3(0.8));
      col = (col - 0.5) * uContrast + 0.5;
      col *= vShade;
      float fog = smoothstep(uFogNear, uFogFar, vDepth) * uFogAmt;
      col = mix(col, uBg, fog);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
});

function addCloud(geometry) {
  const n = geometry.getAttribute('position').count;
  if (!geometry.getAttribute('color')) {
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.8), 3));
  }
  if (!geometry.getAttribute('normal')) {
    const nm = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) nm[i * 3 + 1] = 1;
    geometry.setAttribute('normal', new THREE.BufferAttribute(nm, 3));
  }
  const points = new THREE.Points(geometry, dotMaterial);
  points.frustumCulled = false;
  scene.add(points);
  return points;
}

// =====================================================================
//  STANZA DI PROVA (se non trova il modello)
// =====================================================================
function makeDemoRoom() {
  const pos = [], col = [];
  const push = (x, y, z, c) => { pos.push(x, y, z); col.push(c.r, c.g, c.b); };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const W = 14, H = 4, D = 16;
  const c = new THREE.Color();
  for (let i = 0; i < 90000; i++) {
    let x = rnd(-W / 2, W / 2), y = rnd(0, H), z = rnd(-D / 2, D / 2);
    const s = Math.floor(Math.random() * 6);
    if (s === 0) y = 0; else if (s === 1) y = H;
    else if (s === 2) z = -D / 2; else if (s === 3) z = D / 2;
    else if (s === 4) x = -W / 2; else x = W / 2;
    const l = 0.3 + Math.random() * 0.25;
    c.setRGB(l, l * 0.95, l * 0.9);
    push(x, y, z, c);
  }
  ANCHORS.forEach(a => {
    const base = new THREE.Color(a.color);
    for (let i = 0; i < 9000; i++) {
      const u = rnd(-1.2, 1.2), v = rnd(-0.8, 0.8);
      const cc = base.clone().multiplyScalar(0.6 + Math.random() * 0.6);
      if (a.axis === 'z') push(a.pos[0] + u, a.pos[1] + v, a.pos[2] + 0.02, cc);
      else push(a.pos[0] + 0.02, a.pos[1] + v, a.pos[2] + u, cc);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  addCloud(g);
}

// =====================================================================
//  CARICA IL MODELLO .glb E LO TRASFORMA IN PUNTI
// =====================================================================
const nextFrame = () => new Promise(r => setTimeout(r, 0));

function readTexture(tex) {
  if (!tex || !tex.image) return null;
  const img = tex.image;
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return { data: ctx.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height };
}

function meshArea(mesh) {
  const g = mesh.geometry, p = g.attributes.position, idx = g.index;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = idx ? idx.count : p.count;
  let area = 0;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(p, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(p, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return area;
}

async function meshToPoints(root, onProgress) {
  const meshes = [];
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!o.isMesh || !o.geometry.attributes.position) return;
    const matName = Array.isArray(o.material) ? '' : (o.material.name || '');
    if (SKIP_NAMES.test(o.name) || SKIP_NAMES.test(matName)) return;
    meshes.push(o);
  });
  const areas = meshes.map(meshArea);
  const totalArea = areas.reduce((s, x) => s + x, 0);
  const counts = areas.map(a => Math.round(TOTAL_POINTS * a / totalArea));
  const total = counts.reduce((s, x) => s + x, 0);

  const pos = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  let k = 0, sinceYield = 0;
  const p = new THREE.Vector3(), nrm = new THREE.Vector3();
  const c = new THREE.Color(), uv = new THREE.Vector2();

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const count = counts[i];
    if (count < 1) continue;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const tex = readTexture(mat.map);
    const baseColor = mat.color || new THREE.Color(0.7, 0.7, 0.7);
    const sampler = new MeshSurfaceSampler(mesh).build();
    for (let j = 0; j < count; j++) {
      sampler.sample(p, nrm, c, uv);
      p.applyMatrix4(mesh.matrixWorld);
      nrm.transformDirection(mesh.matrixWorld);
      pos[k * 3] = p.x; pos[k * 3 + 1] = p.y; pos[k * 3 + 2] = p.z;
      nor[k * 3] = nrm.x; nor[k * 3 + 1] = nrm.y; nor[k * 3 + 2] = nrm.z;
      if (tex && mesh.geometry.attributes.uv) {
        const u = ((uv.x % 1) + 1) % 1, v = ((uv.y % 1) + 1) % 1;
        const px = Math.min(tex.w - 1, Math.floor(u * tex.w));
        const py = Math.min(tex.h - 1, Math.floor(v * tex.h));
        const o = (py * tex.w + px) * 4;
        col[k * 3] = tex.data[o] / 255;
        col[k * 3 + 1] = tex.data[o + 1] / 255;
        col[k * 3 + 2] = tex.data[o + 2] / 255;
      } else {
        col[k * 3] = baseColor.r; col[k * 3 + 1] = baseColor.g; col[k * 3 + 2] = baseColor.b;
      }
      k++;
      if (++sinceYield >= 150000) {      // ogni tanto lascia respirare il browser e aggiorna la percentuale
        sinceYield = 0;
        onProgress(k / total);
        await nextFrame();
      }
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.slice(0, k * 3), 3));
  g.setAttribute('color', new THREE.BufferAttribute(col.slice(0, k * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor.slice(0, k * 3), 3));
  return g;
}

async function loadScene() {
  const info = document.getElementById('debug');
  try {
    const head = await fetch(MODEL_FILE, { method: 'HEAD' });
    const type = head.headers.get('content-type') || '';
    if (!head.ok || type.includes('html')) throw new Error('modello non trovato');
  } catch {
    makeDemoRoom();
    return;
  }
  info.textContent = 'Scarico il modello...';
  new GLTFLoader().load(MODEL_FILE, async gltf => {
    try {
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      if (TARGET_HEIGHT) {
        const b0 = new THREE.Box3().setFromObject(root);
        root.scale.multiplyScalar(TARGET_HEIGHT / (b0.max.y - b0.min.y));
        root.updateMatrixWorld(true);
      }
      const geometry = await meshToPoints(root, f => {
        info.textContent = 'Preparo i punti... ' + Math.round(f * 100) + '%';
      });
      addCloud(geometry);
      eyeY = FLOOR_Y + 1.6;
      camera.position.set(START_AT[0], eyeY, START_AT[1]);
      modelLoaded = true;
      minimap.style.display = 'block';
      info.textContent = '';
    } catch (err) {
      console.error(err);
      info.textContent = 'Errore nella preparazione dei punti (guarda la console)';
    }
  }, xhr => {
    if (xhr.total) info.textContent = 'Scarico il modello... ' + Math.round(xhr.loaded / xhr.total * 100) + '%';
  }, err => {
    console.error(err);
    info.textContent = 'Errore nel caricamento del file';
  });
}

// =====================================================================
//  PUNTI DI DEBUG (tasto G)
// =====================================================================
const debugGroup = new THREE.Group();
debugGroup.visible = false;
ANCHORS.forEach(a => {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 12, 12),
    new THREE.MeshBasicMaterial({ color: a.color, wireframe: true })
  );
  m.position.set(...a.pos);
  debugGroup.add(m);
});
scene.add(debugGroup);

// =====================================================================
//  NOME DELLA SALA E MAPPA
// =====================================================================
const roomNameEl = document.getElementById('roomname');
const roomNoteEl = document.getElementById('roomnote');
const minimap = document.getElementById('minimap');
const mctx = minimap.getContext('2d');
const MM_W = 150;
const MM_H = Math.round(MM_W * (BOUNDS.maxZ - BOUNDS.minZ) / (BOUNDS.maxX - BOUNDS.minX));
const DPR = Math.min(devicePixelRatio, 2);
minimap.width = MM_W * DPR; minimap.height = MM_H * DPR;
minimap.style.width = MM_W + 'px'; minimap.style.height = MM_H + 'px';

const toMap = (x, z) => [
  (x - BOUNDS.minX) / (BOUNDS.maxX - BOUNDS.minX) * MM_W,
  (z - BOUNDS.minZ) / (BOUNDS.maxZ - BOUNDS.minZ) * MM_H,
];
const roomAt = (x, z) => ROOMS.find(r => x >= r.x[0] && x <= r.x[1] && z >= r.z[0] && z <= r.z[1]) || null;

let currentRoom = null;
const dirV = new THREE.Vector3();

function updateRoomAndMap() {
  if (!modelLoaded) return;
  const r = roomAt(camera.position.x, camera.position.z);
  if (r && r !== currentRoom) {          // nei passaggi tra una sala e l'altra resta il nome precedente
    currentRoom = r;
    roomNameEl.textContent = r.name;
    roomNoteEl.textContent = r.note;
  }
  if (minimap.style.display === 'none') return;

  mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  mctx.clearRect(0, 0, MM_W, MM_H);
  ROOMS.forEach(room => {
    const [x0, y0] = toMap(room.x[0], room.z[0]);
    const [x1, y1] = toMap(room.x[1], room.z[1]);
    const on = room === currentRoom;
    mctx.fillStyle = on ? 'rgba(255,236,210,0.28)' : 'rgba(255,255,255,0.06)';
    mctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    mctx.strokeStyle = on ? 'rgba(255,236,210,0.8)' : 'rgba(255,255,255,0.25)';
    mctx.lineWidth = 1;
    mctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
  });
  const [px, py] = toMap(camera.position.x, camera.position.z);
  camera.getWorldDirection(dirV);
  mctx.save();
  mctx.translate(px, py);
  mctx.rotate(Math.atan2(dirV.z, dirV.x));
  mctx.fillStyle = '#fff';
  mctx.beginPath();
  mctx.moveTo(6, 0); mctx.lineTo(-4, 3.5); mctx.lineTo(-4, -3.5);
  mctx.closePath();
  mctx.fill();
  mctx.restore();
}

// =====================================================================
//  CONTROLLI
// =====================================================================
const controls = new PointerLockControls(camera, document.body);
const intro = document.getElementById('intro');
const label = document.getElementById('label');
const debug = document.getElementById('debug');
const keys = {};

intro.addEventListener('click', async () => {
  controls.lock();
  try { await startAudio(); } catch (err) { console.error('Errore audio:', err); }
});
controls.addEventListener('lock', () => (intro.style.display = 'none'));
controls.addEventListener('unlock', () => (intro.style.display = 'flex'));

addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'KeyP') {
    const p = camera.position;
    const txt = `[${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}]`;
    console.log('Posizione camera:', txt);
    debug.textContent = 'Posizione: ' + txt;
  }
  if (e.code === 'KeyG') debugGroup.visible = !debugGroup.visible;
  if (e.code === 'KeyV' && audioReady) {
    const dest = Tone.getDestination ? Tone.getDestination() : Tone.Destination;
    dest.mute = !dest.mute;
    debug.textContent = dest.mute ? 'Audio spento' : 'Audio acceso';
  }
  if (e.code === 'KeyM') minimap.style.display = minimap.style.display === 'none' ? 'block' : 'none';
  if (e.code === 'KeyF') dotMaterial.uniforms.uFogAmt.value = dotMaterial.uniforms.uFogAmt.value > 0 ? 0 : 0.85;
  if (e.code === 'KeyZ' || e.code === 'KeyX') {
    dotSize = e.code === 'KeyZ' ? Math.max(4, dotSize - 2) : Math.min(60, dotSize + 2);
    dotMaterial.uniforms.uSize.value = dotSize * PR;
    debug.textContent = 'Pallini: ' + dotSize;
  }
});
addEventListener('keyup', e => (keys[e.code] = false));

// =====================================================================
//  AUDIO (Tone.js)
// =====================================================================
let audioReady = false;
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Strumento "melodico" di una sala
function makeLead(type, bus, vol) {
  let synth, filt = null;
  switch (type) {
    case 'bell':
      synth = new Tone.FMSynth({
        harmonicity: 3.01, modulationIndex: 12, oscillator: { type: 'sine' },
        envelope: { attack: 0.005, decay: 1.8, sustain: 0, release: 3 },
        modulation: { type: 'square' },
        modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0, release: 0.5 },
      });
      break;
    case 'pluck':
      synth = new Tone.PluckSynth({ attackNoise: 1.2, dampening: 3800, resonance: 0.95 });
      break;
    case 'harpsichord':
      synth = new Tone.Synth({ oscillator: { type: 'sawtooth' }, envelope: { attack: 0.002, decay: 0.3, sustain: 0, release: 0.3 } });
      filt = new Tone.Filter(3200, 'lowpass');
      break;
    case 'warm':
      synth = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.08, decay: 0.5, sustain: 0.3, release: 1.6 } });
      filt = new Tone.Filter(1600, 'lowpass');
      break;
    case 'brass':
      synth = new Tone.Synth({ oscillator: { type: 'sawtooth' }, envelope: { attack: 0.2, decay: 0.4, sustain: 0.6, release: 1 } });
      filt = new Tone.Filter(700, 'lowpass');
      break;
    case 'strings':
      synth = new Tone.Synth({ oscillator: { type: 'fatsawtooth', count: 3, spread: 25 }, envelope: { attack: 0.6, decay: 0.5, sustain: 0.8, release: 2.5 } });
      filt = new Tone.Filter(1300, 'lowpass');
      break;
    default:
      synth = new Tone.Synth();
  }
  synth.volume.value = vol;
  if (filt) { synth.connect(filt); filt.connect(bus); } else { synth.connect(bus); }
  return {
    play(note, dur, time, vel) {
      if (type === 'pluck') synth.triggerAttack(note, time);
      else synth.triggerAttackRelease(note, dur, time, vel);
    },
  };
}

// Percussioni e piccoli rumori di una sala
function makePerc(p, bus) {
  const vol = p.vol ?? -18;
  if (p.kind === 'timpani') {
    const s = new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 2, envelope: { attack: 0.001, decay: 0.7, sustain: 0, release: 1 } });
    s.volume.value = vol; s.connect(bus);
    return { play: (time, vel) => s.triggerAttackRelease(p.note || 'D2', '8n', time, vel) };
  }
  if (p.kind === 'clang') {
    const s = new Tone.FMSynth({ harmonicity: 5.4, modulationIndex: 20, envelope: { attack: 0.001, decay: 2, sustain: 0, release: 2 }, modulationEnvelope: { attack: 0.001, decay: 1, sustain: 0, release: 1 } });
    s.volume.value = vol; s.connect(bus);
    return { play: (time, vel) => s.triggerAttackRelease(p.note || 'A3', '4n', time, vel) };
  }
  if (p.kind === 'tinkle') {
    const s = new Tone.FMSynth({ harmonicity: 3.5, modulationIndex: 8, envelope: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.6 }, modulationEnvelope: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.2 } });
    s.volume.value = vol; s.connect(bus);
    return { play: (time, vel) => s.triggerAttackRelease(pick(p.notes), '16n', time, vel) };
  }
  // tick (orologio) e click (palle da biliardo): brevi rumori filtrati
  const filt = p.kind === 'tick' ? new Tone.Filter(4000, 'highpass') : new Tone.Filter(1800, 'bandpass');
  const n = new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: p.kind === 'tick' ? 0.03 : 0.05, sustain: 0 } });
  n.volume.value = vol; n.connect(filt); filt.connect(bus);
  return { play: (time, vel) => n.triggerAttackRelease('64n', time, vel) };
}

function buildRoomMusic(room, makeBus) {
  const m = MUSIC[room.name];
  if (!m) return;
  const beat = 60 / m.bpm;
  const bus = makeBus(m.reverb);
  room.gain = bus;
  const active = () => room.w > 0.04;       // se sei lontano, la sala non suona (e non consuma)

  if (m.pad) {
    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: m.pad.wave || 'sine' },
      envelope: { attack: m.pad.attack, decay: 0.5, sustain: 0.8, release: m.pad.release || 3 },
    });
    pad.volume.value = m.pad.vol;
    pad.connect(bus);
    const every = m.pad.every || 4;
    new Tone.Loop(time => {
      if (!active()) return;
      pad.triggerAttackRelease(m.pad.notes, beat * every * 0.95, time, 0.6);
    }, beat * every).start(0);
  }

  if (m.lead) {
    const lead = makeLead(m.lead.type, bus, m.lead.vol);
    const notes = m.lead.notes;
    const step = beat / 2;
    let idx = Math.floor(notes.length / 2), count = 0;
    new Tone.Loop(time => {
      count++;
      if (!active() || Math.random() > m.lead.density) return;
      idx = clampInt(idx + pick([-2, -1, -1, 0, 1, 1, 2]), 0, notes.length - 1);   // melodia che sale e scende per gradi
      const t = time + (m.swing && count % 2 === 0 ? step * m.swing : 0);
      lead.play(notes[idx], beat * (m.lead.dur || 0.5), t, 0.5 + Math.random() * 0.4);
    }, step).start(0);
  }

  if (m.bass) {
    const b = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.02, decay: 0.3, sustain: 0.4, release: 0.5 } });
    b.volume.value = m.bass.vol;
    b.connect(bus);
    let i = 0;
    new Tone.Loop(time => {
      const note = m.bass.notes[i++ % m.bass.notes.length];
      if (!active() || Math.random() > (m.bass.prob ?? 1)) return;
      b.triggerAttackRelease(note, beat * 0.8, time, 0.7);
    }, beat).start(0);
  }

  (m.perc || []).forEach(p => {
    const v = makePerc(p, bus);
    new Tone.Loop(time => {
      if (!active() || Math.random() > p.prob) return;
      v.play(time, 0.4 + Math.random() * 0.5);
    }, beat * (p.every || 1)).start(0);
  });
}

async function startAudio() {
  if (audioReady) return;
  await Tone.start();

  const limiter = new Tone.Limiter(-2).toDestination();
  const master = new Tone.Gain(0.9).connect(limiter);
  const reverb = new Tone.Reverb({ decay: 7, wet: 1 });
  await reverb.generate();
  reverb.connect(master);

  // Ogni sala ha il suo "canale": suono diretto + una quantità di eco
  const makeBus = send => {
    const g = new Tone.Gain(0);
    g.connect(master);
    const s = new Tone.Gain(send);
    g.connect(s);
    s.connect(reverb);
    return g;
  };

  // Bordone di RE sempre presente: collega tutte le sale
  const drone = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'sine' },
    envelope: { attack: 6, decay: 0, sustain: 1, release: 6 },
  });
  drone.volume.value = -26;
  drone.connect(master);
  drone.triggerAttack(['D2', 'A2']);

  // Quadri di prova (solo per la stanza di prova)
  ANCHORS.forEach(a => {
    const beat = 60 / a.bpm;
    a.gain = makeBus(0.5);

    a.pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 2, decay: 0.5, sustain: 0.8, release: 3 },
    }).connect(a.gain);
    a.pad.volume.value = -10;

    a.lead = new Tone.Synth({
      oscillator: { type: a.wave },
      envelope: { attack: 0.02, decay: 0.3, sustain: 0.1, release: 1.2 },
    }).connect(a.gain);
    a.lead.volume.value = -14;

    new Tone.Loop(time => {
      if (a.w < 0.03) return;
      a.pad.triggerAttackRelease(a.chord, beat * 3.5, time);
    }, beat * 4).start(0);

    new Tone.Loop(time => {
      if (a.w < 0.03 || Math.random() > a.density) return;
      const note = a.melody[Math.floor(Math.random() * a.melody.length)];
      a.lead.triggerAttackRelease(note, beat * 0.5, time);
    }, beat / 2).start(0);
  });

  // Le sale del museo
  ROOMS.forEach(r => buildRoomMusic(r, makeBus));

  const transport = Tone.getTransport ? Tone.getTransport() : Tone.Transport;
  transport.start();
  audioReady = true;
}

// Volume di ogni sala in base a quanto sei vicino: dentro = pieno, vicino a una porta = si sente appena
const FADE_DIST = 4;   // metri
function updateRooms(dt) {
  if (!modelLoaded) return;
  const x = camera.position.x, z = camera.position.z;
  ROOMS.forEach(r => {
    const dx = Math.max(r.x[0] - x, 0, x - r.x[1]);
    const dz = Math.max(r.z[0] - z, 0, z - r.z[1]);
    const target = Math.max(0, 1 - Math.hypot(dx, dz) / FADE_DIST);
    r.w += (target - r.w) * Math.min(1, dt * 2.5);
    if (r.gain) r.gain.gain.rampTo(0.9 * Math.pow(r.w, 1.5), 0.3);
  });
}

// =====================================================================
//  PESI: QUALE QUADRO STO GUARDANDO / QUANTO SONO VICINO
// =====================================================================
const dir = new THREE.Vector3();
const tmp = new THREE.Vector3();
function updateAnchors(dt) {
  camera.getWorldDirection(dir);
  let best = null;
  ANCHORS.forEach(a => {
    tmp.set(...a.pos).sub(camera.position);
    const dist = tmp.length();
    const facing = Math.max(0, dir.dot(tmp.normalize()));
    const target = modelLoaded ? 0 : Math.max(0, 1 - dist / a.radius) * (0.3 + 0.7 * facing);
    a.w += (target - a.w) * Math.min(1, dt * 3);
    if (a.gain) a.gain.gain.rampTo(a.w, 0.2);
    if (!best || a.w > best.w) best = a;
  });
  if (best && best.w > 0.25) {
    label.textContent = best.title;
    label.style.opacity = 1;
  } else {
    label.style.opacity = 0;
  }
}

// =====================================================================
//  LOOP
// =====================================================================
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = clock.getDelta();
  if (controls.isLocked) {
    const speed = (keys.ShiftLeft || keys.ShiftRight ? 6 : 3) * dt;
    if (keys.KeyW) controls.moveForward(speed);
    if (keys.KeyS) controls.moveForward(-speed);
    if (keys.KeyD) controls.moveRight(speed);
    if (keys.KeyA) controls.moveRight(-speed);
    camera.position.y = eyeY;
    if (modelLoaded) {
      camera.position.x = THREE.MathUtils.clamp(camera.position.x, BOUNDS.minX, BOUNDS.maxX);
      camera.position.z = THREE.MathUtils.clamp(camera.position.z, BOUNDS.minZ, BOUNDS.maxZ);
    }
  }
  updateAnchors(dt);
  updateRooms(dt);
  updateRoomAndMap();
  renderer.render(scene, camera);
}
animate();
loadScene();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});