import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { analyzeCloud, canStand, moodAt } from './analyze.js';
import { initUI, isTypingInInput } from './ui.js';
import { captureViews } from './snapshots.js';
import {
  checkServer,
  serverLabel,
  setAccessCode,
  unlockAudio,
  startSession,
  hasSession,
  updateAudio,
  disposeAudio,
  toggleMute,
  getAnchorWeights,
  getAudioDebug,
} from './audioClient.js';

// =====================================================================
//  IMPOSTAZIONI
//  Puoi scegliere un modello in public/, caricare un .glb locale dalla UI
//  oppure aprire la pagina con  ?model=nomefile.glb .
//  Tutto il resto (pavimento, scala, partenza, mappa, musica) è automatico.
// =====================================================================
const INITIAL_MODEL = new URLSearchParams(location.search).get('model') || 'render.glb';
const MIN_POINTS = 350000;        // soglia minima di punti per modelli piccoli
const POINTS_PER_M2 = 2500;       // densità desiderata: i modelli piccoli usano meno punti
const EYE_HEIGHT = 1.6;           // altezza degli occhi sopra il pavimento (metri)
const MODEL_CREDIT = '';          // es. 'Modello 3D: Nome Autore · CC BY 4.0' (appare in basso a sinistra)
const SKIP_NAMES = /floor.?plan|mirror/i;   // oggetti da non trasformare in punti

// =====================================================================
//  STATO
// =====================================================================
let world = null;                 // risultato dell'analisi (si riempie dopo il caricamento)
let musicState = null;            // stato della sessione sul server audio (Stable Audio 3)
let modelLoaded = false;
let collisions = true;
let eyeY = EYE_HEIGHT;
let currentCloudPoints = null;
let anchorMarkers = [];
let showAnchors = true;
let loadGeneration = 0;
let musicGeneration = 0;
let currentSource = { url: '/' + INITIAL_MODEL, name: INITIAL_MODEL, isBlob: false };
let maxPoints = 1000000;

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

function disposeCloud() {
  if (!currentCloudPoints) return;
  scene.remove(currentCloudPoints);
  currentCloudPoints.geometry.dispose();
  currentCloudPoints = null;
}

function createAnchorGlowTexture() {
  const size = 64;
  const cv = document.createElement('canvas');
  cv.width = size; cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, 'rgba(255, 246, 220, 0.95)');
  g.addColorStop(0.22, 'rgba(255, 214, 140, 0.55)');
  g.addColorStop(0.55, 'rgba(255, 185, 100, 0.14)');
  g.addColorStop(1.0, 'rgba(255, 185, 100, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  return tex;
}
const anchorGlowTex = createAnchorGlowTexture();

function disposeAnchorMarkers() {
  for (const m of anchorMarkers) {
    scene.remove(m.sprite);
    m.sprite.material.dispose();
  }
  anchorMarkers = [];
}

function buildAnchorMarkers(anchors = []) {
  disposeAnchorMarkers();
  anchors.forEach((a, idx) => {
    const mat = new THREE.SpriteMaterial({
      map: anchorGlowTex,
      color: 0xffd996,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(a.pos[0], a.pos[1] - 0.15, a.pos[2]);
    sprite.scale.set(0.45, 0.45, 1);
    sprite.visible = showAnchors;
    scene.add(sprite);
    anchorMarkers.push({ id: a.id, phase: idx * 1.6, sprite, baseY: a.pos[1] - 0.15 });
  });
}

function updateAnchorMarkers(elapsed) {
  if (!anchorMarkers.length) return;
  const weights = getAnchorWeights();
  const wMap = new Map(weights.map(x => [x.id, x.w]));
  for (const m of anchorMarkers) {
    m.sprite.visible = showAnchors;
    if (!showAnchors) continue;
    const w = wMap.get(m.id) || 0;
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 1.4 + m.phase);
    const s = 0.38 + pulse * 0.09 + w * 0.28;
    m.sprite.scale.set(s, s, 1);
    m.sprite.position.y = m.baseY + Math.sin(elapsed * 0.9 + m.phase) * 0.04;
    m.sprite.material.opacity = 0.28 + pulse * 0.12 + w * 0.48;
  }
}

function addCloud(geometry) {
  disposeCloud();
  const points = new THREE.Points(geometry, dotMaterial);
  points.frustumCulled = false;
  scene.add(points);
  currentCloudPoints = points;
  return points;
}

function disposeGltfScene(root) {
  if (!root) return;
  root.traverse(obj => {
    if (!obj.isMesh) return;
    obj.geometry?.dispose?.();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      for (const val of Object.values(m)) {
        if (val && val.isTexture) val.dispose?.();
      }
      m.dispose?.();
    }
  });
}

