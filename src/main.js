import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { createFocus, FOCUS } from './focus.js';
import { createDetailSampler } from './focusDetail.js';
import { analyzeCloud, canStand, moodAt, reselectAnchors } from './analyze.js';
import { initUI, isTypingInInput } from './ui.js';
import { captureViews } from './snapshots.js';
import {
  checkServer,
  serverLabel,
  setAccessCode,
  pauseAudio,
  resumeAudio,
  startSession,
  hasSession,
  updateAudio,
  disposeAudio,
  getAnchorWeights,
  getAudioDebug,
  getMusicPulse,
} from './audioClient.js';

// =====================================================================
//  SETTINGS
//  You can pick a model in public/, load a local .glb from the UI
//  or open the page with  ?model=filename.glb .
//  Everything else (floor, scale, start, map, music) is automatic.
// =====================================================================
const INITIAL_MODEL = new URLSearchParams(location.search).get('model') || 'render_gtahouse.glb';
const MIN_POINTS = 600000;        // minimum number of points, also for small models
const MAX_POINTS = 3000000;       // maximum number of points (lower it, e.g. 1500000, on a slow computer)
const POINTS_PER_M2 = 2500;       // density: the number of points follows the surface of the model
const EYE_HEIGHT = 1.6;           // eye height above the floor (metres)
const MODEL_CREDIT = '';          // e.g. '3D model: Author Name · CC BY 4.0' (shown at the bottom left)
const SKIP_NAMES = /floor.?plan|mirror/i;   // objects not to turn into points
// object recognition with the neural network: turned off with ?detect=0
const DETECT_OBJECTS = new URLSearchParams(location.search).get('detect') !== '0';
const DEBUG_DETECT = new URLSearchParams(location.search).has('debugdetect');   // keeps the pictures in window.rememberingDetect
// Keys: visitors get the essential ones (WASD, Shift, F fly/ghost, Z/X dots, M map, Esc).
// The others (B, G, C, P) are for developers: they are turned on by opening the page with ?dev=1
const DEV_KEYS = new URLSearchParams(location.search).has('dev');
const USER_KEYS = new Set(['KeyM', 'KeyZ', 'KeyX', 'KeyF']);

// =====================================================================
//  STATE
// =====================================================================
let world = null;                 // result of the analysis (filled in after loading)
let musicState = null;            // state of the session on the audio server (Stable Audio 3)
let modelLoaded = false;
let focus = null;                 // focus (created after loading)
let detailSampler = null;         // takes the dense points again from the mesh for the focus zone
let detailPoints = null;          // the dense points currently in the scene
let detailJob = null;             // { key, c } of the zone being prepared
let detailAmt = 0;                // 0..1, blend from the normal dots to the dense ones
let focusOn = true;
let collisions = true;
let flyMode = false;
let eyeY = EYE_HEIGHT;
let currentCloudPoints = null;
let loadGeneration = 0;
let musicGeneration = 0;
let currentSource = { url: '/' + INITIAL_MODEL, name: INITIAL_MODEL, isBlob: false };
let needsLoad = true;             // the .glb is downloaded only when "Load the place" is pressed, not when the page opens
let readySummary = '';

// =====================================================================
//  SCENE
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
//  DOT EFFECT
// =====================================================================
const MAX_PULSE_ANCHORS = 6;          // same as the server's limit (the analysis picks at most 6)
const BODY_TRAIL = 16;                // body positions remembered: one every 75 ms, a trail of ~1.1 s
const BODY_R_WALKING = 0.18;          // m: with the walls on they are barely brushed
const BODY_R_GHOST = 0.38;            // m: going through walls the body is as wide as a person
let dotMotion = true;

// The dot size is worked out by itself: it follows the average distance between the points
// of the model (more points per m² = smaller dots) and the window height.
// dotScale = dot diameter divided by the distance between points.
// The points are scattered at random, so some background always shows through:
//   0.9 (minimum) ~ half the surface empty, a "dust" look
//   1.3 (default) ~ a quarter empty, clearly readable dots
//   2.1 (maximum) almost solid, a "painted" look without turning into blotches
// Z / X change it, but always within [DOT_SCALE_MIN, DOT_SCALE_MAX].
const DOT_SCALE_DEFAULT = 1.3;
const DOT_SCALE_MIN = 0.9;
const DOT_SCALE_MAX = 2.1;
const DOT_SCALE_STEP = 1.1;       // each press of Z / X changes the size by 10%
const DOT_NEAR = 0.6;             // up to this distance (m) surfaces stay solid
const DOT_MIN_PX = 1.6;           // distant dots never get smaller than this (px)
const DOT_MAX_VIEW = 0.05;        // and near ones never exceed this fraction of the screen height
let dotScale = DOT_SCALE_DEFAULT;
let pointSpacing = 0.02;          // average distance between points (m), updated for each model
const gpuMaxPoint = renderer.getContext().getParameter(renderer.getContext().ALIASED_POINT_SIZE_RANGE)[1] || 64;

const dotMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uSize:     { value: 14 * PR },
    uMinSize:  { value: DOT_MIN_PX * PR },
    uMaxSize:  { value: 14 * PR },
    uBg:       { value: new THREE.Color(BG) },
    uFogNear:  { value: 4 },
    uFogFar:   { value: 20 },
    uFogAmt:   { value: 0.85 },
    uContrast: { value: 1.25 },
    uTime:        { value: 0 },
    uMotion:      { value: 1 },        // 0 = still dots (B key)
    uAnchorCount: { value: 0 },
    uAnchor:      { value: Array.from({ length: MAX_PULSE_ANCHORS }, () => new THREE.Vector4()) },
    uPulse:       { value: Array.from({ length: MAX_PULSE_ANCHORS }, () => new THREE.Vector4(0, 0, 99, 0)) },
    uFrontAge:    { value: Array.from({ length: MAX_PULSE_ANCHORS * 2 }, () => new THREE.Vector4(99, 99, 99, 99)) },
    uFrontHit:    { value: Array.from({ length: MAX_PULSE_ANCHORS * 2 }, () => new THREE.Vector4()) },
    uBody:        { value: Array.from({ length: BODY_TRAIL }, () => new THREE.Vector3(0, 0, 0)) },
    uBodyY:       { value: new THREE.Vector2(0.3, 1.75) },
    uBodyR:       { value: 0.18 },
    uCam:         { value: new THREE.Vector3(0, -1000, 0) },
    uCamVel:      { value: new THREE.Vector3() },
    // focus (see focus.js): zone = box (centre, half sizes) rounded by uFocusR
    uFocusC:     { value: new THREE.Vector3() },
    uFocusH:     { value: new THREE.Vector3() },
    uFocusR:     { value: 0.5 },
    uFocusSoft:  { value: FOCUS.SOFT },
    uFocusAmt:   { value: 0 },
    uFocusBoost: { value: FOCUS.BOOST },
    uFocusDim:   { value: FOCUS.DIM },
    uSizeCap:    { value: 64 },
    uDetailLayer: { value: 0 },  // 1 = this is the dense-point layer (visible only in the focus zone)
  },
  vertexColors: true,
  vertexShader: `
    #define MAX_ANCHORS ${MAX_PULSE_ANCHORS}
    uniform float uSize;
    uniform float uMinSize;
    uniform float uMaxSize;
    uniform float uTime;
    uniform float uMotion;
    uniform int uAnchorCount;
    uniform vec4 uAnchor[MAX_ANCHORS];   // x, y, z, radius of the zone
    uniform vec4 uPulse[MAX_ANCHORS];    // volume 0..1, hit weighted by rhythm, s since the last hit, rhythm
    uniform vec4 uFrontAge[MAX_ANCHORS * 2]; // age (s) of the last 8 wave fronts (2 vec4 per anchor)
    uniform vec4 uFrontHit[MAX_ANCHORS * 2]; // and their strength
    uniform vec3 uCam;                   // visitor's position
    uniform vec3 uCamVel;                // their velocity (m/s, smoothed)
    #define BODY_TRAIL ${BODY_TRAIL}
    uniform vec3 uBody[BODY_TRAIL];      // visitor's body now and a moment ago: x, z, strength (the trail closes up)
    uniform vec2 uBodyY;                 // the body goes from the knee to the head
    uniform float uBodyR;                // body radius (wider when going through walls)
    varying vec3 vColor;
    varying float vDepth;
    varying float vShade;

    uniform vec3 uFocusC;
    uniform vec3 uFocusH;
    uniform float uFocusR;
    uniform float uFocusSoft;
    uniform float uFocusAmt;
    uniform float uFocusBoost;
    uniform float uSizeCap;
    uniform float uDetailLayer;
    varying float vFocus;
    varying float vOut;

    float hash(vec3 p) {
      return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    }

    // The dots as air molecules: a tiny constant motion, the sound of the
    // anchors pushing them back and forth, the visitor moving the air.
    void main() {
      vec3 p = position;
      if (uMotion > 0.0) {
        float h = hash(position);
        vec3 ph = vec3(h, fract(h * 7.13), fract(h * 3.71)) * 6.2832;
        vec3 fr = 0.25 + vec3(fract(h * 1.7), fract(h * 5.3), fract(h * 9.1)) * 0.6;
        // 1. Thermal agitation: a few millimetres, slow, different for each dot.
        vec3 jitter = sin(uTime * fr + ph) + 0.5 * sin(uTime * fr.yzx * 2.3 + ph.zxy);
        float agitation = 1.0;
        vec3 disp = vec3(0.0);

        // 2. The sound: a longitudinal wave starting from each anchor.
        for (int i = 0; i < MAX_ANCHORS; i++) {
          if (i >= uAnchorCount) break;
          vec4 a = uAnchor[i];
          vec4 pu = uPulse[i];
          vec2 d2 = position.xz - a.xz;
          float dist = length(d2);
          float zone = 1.0 - smoothstep(a.w * 0.2, a.w, dist);
          if (zone <= 0.0) continue;
          vec3 dir = vec3(d2 / max(dist, 0.05), 0.0);
          float lv = pu.x * pu.x * zone;              // volume (squared: loud passages count more)
          // Compressions and rarefactions travelling outwards (wavelength 1.4 m, 0.9 m/s).
          float phase = 6.2832 * (dist / 1.4 - uTime * 0.65) + h * 0.8;
          disp += dir * sin(phase) * lv * 0.03;
          agitation += lv * 2.4;                       // the music warms the air: more agitation
          // Hits: compression fronts (only if the music is rhythmic: the strength is already weighted).
          // Each front travels at 2.8 m/s and fades on its own: a new one does not erase the earlier ones.
          float frontSum = 0.0;
          for (int j = 0; j < 2; j++) {
            vec4 fa = uFrontAge[i * 2 + j];
            vec4 fd = (dist - fa * 2.8) / 0.5;    // no pow() on negative values: in GLSL it gives NaN
            vec4 fronts = exp(-fd * fd) * exp(-fa * 1.4) * uFrontHit[i * 2 + j];
            frontSum += fronts.x + fronts.y + fronts.z + fronts.w;
          }
          disp += dir * frontSum * zone * 0.035;
        }
        disp += jitter * 0.0025 * agitation;

        // 3. The visitor is a body: it moves the air and the dots it meets.
        //    Inside the body the dots are pushed out to its edge (going through a wall
        //    opens a hole); nearby they barely move aside. The positions from a moment ago make a trail
        //    that closes up. The strongest push is taken, not the sum.
        float below = uBodyY.x - position.y;
        float above = position.y - uBodyY.y;
        float vy = 1.0 - smoothstep(0.0, 0.3, max(below, above));
        if (vy > 0.0) {
          vec2 push = vec2(0.0);
          float speed = length(uCamVel);
          for (int k = 0; k < BODY_TRAIL; k++) {
            vec3 b = uBody[k];
            if (b.z <= 0.002) continue;
            vec2 d = position.xz - b.xy;
            float r = length(d);
            vec2 dir2 = r > 0.001 ? d / r : normalize(vec2(h - 0.5, fract(h * 3.3) - 0.5) + 0.001);
            float hard = max(0.0, uBodyR + 0.04 - r);                        // out of the body
            float soft = (1.0 - smoothstep(uBodyR, uBodyR + 0.6, r)) * (0.02 + 0.015 * min(speed, 4.0));
            vec2 pk = dir2 * (hard + soft) * b.z;
            if (dot(pk, pk) > dot(push, push)) push = pk;
          }
          disp.xz += push * vy;
        }
        // The air dragged in the direction you walk.
        vec3 toP = position - uCam;
        float near = 1.0 - smoothstep(0.25, 1.8, length(toP));
        disp += uCamVel * near * 0.008;
        p += disp * uMotion;
      }
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      // focus (focus.js): on the position already moved by the air
      vec3 wp = (modelMatrix * vec4(p, 1.0)).xyz;
      float sd = length(max(abs(wp - uFocusC) - uFocusH, 0.0)) - uFocusR;
      float inside = 1.0 - smoothstep(0.0, uFocusSoft, sd);
      vFocus = uFocusAmt * inside;
      vOut = uFocusAmt * (1.0 - inside);
      vec3 n = normalize(normalMatrix * normal);
      float facing = abs(dot(n, normalize(-mv.xyz)));
      vShade = 0.55 + 0.45 * facing;
      vColor = color;
      vDepth = -mv.z;
      float size = clamp(uSize / -mv.z, uMinSize, uMaxSize);
      gl_PointSize = uDetailLayer > 0.5
        ? min(size * vFocus, uSizeCap)                                // dense points: they grow only inside the zone
        : min(size * mix(1.0, uFocusBoost, vFocus), uSizeCap);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform vec3 uBg;
    uniform float uFogNear;
    uniform float uFogFar;
    uniform float uFogAmt;
    uniform float uContrast;
    uniform float uFocusDim;
    varying vec3 vColor;
    varying float vDepth;
    varying float vShade;
    varying float vFocus;
    varying float vOut;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      if (dot(c, c) > 0.25) discard;
      vec3 col = pow(vColor, vec3(0.8));
      col = (col - 0.5) * uContrast + 0.5;
      col *= vShade;
      // in focus: the real colours of the texture, with just a little shading for the shape
      vec3 real = vColor * mix(1.0, vShade, 0.3);
      col = mix(col, real, vFocus);
      float fog = smoothstep(uFogNear, uFogFar, vDepth) * uFogAmt * (1.0 - vFocus);
      col = mix(col, uBg, fog);
      col = mix(col, uBg, vOut * uFocusDim);   // the rest of the scene dims a little
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
});

// Recomputes the dot size (after each model, each Z / X and each resize)
function updateDotSize() {
  const hPx = renderer.domElement.height;                                  // real pixels
  const focalPx = hPx / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const worldDiameter = dotScale * pointSpacing;                            // metres
  const u = dotMaterial.uniforms;
  u.uSize.value = worldDiameter * focalPx;                                  // px at 1 metre away
  const minPx = DOT_MIN_PX * PR;
  u.uMinSize.value = minPx;
  u.uMaxSize.value = Math.max(minPx, Math.min(u.uSize.value / DOT_NEAR, hPx * DOT_MAX_VIEW, gpuMaxPoint));
  u.uSizeCap.value = Math.min(gpuMaxPoint, Math.max(u.uMaxSize.value, hPx * DOT_MAX_VIEW * FOCUS.BOOST));
}

// The glowing halos on the anchors were removed: the function stays empty
// because loadScene still calls it (so it merges with the audio branch without conflicts).
function disposeAnchorMarkers() {}

function disposeCloud() {
  if (!currentCloudPoints) return;
  scene.remove(currentCloudPoints);
  currentCloudPoints.geometry.dispose();
  currentCloudPoints = null;
}

// The anchors are not drawn in the 3D space: they only show on the minimap.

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
//  LOADING THE MODEL AND TURNING IT INTO POINTS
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

// repeatable pseudo-random numbers (mulberry32): the same seed always gives the same sequence
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

async function meshToPoints(root, onProgress, isCancelled) {
  const meshes = [];
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!o.isMesh || !o.geometry.attributes.position) return;
    const matName = Array.isArray(o.material) ? '' : (o.material?.name || '');
    if (SKIP_NAMES.test(o.name) || SKIP_NAMES.test(matName)) return;
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();   // many scans have no normals
    meshes.push(o);
  });
  if (!meshes.length) throw new Error('no mesh in the file');
  const areas = meshes.map(meshArea);
  const totalArea = areas.reduce((s, x) => s + x, 0);
  // number of points worked out from the surface of the model, between MIN_POINTS and MAX_POINTS
  const TOTAL = totalArea > 1e-6
    ? Math.round(Math.min(MAX_POINTS, Math.max(MIN_POINTS, totalArea * POINTS_PER_M2)))
    : MIN_POINTS;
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
    // generator with a fixed seed: same model → same points → same analysis and same anchors
    const sampler = new MeshSurfaceSampler(mesh).setRandomGenerator(seededRandom(i + 1)).build();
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
      } else if (hasVertexColor) {            // scans with vertex colours instead of textures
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
    area: totalArea,
  };
}

// Test room, if there is no model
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
  return { pos, col, nor, count: N, area: 2 * (W * H + D * H + W * D) };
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
  focus = null;
  dotMaterial.uniforms.uFocusAmt.value = 0;
  disposeDetail();
  detailSampler?.dispose();
  detailSampler = null;
  world = null;
  musicState = null;
  musicGeneration++;
  disposeAudio();
  setAudioHud('');
  disposeAnchorMarkers();
  disposeCloud();
  ui.setMusicState(null);
  minimap.style.display = 'none';

  let cloud;
  let usedDemo = false;
  let gltfRoot = null;              // the mesh stays in memory until object recognition
  try {
    if (!source.isBlob) {
      setStatus(`Checking ${source.name}...`);
      const head = await fetch(source.url, { method: 'HEAD' });
      if (isCancelled()) return;
      const type = head.headers.get('content-type') || '';
      if (!head.ok || type.includes('html')) throw new Error('model not found');
    }
    setStatus(`Downloading ${source.name}...`);
    const gltf = await loadGLB(source.url, xhr => {
      if (!isCancelled() && xhr.total) {
        setStatus(`Downloading ${source.name}... ${Math.round(xhr.loaded / xhr.total * 100)}%`);
      }
    });
    if (isCancelled()) { disposeGltfScene(gltf.scene); return; }
    gltf.scene.updateMatrixWorld(true);
    cloud = await meshToPoints(
      gltf.scene,
      f => setStatus(`Preparing the points... ${Math.round(f * 100)}%`),
      isCancelled,
    );
    if (isCancelled() || !cloud) { disposeGltfScene(gltf.scene); return; }
    gltfRoot = gltf.scene;
  } catch (err) {
    if (isCancelled()) return;
    console.error(err);
    usedDemo = true;
    setStatus(`Model not loaded (${err.message || err}): test room`);
    cloud = makeDemoCloud();
  }

  setStatus('Analysing the place...');
  await nextFrame();
  if (isCancelled()) { disposeGltfScene(gltfRoot); return; }
  world = analyzeCloud(cloud, { eyeHeight: EYE_HEIGHT });

  // average distance between points (in metres, after any rescaling by the analysis)
  pointSpacing = cloud.area > 0 && cloud.count > 0
    ? Math.sqrt(cloud.area / cloud.count) * world.scale
    : 0.02;
  updateDotSize();

  // WHAT the objects are: the network names those it recognises and the anchors are chosen again
  if (gltfRoot && DETECT_OBJECTS) {
    try {
      const { detectObjects } = await import('./detect.js');
      const res = await detectObjects({
        renderer, gltfRoot, world, canStand, skipNames: SKIP_NAMES,
        onProgress: (_, msg) => { if (msg) setStatus(msg); },
        isCancelled,
        keepViews: DEBUG_DETECT,
      });
      if (res) {
        if (res.labeled) reselectAnchors(world);
        world.detection = res;
        if (DEBUG_DETECT) window.rememberingDetect = res;
        console.log('Object recognition:', {
          views: res.views, boxes: res.detections, labelled: res.labeled, ms: res.ms,
          objects: world.objects.filter(o => o.label).map(o => `${o.labelIt} (${o.labelScore.toFixed(2)})`),
        });
      }
    } catch (err) {
      console.warn('Object recognition not available, using the geometry only:', err);
    }
  }
  // the mesh stays in memory (CPU side only) for the dense points of the focus
  if (gltfRoot && !isCancelled()) detailSampler = createDetailSampler(gltfRoot, { scale: world.scale, skip: SKIP_NAMES });
  disposeGltfScene(gltfRoot);
  gltfRoot = null;
  if (isCancelled()) return;

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(cloud.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(cloud.col, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(cloud.nor, 3));
  addCloud(g);
  focus = createFocus(world, cloud);

  // fit fog, start and map to this model
  const dg = world.diag;
  dotMaterial.uniforms.uFogNear.value = Math.max(3, dg * 0.15);
  dotMaterial.uniforms.uFogFar.value = Math.max(14, dg * 0.8);
  flyMode = false;
  eyeY = world.eye;
  camera.position.set(world.start.x, eyeY, world.start.z);
  camera.rotation.set(0, world.start.yaw, 0);
  buildMinimap();
  moodTimer = 1;
  modelLoaded = true;
  minimap.style.display = 'block';
  debug.textContent = '';
  const ptsK = Math.round(cloud.count / 1000);
  const nAnc = world.anchors.length;
  const vol = Math.round(world.spaceFeatures.volume);
  readySummary = usedDemo
    ? `Test room · ${ptsK}k points · ${nAnc} sound sources`
    : `${source.name} · ${ptsK}k points · ~${vol} m³ · ${nAnc} sound sources`;
  ui.setReady(readySummary);
  if (MODEL_CREDIT) document.getElementById('credit').textContent = MODEL_CREDIT;

  // The music is generated when entering the place (enterWorld), with the memory written up to then.
  ui.markDirty();

  console.log('Analysis:', {
    model: source.name,
    scale: world.scale,
    floor: world.floorY.toFixed(2),
    ceiling: world.ceilY.toFixed(2),
    start: world.start,
    points: cloud.count,
    spaceFeatures: world.spaceFeatures,
    objects: world.objects,
    anchors: world.anchors,
  });
}

// =====================================================================
//  MAP (drawn from the model's colours, seen from above)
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
  // objects that hold a sound source are coloured warm on the map
  const soundObjects = new Set((world.anchors || []).filter(a => a.object).map(a => a.object.id));
  for (let k = 0; k < grid.nx * grid.nz; k++) {
    let r = 0, g = 0, b = 0, a = 0;
    const obj = grid.objLabel ? grid.objLabel[k] : -1;
    if (obj >= 0 && soundObjects.has(obj)) {
      r = 255; g = 196; b = 110; a = 210;
    } else if (grid.obst[k]) {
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
  // automatic anchors on the minimap with a halo in proportion to the weight w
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
//  CONTROLS
// =====================================================================
const controls = new PointerLockControls(camera, document.body);
const keys = {};
const clearKeys = () => { for (const k of Object.keys(keys)) keys[k] = false; };

const ui = initUI({
  initialModel: INITIAL_MODEL,
  onSelectModel(source) {
    // no download now: the new model is loaded when the button is pressed
    currentSource = source;
    needsLoad = true;
    ui.setIdle();
  },
  async onEnter() {
    if (needsLoad) { await startPlace(); return; }       // first press: download and prepare
    if (!modelLoaded || !world) return;
    await enterWorld();                                  // second: enter (the PointerLock needs a user gesture)
  },
  onAccessCode(code) {
    setAccessCode(code);
    refreshServerStatus();
  },
});

// Downloads and analyses the model. The music then starts on the "Enter the place" click (in enterWorld),
// so the user can write the memory while the model loads without causing a double generation.
async function startPlace() {
  const mine = loadGeneration + 1;                       // loadScene() is the next generation
  await loadScene(currentSource);
  if (!modelLoaded || loadGeneration !== mine) return;   // cancelled by another load
  needsLoad = false;
}

// Enters the space. If the music is already there and the memory has not changed (for example coming back from the menu
// with Esc) it resumes at once from where it stopped; otherwise it is regenerated.
async function enterWorld() {
  controls.lock();
  const regenerate = ui.isDirty() || !hasSession();
  try {
    await resumeAudio({ fresh: regenerate });
  } catch (err) {
    console.error('Audio error:', err);
  }
  if (regenerate) await generateMusic();
}

// Audio server status in the panel (retries until it answers)
let serverTimer = null;
async function refreshServerStatus() {
  const health = await checkServer();
  ui.setServerStatus(health, serverLabel);
  clearTimeout(serverTimer);
  // Retry until the server is ready (not if it is only waiting for the code).
  if (!health.ok && !(health.needsCode && !health.codeOk)) serverTimer = setTimeout(refreshServerStatus, 5000);
}
refreshServerStatus();

controls.addEventListener('lock', () => ui.setVisible(false));
controls.addEventListener('unlock', () => {
  clearKeys();
  pauseAudio();                                          // fade-out and stop: the music does not go on behind the menu
  ui.setVisible(true);
  if (modelLoaded && !needsLoad) ui.setReady(readySummary, 'Back to the place');
});
addEventListener('blur', clearKeys);

addEventListener('keydown', e => {
  if (isTypingInInput(e)) return;
  if (controls.isLocked && e.code === 'Space') e.preventDefault();
  keys[e.code] = true;
  if (!DEV_KEYS && !USER_KEYS.has(e.code)) return;   // only the essential keys (see DEV_KEYS)
  if (e.code === 'KeyP') {
    const p = camera.position;
    const m = mood;
    const weights = getAnchorWeights();
    const wTxt = weights.length
      ? ' · w[' + weights.map(x => `${x.id}:${x.w.toFixed(2)}`).join(' ') + ']'
      : '';
    const id = musicState?.identity;
    const moodTxt = id ? ` · ${id.mood.join(', ')} (${id.key}, ${id.bpm} BPM)` : '';
    debug.textContent = `Pos [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}] · light ${m.bright.toFixed(2)} warm ${m.warm.toFixed(2)} open ${m.open.toFixed(2)} detail ${m.detail.toFixed(2)}${wTxt}${moodTxt}`;
    console.log(debug.textContent);
  }
  if (e.code === 'KeyC') {
    collisions = !collisions;
    debug.textContent = collisions ? 'Walls on' : 'Walls off (you can walk through everything)';
  }
  if (e.code === 'KeyB') {
    dotMotion = !dotMotion;
    debug.textContent = dotMotion ? 'Dots like air: on' : 'Dots still';
  }
  if (e.code === 'KeyM') minimap.style.display = minimap.style.display === 'none' ? 'block' : 'none';
  if (e.code === 'KeyG') {
    focusOn = !focusOn;
    debug.textContent = focusOn ? 'Focus on' : 'Focus off';
  }
  if (e.code === 'KeyF' && !e.repeat) {
    flyMode = !flyMode;
    debug.textContent = flyMode ? 'Fly mode on (Space/E up · Q/Ctrl down)' : 'Fly mode off';
  }
  if (e.code === 'KeyZ' || e.code === 'KeyX') {
    const f = e.code === 'KeyZ' ? 1 / DOT_SCALE_STEP : DOT_SCALE_STEP;
    dotScale = THREE.MathUtils.clamp(dotScale * f, DOT_SCALE_MIN, DOT_SCALE_MAX);
    updateDotSize();
    const pct = Math.round((Math.log(dotScale / DOT_SCALE_MIN) / Math.log(DOT_SCALE_MAX / DOT_SCALE_MIN)) * 100);
    debug.textContent = `Dots: ${pct}%`;
  }
});
addEventListener('keyup', e => (keys[e.code] = false));

// Moves the camera but not through walls and furniture; if you are stuck you can always get out
function move(forward, right) {
  const old = camera.position.clone();
  if (forward) controls.moveForward(forward);
  if (right) controls.moveRight(right);
  const nx = camera.position.x, nz = camera.position.z;
  if (!collisions || !world) return;
  const wasFree = canStand(world.grid, old.x, old.z);
  if (!wasFree) return;
  if (canStand(world.grid, nx, nz)) return;
  if (canStand(world.grid, nx, old.z)) { camera.position.z = old.z; return; }   // slide along the wall
  if (canStand(world.grid, old.x, nz)) { camera.position.x = old.x; return; }
  camera.position.x = old.x; camera.position.z = old.z;
}

// =====================================================================
//  MUSIC FROM THE SERVER (Stable Audio 3 + Qwen2.5-VL, see server/)
//  The client sends: the user's memory, the features of the space, the anchors and
//  one rendered overview; the server answers with one radio per anchor.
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
  setAudioHud('Reading the place...');
  try {
    const views = captureViews({
      renderer, scene, material: dotMaterial, world, eyeY,
      hide: detailPoints ? [detailPoints] : [],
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
    console.log('Audio session', state.id);
  } catch (err) {
    if (gen !== musicGeneration) return;
    console.error('Audio server error:', err);
    ui.markDirty();
    ui.setGenerating(false);
    const msg = err.status
      ? `Audio server error: ${err.message}`
      : `Audio server not reachable (${err.message || err})`;
    ui.setMusicState({ status: 'offline', message: msg });
    setAudioHud(msg);
    refreshServerStatus();
  }
}

let mood = { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5, detail: 0.35 };   // for debugging (P key)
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

// The visitor's body: the current position plus a trail of those from a moment ago,
// which loses strength over time (the hole in the wall closes in about a second).
const bodyTrail = [];                 // { x, z, age }, the most recent first
let bodyClock = 0;
function updateBody(dt, u) {
  const p = camera.position;
  for (const t of bodyTrail) t.age += dt;
  bodyClock += dt;
  const last = bodyTrail[0];
  if (last && Math.hypot(last.x - p.x, last.z - p.z) > 5) bodyTrail.length = 0;   // jump: new scene
  if (bodyClock >= 0.075 || !bodyTrail.length) {
    bodyClock = 0;
    bodyTrail.unshift({ x: p.x, z: p.z, age: 0 });
    if (bodyTrail.length > BODY_TRAIL - 1) bodyTrail.length = BODY_TRAIL - 1;
  }
  u.uBody.value[0].set(p.x, p.z, 1);                    // where you are now
  for (let k = 1; k < BODY_TRAIL; k++) {
    const t = bodyTrail[k - 1];
    if (t) u.uBody.value[k].set(t.x, t.z, Math.exp(-t.age / 0.3));
    else u.uBody.value[k].set(0, 0, 0);
  }
  const ghost = !collisions || flyMode;
  const floor = world?.floorY ?? (eyeY - EYE_HEIGHT);
  const dy = p.y - eyeY;
  u.uBodyY.value.set(floor + 0.3 + dy, eyeY + 0.15 + dy);  // follows the height when flying; on the ground the floor stays intact
  const targetR = ghost ? BODY_R_GHOST : BODY_R_WALKING;
  u.uBodyR.value += (targetR - u.uBodyR.value) * (1 - Math.exp(-dt / 0.25));
}

// The dots as air: the anchors move them with sound, the visitor by walking.
const prevCam = new THREE.Vector3();
const camVel = new THREE.Vector3();
const camVelRaw = new THREE.Vector3();
const smoothPulse = [];                 // smoothed volume per anchor: no jumps
function updateDotPulse(dt) {
  const u = dotMaterial.uniforms;
  u.uTime.value = elapsed;
  const target = dotMotion ? 1 : 0;
  u.uMotion.value += (target - u.uMotion.value) * 0.08;

  if (dt > 0) {
    camVelRaw.subVectors(camera.position, prevCam).divideScalar(dt);
    if (camVelRaw.lengthSq() > 100) camVelRaw.set(0, 0, 0);   // jumps (new scene) are not wind
    camVel.lerp(camVelRaw, 1 - Math.exp(-dt / 0.35));
  }
  prevCam.copy(camera.position);
  u.uCam.value.copy(camera.position);
  u.uCamVel.value.copy(camVel);
  updateBody(dt, u);

  const pulse = getMusicPulse();
  const n = Math.min(pulse.length, MAX_PULSE_ANCHORS);
  u.uAnchorCount.value = n;
  const k = 1 - Math.exp(-dt / 0.3);
  for (let i = 0; i < n; i++) {
    const a = pulse[i];
    const prev = Number.isFinite(smoothPulse[i]) ? smoothPulse[i] : 0;
    smoothPulse[i] = prev + ((Number.isFinite(a.level) ? a.level : 0) - prev) * k;
    // Energy of the music (from the prompt): ambient = gentle wave and almost no hits.
    const e = a.energy ?? 0.7;
    u.uAnchor.value[i].set(a.pos[0], a.pos[1], a.pos[2], a.radius);
    const hit = Number.isFinite(a.hit) ? a.hit : 0;
    const rhythm = Number.isFinite(a.rhythm) ? a.rhythm : 0;
    // A single NaN here would send every dot of the zone to infinity: values always finite.
    u.uPulse.value[i].set(smoothPulse[i] * (0.4 + 0.6 * e), hit * e * e, Math.min(a.age, 99) || 0, rhythm);
    const fr = a.fronts || [];
    const fin = (v, d) => (Number.isFinite(v) ? v : d);
    for (let j = 0; j < 2; j++) {
      const f = k4 => fr[j * 4 + k4];
      u.uFrontAge.value[i * 2 + j].set(fin(f(0)?.age, 99), fin(f(1)?.age, 99), fin(f(2)?.age, 99), fin(f(3)?.age, 99));
      u.uFrontHit.value[i * 2 + j].set(fin(f(0)?.hit, 0), fin(f(1)?.hit, 0), fin(f(2)?.hit, 0), fin(f(3)?.hit, 0))
        .multiplyScalar(e * e);
    }
  }
}

// =====================================================================
//  FOCUS: follows the gaze and updates the shader
// =====================================================================
const DETAIL_DOT_SCALE = 1.7;      // the dense points almost touch: the surface looks continuous
const DETAIL_BASE_SIZE = 0.15;     // when the dense points are there, the normal dots in the zone shrink to this
const DETAIL_FADE = 0.4;           // seconds for the switch to the dense points
const detailMaterial = dotMaterial.clone();
// clone() copies the values: the air-motion parameters must instead be the
// same objects, so the dense focus points move with the others too.
for (const name of ['uTime', 'uMotion', 'uAnchorCount', 'uAnchor', 'uPulse', 'uFrontAge', 'uFrontHit',
  'uBody', 'uBodyY', 'uBodyR', 'uCam', 'uCamVel']) {
  detailMaterial.uniforms[name] = dotMaterial.uniforms[name];
}
detailMaterial.uniforms.uDetailLayer.value = 1;

function disposeDetail() {
  if (detailPoints) {
    scene.remove(detailPoints);
    detailPoints.geometry.dispose();
    detailPoints = null;
  }
  detailJob = null;
  detailAmt = 0;
}

async function buildDetail(region) {
  const job = { key: region.key, c: region.c.slice() };
  detailJob = job;
  const loadGen = loadGeneration;
  const cancelled = () => detailJob !== job || loadGen !== loadGeneration;
  const res = await detailSampler.sample({ c: region.c, h: region.h, r: region.r, soft: FOCUS.SOFT }, cancelled);
  if (cancelled() || !res) { if (!cancelled()) job.failed = true; return; }
  if (detailPoints) { scene.remove(detailPoints); detailPoints.geometry.dispose(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(res.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(res.col, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(res.nor, 3));
  detailPoints = new THREE.Points(g, detailMaterial);
  detailPoints.frustumCulled = false;
  detailPoints.userData = { key: job.key, spacing: res.spacing };
  scene.add(detailPoints);
  job.ready = true;
}

const SHARED_UNIFORMS = ['uFogNear', 'uFogFar', 'uFogAmt', 'uContrast', 'uFocusR', 'uFocusSoft', 'uFocusDim', 'uSizeCap'];
const focusDir = new THREE.Vector3();
function updateFocus(dt) {
  if (!focus || !modelLoaded) return;
  camera.getWorldDirection(focusDir);
  const { level, region, engaged } = focus.update(dt, camera.position, focusDir, focusOn);
  const u = dotMaterial.uniforms;
  if (region) {
    u.uFocusC.value.fromArray(region.c);
    u.uFocusH.value.fromArray(region.h);
    u.uFocusR.value = region.r;
  }

  // dense points: prepared when the gaze stops, thrown away when the zone changes
  if (detailSampler && region && engaged) {
    const moved = detailJob && Math.hypot(region.c[0] - detailJob.c[0], region.c[1] - detailJob.c[1], region.c[2] - detailJob.c[2]);
    if (!detailJob || detailJob.key !== region.key || (region.key === 'spot' && moved > 0.25 && detailJob.ready)) {
      if (detailJob?.key !== region.key) { disposeDetail(); }
      buildDetail(region);
    }
  } else if (detailJob && (!region || detailJob.key !== region.key) && level < 0.01) {
    disposeDetail();
  }
  const ready = !!detailJob?.ready && !!detailPoints;
  detailAmt = ready && level > 0.01 ? Math.min(1, detailAmt + dt / DETAIL_FADE) : (ready ? detailAmt : 0);

  u.uFocusAmt.value = level;
  u.uFocusBoost.value = THREE.MathUtils.lerp(FOCUS.BOOST, DETAIL_BASE_SIZE, detailAmt);

  if (detailPoints) {
    const du = detailMaterial.uniforms;
    for (const k of SHARED_UNIFORMS) du[k].value = u[k].value;
    du.uFocusC.value.copy(u.uFocusC.value);
    du.uFocusH.value.copy(u.uFocusH.value);
    du.uFocusAmt.value = level * detailAmt;
    const focalPx = renderer.domElement.height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    du.uSize.value = DETAIL_DOT_SCALE * detailPoints.userData.spacing * focalPx;
    du.uMinSize.value = 1;
    du.uMaxSize.value = u.uSizeCap.value;
  }
}

// =====================================================================
//  LOOP
// =====================================================================
const clock = new THREE.Clock();
let elapsed = 0;                      // seconds since start: makes the dots sway (uTime)
const flyFwd = new THREE.Vector3();
const flyRight = new THREE.Vector3();
const flyMove = new THREE.Vector3();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  elapsed += dt;
  if (controls.isLocked && modelLoaded) {
    const speed = (keys.ShiftLeft || keys.ShiftRight ? 6 : 3) * dt;
    const fwd = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    const strafe = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (flyMode) {
      const up = (keys.Space || keys.KeyE ? 1 : 0) - (keys.KeyQ || keys.ControlLeft || keys.ControlRight ? 1 : 0);
      flyFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
      flyRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      flyMove.set(0, 0, 0)
        .addScaledVector(flyFwd, fwd)
        .addScaledVector(flyRight, strafe);
      flyMove.y += up;
      if (flyMove.lengthSq() > 1) flyMove.normalize();
      camera.position.addScaledVector(flyMove, speed);
    } else {
      move(fwd * speed, strafe * speed);
      if (Math.abs(camera.position.y - eyeY) > 0.002) {
        camera.position.y += (eyeY - camera.position.y) * (1 - Math.exp(-dt / 0.25));
      } else {
        camera.position.y = eyeY;
      }
    }
  }
  updateMusic(dt);
  updateDotPulse(dt);
  updateFocus(dt);
  drawMinimap();
  renderer.render(scene, camera);
}
animate();
// The model is NOT loaded here: it starts when the user presses "Load the place" (see startPlace).

window.remembering = { audio: getAudioDebug, pulse: getMusicPulse };   // console debugging

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  updateDotSize();
});