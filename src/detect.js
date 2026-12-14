// =====================================================================
//  RICONOSCIMENTO DEGLI OGGETTI CON UNA RETE NEURALE (YOLO11n, ONNX)
//  analyze.js trova DOVE sono gli oggetti (geometria). Qui si scopre COSA sono:
//   1. si fotografa la mesh texturizzata da alcune telecamere virtuali,
//      ognuna davanti a uno degli oggetti più rilevanti
//   2. una rete addestrata su COCO (80 classi) trova i riquadri nelle immagini
//   3. per ogni riquadro si legge la posizione 3D dei pixel (una seconda
//      immagine che al posto del colore contiene le coordinate) e si vede
//      su quale oggetto della griglia cade
//   4. ogni oggetto prende l'etichetta più votata, se è abbastanza sicura
//  Gira tutto nel browser (onnxruntime-web, WebAssembly): niente server.
//  Se qualcosa va storto si torna alla sola geometria, senza errori a schermo.
//  Modello: YOLO11n di Ultralytics (pesi COCO, licenza AGPL-3.0), esportato in ONNX
//  e salvato in public/models/yolo11n.onnx (~11 MB, si scarica solo al caricamento di uno spazio).
// =====================================================================
import * as THREE from 'three';

const MODEL_URL = '/models/yolo11n.onnx';
const INPUT = 640;             // la rete lavora su immagini 640×640
const SCORE_MIN = 0.25;        // confidenza minima di un riquadro
const LABEL_MIN = 0.35;        // voti minimi perché un oggetto prenda un'etichetta
const IOU_MAX = 0.45;          // sovrapposizione oltre cui due riquadri sono lo stesso
const FOV = 75;

const COCO = ['person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat',
  'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse',
  'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie',
  'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove',
  'skateboard', 'surfboard', 'tennis racket', 'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon',
  'bowl', 'banana', 'apple', 'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut',
  'cake', 'chair', 'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse',
  'remote', 'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink', 'refrigerator', 'book',
  'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush'];

// solo le classi che hanno senso in un interno, con il nome italiano
export const INDOOR_LABELS = {
  'chair': 'sedia', 'couch': 'divano', 'bed': 'letto', 'dining table': 'tavolo', 'bench': 'panca',
  'toilet': 'wc', 'sink': 'lavandino', 'tv': 'televisore', 'laptop': 'computer', 'keyboard': 'tastiera',
  'mouse': 'mouse', 'remote': 'telecomando', 'cell phone': 'telefono', 'microwave': 'microonde',
  'oven': 'forno', 'toaster': 'tostapane', 'refrigerator': 'frigorifero', 'book': 'libri',
  'clock': 'orologio', 'vase': 'vaso', 'potted plant': 'pianta', 'bottle': 'bottiglie',
  'wine glass': 'bicchieri', 'cup': 'tazze', 'bowl': 'ciotola', 'teddy bear': 'peluche',
  'suitcase': 'valigia', 'backpack': 'zaino', 'handbag': 'borsa', 'umbrella': 'ombrello',
  'sports ball': 'pallone', 'bicycle': 'bicicletta', 'skateboard': 'skateboard',
};

let sessionPromise = null;
async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      const session = await ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'] });
      return { ort, session };
    })();
    sessionPromise.catch(() => { sessionPromise = null; });   // al prossimo modello riprova
  }
  return sessionPromise;
}

// La mesh si disegna "senza luci": nelle scansioni la luce è già nella texture
function makeUnlit(root, skipNames) {
  const made = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    const old = Array.isArray(o.material) ? o.material[0] : o.material;
    if (skipNames && (skipNames.test(o.name) || skipNames.test(old?.name || ''))) { o.visible = false; return; }
    const m = new THREE.MeshBasicMaterial({
      map: old?.map || null,
      color: old?.map ? 0xffffff : (old?.color || new THREE.Color(0.7, 0.7, 0.7)),
      vertexColors: !old?.map && !!o.geometry.attributes.color,
      side: THREE.DoubleSide,
    });
    o.material = m;
    made.push(m);
  });
  return made;
}