// =====================================================================
//  CARICAMENTO DEL MODELLO E TRASFORMAZIONE IN PUNTI
// =====================================================================
const debug = document.getElementById('debug');
const nextFrame = () => new Promise(r => setTimeout(r, 0));

function readTexture(tex, cache) {
  if (!tex || !tex.image) return null;
  if (cache && cache.has(tex.uuid)) return cache.get(tex.uuid);
  const img = tex.image;
  const w = img.width || img.naturalWidth || 0;
  const h = img.height || img.naturalHeight || 0;
  if (!w || !h) return null;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const decoded = { data: ctx.getImageData(0, 0, w, h).data, w, h };
  if (cache) cache.set(tex.uuid, decoded);
  return decoded;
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

async function meshToPoints(root, pointBudget, onProgress, isCancelled) {
  const meshes = [];
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!o.isMesh || !o.geometry.attributes.position) return;
    const matName = Array.isArray(o.material) ? '' : (o.material?.name || '');
    if (SKIP_NAMES.test(o.name) || SKIP_NAMES.test(matName)) return;
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();   // molte scansioni non hanno le normali
    meshes.push(o);
  });
  if (!meshes.length) throw new Error('nessuna mesh nel file');
  const areas = meshes.map(meshArea);
  const totalArea = areas.reduce((s, x) => s + x, 0);
  const minPts = Math.min(MIN_POINTS, pointBudget);
  const TOTAL = totalArea > 1e-6
    ? Math.round(Math.min(pointBudget, Math.max(minPts, totalArea * POINTS_PER_M2)))
    : pointBudget;
  const counts = totalArea > 1e-6
    ? areas.map(a => Math.round(TOTAL * a / totalArea))
    : meshes.map(() => Math.max(1, Math.round(TOTAL / meshes.length)));
  const total = counts.reduce((s, x) => s + x, 0);

  const pos = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const texCache = new Map();
  let k = 0, sinceYield = 0;
  const p = new THREE.Vector3(), nrm = new THREE.Vector3();
  const c = new THREE.Color(), uv = new THREE.Vector2();

  for (let i = 0; i < meshes.length; i++) {
    if (isCancelled?.()) return null;
    const mesh = meshes[i];
    const count = counts[i];
    if (count < 1) continue;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const tex = readTexture(mat?.map, texCache);
    const baseColor = mat?.color || new THREE.Color(0.7, 0.7, 0.7);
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
        if (isCancelled?.()) return null;
      }
    }
  }
  texCache.clear();
  return {
    pos: k === total ? pos : pos.subarray(0, k * 3),
    col: k === total ? col : col.subarray(0, k * 3),
    nor: k === total ? nor : nor.subarray(0, k * 3),
    count: k,
  };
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

