import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import * as Tone from 'tone';
import { analyzeCloud, canStand, moodAt } from './analyze.js';

// =====================================================================
//  IMPOSTAZIONI
//  Basta mettere un file .glb in public/ e chiamarlo render.glb
//  (oppure aprire la pagina con  ?model=nomefile.glb ).
//  Tutto il resto (pavimento, scala, partenza, mappa, musica) è automatico.
// =====================================================================
const MODEL_FILE = '/' + (new URLSearchParams(location.search).get('model') || 'render.glb');
const MAX_POINTS = 3000000;       // massimo di punti (abbassalo, es. 1500000, se il computer è lento)
const POINTS_PER_M2 = 2500;       // densità desiderata: i modelli piccoli usano meno punti
const EYE_HEIGHT = 1.6;           // altezza degli occhi sopra il pavimento (metri)
const MODEL_CREDIT = '';          // es. 'Modello 3D: Nome Autore · CC BY 4.0' (appare in basso a sinistra)
const SKIP_NAMES = /floor.?plan|mirror/i;   // oggetti da non trasformare in punti

// =====================================================================
//  STATO
// =====================================================================
let world = null;                 // risultato dell'analisi (si riempie dopo il caricamento)
let modelLoaded = false;
let collisions = true;
let eyeY = EYE_HEIGHT;
let audioReady = false;

// =====================================================================
//  SCENA
// =====================================================================
const BG = 0x0b0b0f;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.05, 300);
camera.rotation.order = 'YXZ';
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.domElement.id = 'scene';
document.body.appendChild(renderer.domElement);
const PR = renderer.getPixelRatio();

// =====================================================================
//  EFFETTO A PALLINI
// =====================================================================
let dotSize = 14;
const dotMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uSize:     { value: dotSize * PR },
    uMinSize:  { value: 1.6 * PR },
    uMaxSize:  { value: 14 * PR },
    uBg:       { value: new THREE.Color(BG) },
    uFogNear:  { value: 4 },
    uFogFar:   { value: 20 },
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
  const points = new THREE.Points(geometry, dotMaterial);
  points.frustumCulled = false;
  scene.add(points);
  return points;
}

// =====================================================================
//  CARICAMENTO DEL MODELLO E TRASFORMAZIONE IN PUNTI
// =====================================================================
const debug = document.getElementById('debug');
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
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();   // molte scansioni non hanno le normali
    meshes.push(o);
  });
  if (!meshes.length) throw new Error('nessuna mesh nel file');
  const areas = meshes.map(meshArea);
  const totalArea = areas.reduce((s, x) => s + x, 0);
  const TOTAL = Math.round(Math.min(MAX_POINTS, Math.max(600000, totalArea * POINTS_PER_M2)));
  const counts = areas.map(a => Math.round(TOTAL * a / totalArea));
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
    const hasVertexColor = !!mesh.geometry.attributes.color;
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
      } else if (hasVertexColor) {            // scansioni con colori sui vertici invece delle texture
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      } else {
        col[k * 3] = baseColor.r; col[k * 3 + 1] = baseColor.g; col[k * 3 + 2] = baseColor.b;
      }
      k++;
      if (++sinceYield >= 150000) {
        sinceYield = 0;
        onProgress(k / total);
        await nextFrame();
      }
    }
  }
  return { pos: pos.slice(0, k * 3), col: col.slice(0, k * 3), nor: nor.slice(0, k * 3), count: k };
}

// Stanza di prova, se non c'è nessun modello
function makeDemoCloud() {
  const N = 200000, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), nor = new Float32Array(N * 3);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const W = 10, H = 3.2, D = 12;
  for (let i = 0; i < N; i++) {
    let x = rnd(-W / 2, W / 2), y = rnd(0, H), z = rnd(-D / 2, D / 2), nx = 0, ny = 0, nz = 0;
    const s = Math.floor(Math.random() * 6);
    if (s === 0) { y = 0; ny = 1; } else if (s === 1) { y = H; ny = -1; }
    else if (s === 2) { z = -D / 2; nz = 1; } else if (s === 3) { z = D / 2; nz = -1; }
    else if (s === 4) { x = -W / 2; nx = 1; } else { x = W / 2; nx = -1; }
    const l = 0.3 + Math.random() * 0.25;
    pos.set([x, y, z], i * 3); nor.set([nx, ny, nz], i * 3); col.set([l, l * 0.95, l * 0.9], i * 3);
  }
  return { pos, col, nor, count: N };
}

function loadGLB(url, onProgress) {
  return new Promise((resolve, reject) => new GLTFLoader().load(url, resolve, onProgress, reject));
}