// Materiale che scrive nei pixel la posizione 3D (x, y, z) del punto visto
const positionMaterial = () => new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  vertexShader: `
    varying vec3 vWorld;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: `
    varying vec3 vWorld;
    void main() { gl_FragColor = vec4(vWorld, 1.0); }`,
});

// Da dove guardare un oggetto: da qualche metro di distanza, come lo vedrebbe chi entra.
// Prova 16 direzioni attorno all'oggetto e sceglie quella da cui si può arretrare di più
// restando sul pavimento (a parità, quella verso la cella libera già trovata da analyze.js).
function viewpointFor(o, world, canStand) {
  const { grid } = world;
  const ax = grid.x0 + ((o.access % grid.nx) + 0.5) * grid.cell;
  const az = grid.z0 + (Math.floor(o.access / grid.nx) + 0.5) * grid.cell;
  const accessAng = Math.atan2(az - o.z, ax - o.x);
  const half = Math.max(o.size[0], o.size[1]) / 2;
  const want = Math.min(5, Math.max(2.2, half * 1.8 + 1.6));
  let best = null;
  for (let k = 0; k < 16; k++) {
    const ang = accessAng + k / 16 * Math.PI * 2;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    // si parte dal bordo dell'oggetto e si arretra finché si sta in piedi
    let first = -1, last = -1;
    for (let d = half * 0.5; d <= want; d += 0.1) {
      const ok = canStand(grid, o.x + dx * d, o.z + dz * d, 0.15);
      if (ok && first < 0) first = d;
      if (ok) last = d; else if (first >= 0) break;
    }
    if (last < 0) continue;
    const score = last - Math.min(k, 16 - k) * 0.02;    // leggera preferenza per il lato "di accesso"
    if (!best || score > best.score) best = { score, d: last, dx, dz };
  }
  if (!best) best = { d: Math.hypot(ax - o.x, az - o.z), dx: Math.cos(accessAng), dz: Math.sin(accessAng) };
  const pos = new THREE.Vector3(o.x + best.dx * best.d, world.eye, o.z + best.dz * best.d);
  // si guarda la parte alta dell'oggetto, senza piegare troppo lo sguardo verso il basso (max ~30°)
  let ty = world.floorY + Math.min(1.2, Math.max(0.3, o.height * 0.6));
  ty = Math.max(ty, world.eye - best.d * Math.tan(30 * Math.PI / 180));
  return { pos, target: new THREE.Vector3(o.x, ty, o.z) };
}

// Uscita di YOLO: [1, 84, 8400] = 4 coordinate del riquadro + 80 punteggi per 8400 proposte
function decode(out) {
  const n = out.length / 84;
  const boxes = [];
  for (let i = 0; i < n; i++) {
    let best = -1, bestS = SCORE_MIN;
    for (let c = 0; c < 80; c++) {
      const s = out[(4 + c) * n + i];
      if (s > bestS && INDOOR_LABELS[COCO[c]]) { bestS = s; best = c; }
    }
    if (best < 0) continue;
    const cx = out[i], cy = out[n + i], w = out[2 * n + i], h = out[3 * n + i];
    boxes.push({ cls: COCO[best], score: bestS, x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 });
  }
  boxes.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const b of boxes) {
    if (kept.every(k => k.cls !== b.cls || iou(k, b) < IOU_MAX)) kept.push(b);
  }
  return kept;
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter + 1e-6);
}

// Su quale oggetto della griglia cade un riquadro? Vota una griglia 5×5 di pixel al suo interno
function objectUnderBox(box, posPx, world) {
  const { grid, objects } = world;
  const votes = new Map();
  let hits = 0;
  const S = 5;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    // parte centrale del riquadro (dal 20% all'80%), dove c'è l'oggetto e non lo sfondo
    const px = Math.round(box.x1 + (box.x2 - box.x1) * (0.2 + 0.6 * i / (S - 1)));
    const py = Math.round(box.y1 + (box.y2 - box.y1) * (0.2 + 0.6 * j / (S - 1)));
    if (px < 0 || py < 0 || px >= INPUT || py >= INPUT) continue;
    const o4 = ((INPUT - 1 - py) * INPUT + px) * 4;       // le righe lette dalla GPU sono capovolte
    if (posPx[o4 + 3] < 0.5) continue;                     // nessuna superficie in quel pixel
    hits++;
    const x = posPx[o4], y = posPx[o4 + 1], z = posPx[o4 + 2];
    const ix = Math.floor((x - grid.x0) / grid.cell), iz = Math.floor((z - grid.z0) / grid.cell);
    // la cella colpita o, se è un bordo, la più vicina tra le 8 attorno
    let id = -1;
    for (let r = 0; r <= 1 && id < 0; r++) {
      for (let dz = -r; dz <= r && id < 0; dz++) for (let dx = -r; dx <= r && id < 0; dx++) {
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= grid.nx || jz >= grid.nz) continue;
        const l = grid.objLabel[jz * grid.nx + jx];
        if (l >= 0) id = l;
      }
    }
    if (id < 0) continue;
    const o = objects[id];
    if (y > o.top + 0.4) continue;                         // un punto molto più in alto non è suo
    votes.set(id, (votes.get(id) || 0) + 1);
  }
  let best = -1, bestV = 0;
  for (const [id, v] of votes) if (v > bestV) { bestV = v; best = id; }
  // almeno un terzo dei pixel validi deve stare sull'oggetto
  return best >= 0 && bestV >= Math.max(2, hits / 3) ? { id: best, frac: bestV / Math.max(1, hits) } : null;
}

export async function detectObjects({
  renderer, gltfRoot, world, canStand, skipNames,
  maxViews = 14, onProgress = () => {}, isCancelled = () => false, keepViews = false,
}) {
  const t0 = performance.now();
  const objects = world.objects || [];
  if (!objects.length || !world.grid?.objLabel || !world.anchorCtx) return { labeled: 0, views: 0, ms: 0 };
  if (!renderer.capabilities.isWebGL2) throw new Error('serve WebGL2');

  onProgress(0, 'Carico la rete per riconoscere gli oggetti...');
  const { ort, session } = await getSession();
  if (isCancelled()) return null;

  // scena di servizio con la mesh originale (stessa scala dei punti)
  const holder = new THREE.Group();
  holder.scale.setScalar(world.scale || 1);
  const parent = gltfRoot.parent;
  holder.add(gltfRoot);
  const shotScene = new THREE.Scene();
  shotScene.background = new THREE.Color(0x777777);
  shotScene.add(holder);
  const unlit = makeUnlit(gltfRoot, skipNames);
  const posMat = positionMaterial();

  const colorRT = new THREE.WebGLRenderTarget(INPUT, INPUT);
  colorRT.texture.colorSpace = THREE.SRGBColorSpace;
  const posRT = new THREE.WebGLRenderTarget(INPUT, INPUT, { type: THREE.FloatType });
  const cam = new THREE.PerspectiveCamera(FOV, 1, 0.05, Math.max(50, world.diag * 2));
  const rgba = new Uint8Array(INPUT * INPUT * 4);
  const posPx = new Float32Array(INPUT * INPUT * 4);
  const input = new Float32Array(3 * INPUT * INPUT);
  const prevRT = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();

  // una vista per ciascuno degli oggetti più rilevanti tra quelli dentro la stanza
  const targets = world.anchorCtx.objCandidates
    .map(c => c.object)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, maxViews);
  const scores = new Map();   // id oggetto -> { classe: punteggio }
  const views = [];
  let nDet = 0;

  try {
    for (let v = 0; v < targets.length; v++) {
      if (isCancelled()) return null;
      onProgress(v / targets.length, `Riconosco gli oggetti... ${v + 1}/${targets.length}`);
      const { pos, target } = viewpointFor(targets[v], world, canStand);
      cam.position.copy(pos);
      cam.lookAt(target);
      cam.updateMatrixWorld();

      // 1. foto a colori
      shotScene.overrideMaterial = null;
      shotScene.background.set(0x777777);
      renderer.setRenderTarget(colorRT);
      renderer.render(shotScene, cam);
      renderer.readRenderTargetPixels(colorRT, 0, 0, INPUT, INPUT, rgba);
      // 2. foto delle posizioni 3D (alfa 0 = vuoto)
      shotScene.overrideMaterial = posMat;
      shotScene.background = null;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(posRT);
      renderer.clear();
      renderer.render(shotScene, cam);
      renderer.readRenderTargetPixels(posRT, 0, 0, INPUT, INPUT, posPx);
      shotScene.background = new THREE.Color(0x777777);
      renderer.setClearColor(prevClear, prevAlpha);

      // RGBA capovolto -> tensore [1, 3, 640, 640] con valori 0..1
      const plane = INPUT * INPUT;
      for (let y = 0; y < INPUT; y++) {
        const src = (INPUT - 1 - y) * INPUT * 4, dst = y * INPUT;
        for (let x = 0; x < INPUT; x++) {
          const s = src + x * 4;
          input[dst + x] = rgba[s] / 255;
          input[plane + dst + x] = rgba[s + 1] / 255;
          input[2 * plane + dst + x] = rgba[s + 2] / 255;
        }
      }
      const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) };
      const result = await session.run(feeds);
      const boxes = decode(result[session.outputNames[0]].data);

      for (const b of boxes) {
        const hit = objectUnderBox(b, posPx, world);
        b.object = hit ? hit.id : null;
        if (!hit) continue;
        nDet++;
        const s = scores.get(hit.id) || {};
        s[b.cls] = (s[b.cls] || 0) + b.score * hit.frac;
        scores.set(hit.id, s);
      }
      if (keepViews) views.push({ target: targets[v].id, image: rgbaToCanvas(rgba), boxes });
      await new Promise(r => setTimeout(r, 0));   // lascia respirare l'interfaccia
    }
  } finally {
    renderer.setRenderTarget(prevRT);
    renderer.setClearColor(prevClear, prevAlpha);
    colorRT.dispose(); posRT.dispose(); posMat.dispose();
    for (const m of unlit) m.dispose();
    holder.remove(gltfRoot);
    if (parent) parent.add(gltfRoot);
  }

  // 4. etichetta più votata per ogni oggetto; gli oggetti riconosciuti diventano più rilevanti
  let labeled = 0;
  for (const o of objects) {
    o.baseRelevance ??= o.relevance;
    const s = scores.get(o.id);
    if (!s) continue;
    let cls = null, best = 0;
    for (const [c, v] of Object.entries(s)) if (v > best) { best = v; cls = c; }
    if (!cls || best < LABEL_MIN) continue;
    o.label = cls;
    o.labelIt = INDOOR_LABELS[cls];
    o.labelScore = Math.min(1, best);
    o.relevance = Math.min(1, o.baseRelevance + 0.15 + 0.2 * o.labelScore);
    labeled++;
  }

  onProgress(1, '');
  return { labeled, views: targets.length, detections: nDet, ms: Math.round(performance.now() - t0), shots: views };
}

// solo per il debug: immagine di una vista con i riquadri trovati
function rgbaToCanvas(rgba) {
  const cv = document.createElement('canvas');
  cv.width = INPUT; cv.height = INPUT;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(INPUT, INPUT);
  for (let y = 0; y < INPUT; y++) {
    img.data.set(rgba.subarray((INPUT - 1 - y) * INPUT * 4, (INPUT - y) * INPUT * 4), y * INPUT * 4);
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}