async function loadScene(source = currentSource) {
  currentSource = source;
  const gen = ++loadGeneration;
  const isCancelled = () => gen !== loadGeneration;
  const setStatus = msg => {
    debug.textContent = msg;
    ui.setLoading(msg);
  };

  if (controls.isLocked) controls.unlock();
  modelLoaded = false;
  world = null;
  musicState = null;
  musicGeneration++;
  disposeAudio();
  setAudioHud('');
  disposeAnchorMarkers();
  disposeCloud();
  ui.setAnchors([]);
  ui.setMusicState(null);
  minimap.style.display = 'none';

  let cloud;
  let usedDemo = false;
  try {
    if (!source.isBlob) {
      setStatus(`Verifico ${source.name}...`);
      const head = await fetch(source.url, { method: 'HEAD' });
      if (isCancelled()) return;
      const type = head.headers.get('content-type') || '';
      if (!head.ok || type.includes('html')) throw new Error('modello non trovato');
    }
    setStatus(`Scarico ${source.name}...`);
    const gltf = await loadGLB(source.url, xhr => {
      if (!isCancelled() && xhr.total) {
        setStatus(`Scarico ${source.name}... ${Math.round(xhr.loaded / xhr.total * 100)}%`);
      }
    });
    if (isCancelled()) { disposeGltfScene(gltf.scene); return; }
    gltf.scene.updateMatrixWorld(true);
    cloud = await meshToPoints(
      gltf.scene,
      maxPoints,
      f => setStatus(`Preparo i punti... ${Math.round(f * 100)}%`),
      isCancelled,
    );
    disposeGltfScene(gltf.scene);
    if (isCancelled() || !cloud) return;
  } catch (err) {
    if (isCancelled()) return;
    console.error(err);
    usedDemo = true;
    setStatus(`Modello non caricato (${err.message || err}): stanza di prova`);
    cloud = makeDemoCloud();
  }

  setStatus('Analizzo lo spazio...');
  await nextFrame();
  if (isCancelled()) return;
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
  buildAnchorMarkers(world.anchors);
  ui.setAnchors(world.anchors);
  moodTimer = 1;
  modelLoaded = true;
  minimap.style.display = 'block';
  debug.textContent = '';
  const ptsK = Math.round(cloud.count / 1000);
  const nAnc = world.anchors.length;
  const vol = Math.round(world.spaceFeatures.volume);
  ui.setReady(usedDemo
    ? `Stanza di prova · ${ptsK}k punti · ${nAnc} ancore`
    : `${source.name} · ${ptsK}k punti · ~${vol} m³ · ${nAnc} ancore`);
  if (MODEL_CREDIT) document.getElementById('credit').textContent = MODEL_CREDIT;

  // La musica si genera sul server quando entri (o con "Genera musica"):
  // così il ricordo scritto nel frattempo entra nel primo prompt.
  ui.markDirty();

  console.log('Analisi:', {
    modello: source.name,
    scala: world.scale,
    pavimento: world.floorY.toFixed(2),
    soffitto: world.ceilY.toFixed(2),
    partenza: world.start,
    punti: cloud.count,
    spaceFeatures: world.spaceFeatures,
    anchors: world.anchors,
  });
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
  // ancore automatiche sulla minimappa con alone proporzionale al peso w
  const weights = getAnchorWeights();
  const wMap = new Map(weights.map(x => [x.id, x.w]));
  mctx.font = '9px monospace';
  mctx.textAlign = 'center';
  mctx.textBaseline = 'middle';
  (world.anchors || []).forEach((a, idx) => {
    const [ax, ay] = toMap(a.pos[0], a.pos[2]);
    const w = wMap.get(a.id) || 0;
    if (w > 0.02) {
      mctx.strokeStyle = `rgba(255, 214, 140, ${(0.22 + w * 0.65).toFixed(2)})`;
      mctx.lineWidth = 1.2;
      mctx.beginPath();
      mctx.arc(ax, ay, 5 + w * 7, 0, Math.PI * 2);
      mctx.stroke();
    }
    mctx.fillStyle = `rgba(255, 214, 140, ${(0.55 + w * 0.45).toFixed(2)})`;
    mctx.beginPath();
    mctx.arc(ax, ay, 3.2, 0, Math.PI * 2);
    mctx.fill();
    mctx.fillStyle = 'rgba(255, 244, 220, 0.85)';
    mctx.fillText(String(idx + 1), ax, ay - 8);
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
const keys = {};
const clearKeys = () => { for (const k of Object.keys(keys)) keys[k] = false; };

const ui = initUI({
  initialModel: INITIAL_MODEL,
  initialQuality: 'medium',
  onSelectModel(source) {
    loadScene(source);
  },
  onChangeQuality(newMaxPoints) {
    maxPoints = newMaxPoints;
    loadScene(currentSource);
  },
  async onRegenerate() {
    if (!modelLoaded || !world) return;
    await generateMusic();
  },
  async onEnter() {
    if (!modelLoaded || !world) return;
    controls.lock();
    try {
      await unlockAudio();
    } catch (err) {
      console.error('Errore audio:', err);
    }
    if (ui.isDirty() || !hasSession()) await generateMusic();
  },
  onAccessCode(code) {
    setAccessCode(code);
    refreshServerStatus();
  },
});
maxPoints = ui.getMaxPoints();

// Stato del server audio nel pannello (riprova finché non risponde)
let serverTimer = null;
async function refreshServerStatus() {
  const health = await checkServer();
  ui.setServerStatus(health, serverLabel);
  clearTimeout(serverTimer);
  // Riprova finché il server non è pronto (non se aspetta solo il codice).
  if (!health.ok && !(health.needsCode && !health.codeOk)) serverTimer = setTimeout(refreshServerStatus, 5000);
}
refreshServerStatus();

controls.addEventListener('lock', () => ui.setVisible(false));
controls.addEventListener('unlock', () => { clearKeys(); ui.setVisible(true); });
addEventListener('blur', clearKeys);

addEventListener('keydown', e => {
  if (isTypingInInput(e)) return;
  keys[e.code] = true;
  if (e.code === 'KeyP') {
    const p = camera.position;
    const m = mood;
    const weights = getAnchorWeights();
    const wTxt = weights.length
      ? ' · w[' + weights.map(x => `${x.id}:${x.w.toFixed(2)}`).join(' ') + ']'
      : '';
    const id = musicState?.identity;
    const moodTxt = id ? ` · ${id.mood.join(', ')} (${id.key}, ${id.bpm} BPM)` : '';
    debug.textContent = `Pos [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}] · luce ${m.bright.toFixed(2)} caldo ${m.warm.toFixed(2)} open ${m.open.toFixed(2)} dett ${m.detail.toFixed(2)}${wTxt}${moodTxt}`;
    console.log(debug.textContent);
  }
  if (e.code === 'KeyC') {
    collisions = !collisions;
    debug.textContent = collisions ? 'Muri attivi' : 'Muri disattivati (puoi attraversare tutto)';
  }
  if (e.code === 'KeyV') {
    const isMuted = toggleMute();
    debug.textContent = isMuted ? 'Audio spento' : 'Audio acceso';
  }
  if (e.code === 'KeyM') minimap.style.display = minimap.style.display === 'none' ? 'block' : 'none';
  if (e.code === 'KeyH') {
    showAnchors = !showAnchors;
    debug.textContent = showAnchors ? 'Aloni ancore 3D visibili' : 'Aloni ancore 3D nascosti';
  }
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
//  MUSICA DAL SERVER (Stable Audio 3 + Qwen2.5-VL, vedi server/)
//  Il client manda: ricordo dell'utente, feature dello spazio, ancore e
//  le viste 3D renderizzate; il server risponde con una radio per ancora.
// =====================================================================
const audioHud = document.getElementById('audio-hud');
function setAudioHud(text) {
  audioHud.textContent = text || '';
  audioHud.style.display = text ? 'block' : 'none';
}

function onMusicState(state, gen) {
  if (gen !== musicGeneration) return;
  if (state.streams) musicState = state;
  ui.setMusicState(state);
  ui.setGenerating(state.status === 'queued' || state.status === 'composing');
  if (state.status === 'lost') { ui.markDirty(); refreshServerStatus(); }
  const streams = state.streams || [];
  const waiting = streams.length && streams.some(s => !s.clips?.length);
  const busy = ['queued', 'composing', 'error', 'lost', 'offline'].includes(state.status)
    || (state.status === 'generating' && waiting);
  setAudioHud(busy ? state.message : '');
}

async function generateMusic() {
  if (!modelLoaded || !world) return;
  const gen = ++musicGeneration;
  const loadGen = loadGeneration;
  ui.setGenerating(true);
  ui.clearDirty();
  setAudioHud('Leggo lo spazio...');
  try {
    try { await unlockAudio(); } catch { /* il contesto audio partirà al prossimo click */ }
    const views = captureViews({
      renderer, scene, material: dotMaterial, world, eyeY,
      hide: anchorMarkers.map(m => m.sprite),
    });
    if (gen !== musicGeneration || loadGen !== loadGeneration) return;
    const state = await startSession({
      memoryText: ui.getMemoryText(),
      spaceFeatures: world.spaceFeatures,
      anchors: world.anchors,
      images: { global: views.global, ...views.anchors },
      onState: s => onMusicState(s, gen),
    });
    if (gen !== musicGeneration) return;
    console.log('Sessione audio', state.id);
  } catch (err) {
    if (gen !== musicGeneration) return;
    console.error('Errore server audio:', err);
    ui.markDirty();
    ui.setGenerating(false);
    const msg = err.status
      ? `Errore dal server audio: ${err.message}`
      : `Server audio non raggiungibile (${err.message || err})`;
    ui.setMusicState({ status: 'offline', message: msg });
    setAudioHud(msg);
    refreshServerStatus();
  }
}

let mood = { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5, detail: 0.35 };   // per il debug (tasto P)
let moodTimer = 0;
const camForward = new THREE.Vector3();
const camUp = new THREE.Vector3();

function updateMusic(dt) {
  if (!modelLoaded || !world) return;
  moodTimer += dt;
  if (moodTimer > 0.3) {
    moodTimer = 0;
    mood = moodAt(world.grid, camera.position.x, camera.position.z, 3);
  }
  camera.getWorldDirection(camForward);
  camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  updateAudio({
    dt,
    cameraPos: camera.position,
    cameraForward: camForward,
    cameraUp: camUp,
  });
}

// =====================================================================
//  LOOP
// =====================================================================
const clock = new THREE.Clock();
let elapsed = 0;
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  elapsed += dt;
  if (controls.isLocked && modelLoaded) {
    const speed = (keys.ShiftLeft || keys.ShiftRight ? 6 : 3) * dt;
    move((keys.KeyW ? speed : 0) - (keys.KeyS ? speed : 0), (keys.KeyD ? speed : 0) - (keys.KeyA ? speed : 0));
    camera.position.y = eyeY;
  }
  updateMusic(dt);
  updateAnchorMarkers(elapsed);
  drawMinimap();
  renderer.render(scene, camera);
}
animate();
loadScene();

window.remembering = { audio: getAudioDebug };   // debug da console

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