async function loadScene() {
  let cloud;
  try {
    const head = await fetch(MODEL_FILE, { method: 'HEAD' });
    const type = head.headers.get('content-type') || '';
    if (!head.ok || type.includes('html')) throw new Error('modello non trovato');
    debug.textContent = 'Scarico il modello...';
    const gltf = await loadGLB(MODEL_FILE, xhr => {
      if (xhr.total) debug.textContent = 'Scarico il modello... ' + Math.round(xhr.loaded / xhr.total * 100) + '%';
    });
    gltf.scene.updateMatrixWorld(true);
    cloud = await meshToPoints(gltf.scene, f => (debug.textContent = 'Preparo i punti... ' + Math.round(f * 100) + '%'));
  } catch (err) {
    console.error(err);
    debug.textContent = 'Modello non caricato (' + (err.message || err) + '): stanza di prova';
    cloud = makeDemoCloud();
  }

  debug.textContent = 'Analizzo lo spazio...';
  await nextFrame();
  world = analyzeCloud(cloud, { eyeHeight: EYE_HEIGHT });

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(cloud.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(cloud.col, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(cloud.nor, 3));
  addCloud(g);

  // adatta nebbia, partenza e mappa a questo modello
  const dg = world.diag;
  dotMaterial.uniforms.uFogNear.value = Math.max(3, dg * 0.15);
  dotMaterial.uniforms.uFogFar.value = Math.max(14, dg * 0.8);
  eyeY = world.eye;
  camera.position.set(world.start.x, eyeY, world.start.z);
  camera.rotation.set(0, world.start.yaw, 0);
  buildMinimap();
  modelLoaded = true;
  minimap.style.display = 'block';
  debug.textContent = '';
  if (MODEL_CREDIT) document.getElementById('credit').textContent = MODEL_CREDIT;
  console.log('Analisi:', { scala: world.scale, pavimento: world.floorY.toFixed(2), soffitto: world.ceilY.toFixed(2),
    partenza: world.start, punti: cloud.count });
}

// =====================================================================
//  MAPPA (disegnata dai colori del modello, vista dall'alto)
// =====================================================================
const minimap = document.getElementById('minimap');
const mctx = minimap.getContext('2d');
const DPR = Math.min(devicePixelRatio, 2);
let MM_W = 150, MM_H = 150, mapImg = null;

function buildMinimap() {
  const { grid, bounds } = world;
  const ex = bounds.maxX - bounds.minX, ez = bounds.maxZ - bounds.minZ;
  const MAXS = 190;
  MM_W = ex >= ez ? MAXS : Math.round(MAXS * ex / ez);
  MM_H = ex >= ez ? Math.round(MAXS * ez / ex) : MAXS;
  minimap.width = MM_W * DPR; minimap.height = MM_H * DPR;
  minimap.style.width = MM_W + 'px'; minimap.style.height = MM_H + 'px';
  const cv = document.createElement('canvas');
  cv.width = grid.nx; cv.height = grid.nz;
  const cx = cv.getContext('2d');
  const img = cx.createImageData(grid.nx, grid.nz);
  for (let k = 0; k < grid.nx * grid.nz; k++) {
    let r = 0, g = 0, b = 0, a = 0;
    if (grid.obst[k]) {
      r = 255; g = 245; b = 230; a = 150;
    } else if (grid.walk[k]) {
      r = 255; g = 255; b = 255; a = 28;
    }
    img.data[k * 4] = r; img.data[k * 4 + 1] = g; img.data[k * 4 + 2] = b; img.data[k * 4 + 3] = a;
  }
  cx.putImageData(img, 0, 0);
  mapImg = cv;
}

const toMap = (x, z) => {
  const { grid } = world;
  return [(x - grid.x0) / (grid.nx * grid.cell) * MM_W, (z - grid.z0) / (grid.nz * grid.cell) * MM_H];
};
const dirV = new THREE.Vector3();

function drawMinimap() {
  if (!modelLoaded || minimap.style.display === 'none') return;
  mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  mctx.clearRect(0, 0, MM_W, MM_H);
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(mapImg, 0, 0, MM_W, MM_H);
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
const keys = {};

intro.addEventListener('click', async () => {
  if (!modelLoaded) return;
  controls.lock();
  try { await startAudio(); } catch (err) { console.error('Errore audio:', err); }
});
controls.addEventListener('lock', () => (intro.style.display = 'none'));
controls.addEventListener('unlock', () => (intro.style.display = 'flex'));

addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'KeyP') {
    const p = camera.position;
    const m = mood;
    debug.textContent = `Posizione [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}] · luce ${m.bright.toFixed(2)} colore ${m.sat.toFixed(2)} caldo ${m.warm.toFixed(2)} spazio ${m.open.toFixed(2)}`;
    console.log(debug.textContent);
  }
  if (e.code === 'KeyC') {
    collisions = !collisions;
    debug.textContent = collisions ? 'Muri attivi' : 'Muri disattivati (puoi attraversare tutto)';
  }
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

// Muove la camera ma non attraverso muri e mobili; se sei incastrato puoi sempre uscire
function move(forward, right) {
  const old = camera.position.clone();
  if (forward) controls.moveForward(forward);
  if (right) controls.moveRight(right);
  const nx = camera.position.x, nz = camera.position.z;
  if (!collisions || !world) return;
  const wasFree = canStand(world.grid, old.x, old.z);
  if (!wasFree) return;
  if (canStand(world.grid, nx, nz)) return;
  if (canStand(world.grid, nx, old.z)) { camera.position.z = old.z; return; }   // scivola lungo il muro
  if (canStand(world.grid, old.x, nz)) { camera.position.x = old.x; return; }
  camera.position.x = old.x; camera.position.z = old.z;
}

// =====================================================================
//  MUSICA CHE SI ADATTA AL LUOGO
//  Ogni punto del modello ha un'"atmosfera" ricavata dai suoi colori:
//   luce  -> velocità, strumenti (campane se è chiaro, suono caldo se è scuro), scala musicale
//   caldo -> scala maggiore (colori caldi) o minore (colori freddi)
//   colore-> piccoli suoni brillanti
//   spazio-> quanta eco (ambienti ampi = molta eco)
//   luogo molto scuro -> tamburi profondi
//  Tutto resta sulla nota RE, così i passaggi non stonano.
// =====================================================================
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const MODES = {
  aeolian:    [0, 2, 3, 5, 7, 8, 10],
  dorian:     [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  major:      [0, 2, 4, 7, 9],
};
function scaleNotes(mode, root, octaves) {
  const steps = MODES[mode], out = [];
  for (let o = 0; o < octaves; o++) for (const s of steps) out.push(Tone.Frequency(root).transpose(s + 12 * o).toNote());
  return out;
}

let mood = { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5 };
const smoothMood = { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5 };
let moodTimer = 0;
let engine = null;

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
    default:   // 'warm'
      synth = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.08, decay: 0.5, sustain: 0.3, release: 1.6 } });
      filt = new Tone.Filter(1600, 'lowpass');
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

async function startAudio() {
  if (audioReady) return;
  await Tone.start();
  const transport = Tone.getTransport ? Tone.getTransport() : Tone.Transport;

  const limiter = new Tone.Limiter(-2).toDestination();
  const master = new Tone.Gain(0.9).connect(limiter);
  const reverb = new Tone.Reverb({ decay: 7, wet: 1 });
  await reverb.generate();
  reverb.connect(master);

  const bus = new Tone.Gain(1).connect(master);
  const send = new Tone.Gain(0.5);
  bus.connect(send); send.connect(reverb);

  const drone = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'sine' },
    envelope: { attack: 6, decay: 0, sustain: 1, release: 6 },
  });
  drone.volume.value = -26;
  drone.connect(master);
  drone.triggerAttack(['D2', 'A2']);

  // tre voci melodiche, mescolate in base alla luce del luogo
  const mix = { bell: new Tone.Gain(0).connect(bus), pluck: new Tone.Gain(0).connect(bus), warm: new Tone.Gain(0).connect(bus) };
  const leads = {
    bell: makeLead('bell', mix.bell, -16),
    pluck: makeLead('pluck', mix.pluck, -12),
    warm: makeLead('warm', mix.warm, -13),
  };
  const pad = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: 3, decay: 0.5, sustain: 0.8, release: 4 },
  });
  pad.volume.value = -18; pad.connect(bus);
  const bass = new Tone.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.02, decay: 0.3, sustain: 0.4, release: 0.5 } });
  bass.volume.value = -15; bass.connect(bus);
  const timp = new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 2, envelope: { attack: 0.001, decay: 0.7, sustain: 0, release: 1 } });
  timp.volume.value = -11; timp.connect(bus);
  const tinkle = new Tone.FMSynth({ harmonicity: 3.5, modulationIndex: 8, envelope: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.6 }, modulationEnvelope: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.2 } });
  tinkle.volume.value = -24; tinkle.connect(bus);

  engine = { mode: 'dorian', mix, send, transport };
  const mm = () => smoothMood;
  let deg = 4, bassI = 0;

  // accordi: cambiano ogni 2 battute, dalla scala del momento
  new Tone.Loop(time => {
    const sc = scaleNotes(engine.mode, 'D3', 2);
    const root = pick([0, 0, 2, 3, 4]);
    pad.triggerAttackRelease([sc[root], sc[root + 2], sc[root + 4]], '2m', time, 0.55);
  }, '2m').start(0);

  // melodia
  new Tone.Loop(time => {
    const m = mm();
    const density = 0.1 + 0.5 * m.bright + 0.1 * m.sat;
    if (Math.random() > density) return;
    const sc = scaleNotes(engine.mode, 'D4', 2);
    deg = clampInt(deg + pick([-2, -1, -1, 0, 1, 1, 2]), 0, sc.length - 1);
    const note = sc[deg];
    const w = { bell: engine.mix.bell.gain.value, pluck: engine.mix.pluck.gain.value, warm: engine.mix.warm.gain.value };
    const tot = w.bell + w.pluck + w.warm || 1;
    let r = Math.random() * tot, which = 'warm';
    if ((r -= w.bell) < 0) which = 'bell'; else if ((r -= w.pluck) < 0) which = 'pluck';
    const hi = which === 'bell' ? Tone.Frequency(note).transpose(12).toNote() : note;
    leads[which].play(hi, which === 'warm' ? '4n' : '8n', time, 0.5 + Math.random() * 0.4);
  }, '8n').start(0);

  // basso
  new Tone.Loop(time => {
    const m = mm();
    if (m.bright < 0.25 || Math.random() > 0.55 + 0.3 * m.bright) return;
    const sc = scaleNotes(engine.mode, 'D2', 1);
    bass.triggerAttackRelease(sc[[0, 0, 4, 2, 0, 3][bassI++ % 6]], '4n', time, 0.7);
  }, '4n').start(0);

  // tamburi nei luoghi scuri
  new Tone.Loop(time => {
    const m = mm();
    if (m.bright > 0.4 || Math.random() > 0.5) return;
    timp.triggerAttackRelease('D2', '8n', time, 0.5 + Math.random() * 0.4);
  }, '2n').start(0);

  // campanelle nei luoghi con colori vivi
  new Tone.Loop(time => {
    const m = mm();
    if (m.sat < 0.35 || Math.random() > (m.sat - 0.25) * 0.6) return;
    const sc = scaleNotes(engine.mode, 'D6', 1);
    tinkle.triggerAttackRelease(pick(sc), '16n', time, 0.4 + Math.random() * 0.4);
  }, '8n').start(0);

  transport.start();
  audioReady = true;
}

// Ogni frame avvicina l'atmosfera attuale a quella del punto in cui sei, e di conseguenza la musica
function updateMusic(dt) {
  if (!modelLoaded) return;
  moodTimer += dt;
  if (moodTimer > 0.3) {
    moodTimer = 0;
    mood = moodAt(world.grid, camera.position.x, camera.position.z, 3);
  }
  const k = Math.min(1, dt * 0.8);       // cambio lento: ~3 secondi
  for (const key of Object.keys(smoothMood)) smoothMood[key] += (mood[key] - smoothMood[key]) * k;
  if (!engine) return;
  const m = smoothMood;
  engine.transport.bpm.rampTo(52 + 50 * m.bright, 1);
  engine.send.gain.rampTo(0.3 + 0.7 * m.open, 1);
  engine.mix.bell.gain.rampTo(Math.max(0, Math.min(1, m.bright * 1.5 - 0.4)), 1);
  engine.mix.warm.gain.rampTo(Math.max(0, Math.min(1, 1 - m.bright * 1.5)), 1);
  engine.mix.pluck.gain.rampTo(Math.max(0, 1 - Math.abs(m.bright - 0.5) * 2.2), 1);
  engine.mode = m.bright < 0.3 ? 'aeolian' : m.warm > 0.55 ? (m.bright > 0.6 ? 'major' : 'mixolydian') : 'dorian';
}

// =====================================================================
//  LOOP
// =====================================================================
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  if (controls.isLocked && modelLoaded) {
    const speed = (keys.ShiftLeft || keys.ShiftRight ? 6 : 3) * dt;
    move((keys.KeyW ? speed : 0) - (keys.KeyS ? speed : 0), (keys.KeyD ? speed : 0) - (keys.KeyA ? speed : 0));
    camera.position.y = eyeY;
  }
  updateMusic(dt);
  drawMinimap();
  renderer.render(scene, camera);
}
animate();
loadScene();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
