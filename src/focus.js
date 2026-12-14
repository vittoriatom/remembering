// =====================================================================
//  MESSA A FUOCO
//  Se ti fermi a guardare un oggetto (o un punto dello spazio) abbastanza da vicino,
//  i suoi pallini diventano più fitti e prendono i colori veri, mentre il resto
//  si attenua un po'. Quando guardi altrove o ti allontani, l'effetto si spegne.
//
//  Cosa si guarda: si segue il centro dello schermo dentro una griglia 3D di "celle
//  occupate" (costruita una volta dalla nuvola di punti). Se il punto colpito sta su
//  un oggetto trovato dall'analisi (mobili, ecc.) si mette a fuoco tutto l'oggetto;
//  altrimenti una zona rotonda attorno al punto guardato.
// =====================================================================

export const FOCUS = {
  MAX_DIST: 2.6,       // oltre questa distanza (m) niente messa a fuoco
  FULL_DIST: 1.8,      // più vicino di così l'effetto è pieno; tra FULL e MAX sfuma
  DWELL: 0.6,          // secondi che devi restare sullo stesso oggetto prima che parta
  FADE_IN: 0.9,        // secondi per arrivare a fuoco pieno
  FADE_OUT: 0.45,      // secondi per tornare normale quando guardi altrove
  SPOT_RADIUS: 0.6,    // raggio (m) della zona a fuoco quando non stai guardando un oggetto
  SPOT_STICK: 0.45,    // finché il punto guardato resta entro questa distanza, è "lo stesso punto"
  SOFT: 0.25,          // larghezza (m) del bordo sfumato della zona a fuoco
  OBJ_MAX_AREA: 6,     // oggetti con un'impronta più grande (m²) vengono trattati come zona
  BOOST: 1.7,          // i pallini a fuoco diventano più grandi di questo fattore (superficie quasi piena)
  DIM: 0.3,            // quanto si attenua il resto della scena (0 = per niente)
};

const VOXEL_MAX_CELLS = 20e6;

export function createFocus(world, cloud) {
  const { pos, count } = cloud;
  const b = world.bounds;

  // ---- griglia 3D: quante particelle cadono in ogni cella ----
  let vs = 0.1;
  const dims = () => [
    Math.ceil((b.maxX - b.minX) / vs) + 1,
    Math.ceil((b.maxY - b.minY) / vs) + 1,
    Math.ceil((b.maxZ - b.minZ) / vs) + 1,
  ];
  let [vx, vy, vz] = dims();
  while (vx * vy * vz > VOXEL_MAX_CELLS) { vs *= 1.25; [vx, vy, vz] = dims(); }
  const vox = new Uint8Array(vx * vy * vz);
  for (let i = 0; i < count; i++) {
    const ix = Math.floor((pos[i * 3] - b.minX) / vs);
    const iy = Math.floor((pos[i * 3 + 1] - b.minY) / vs);
    const iz = Math.floor((pos[i * 3 + 2] - b.minZ) / vs);
    const k = (iz * vy + iy) * vx + ix;
    if (vox[k] < 255) vox[k]++;
  }
  // soglia per dire "qui c'è una superficie": metà del riempimento tipico di una cella
  let filled = 0, sum = 0;
  for (let k = 0; k < vox.length; k++) if (vox[k]) { filled++; sum += vox[k]; }
  const hitMin = Math.max(2, Math.round((filled ? sum / filled : 4) * 0.25));

  // ---- riquadro 3D di ogni oggetto, dalle celle della mappa ----
  const g = world.grid;
  const objects = world.objects || [];
  const boxes = objects.map(() => ({ minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }));
  if (g.objLabel) {
    for (let k = 0; k < g.nx * g.nz; k++) {
      const id = g.objLabel[k];
      if (id < 0 || !boxes[id]) continue;
      const ix = k % g.nx, iz = (k - ix) / g.nx;
      const bx = boxes[id];
      bx.minX = Math.min(bx.minX, g.x0 + ix * g.cell); bx.maxX = Math.max(bx.maxX, g.x0 + (ix + 1) * g.cell);
      bx.minZ = Math.min(bx.minZ, g.z0 + iz * g.cell); bx.maxZ = Math.max(bx.maxZ, g.z0 + (iz + 1) * g.cell);
    }
  }

  function objectAt(x, y, z) {
    if (!g.objLabel) return -1;
    const ix = Math.floor((x - g.x0) / g.cell), iz = Math.floor((z - g.z0) / g.cell);
    if (ix < 0 || iz < 0 || ix >= g.nx || iz >= g.nz) return -1;
    const id = g.objLabel[iz * g.nx + ix];
    if (id < 0 || !objects[id] || !isFinite(boxes[id].minX)) return -1;
    const o = objects[id];
    if (y > o.top + 0.15) return -1;                       // stai guardando sopra l'oggetto
    const bx = boxes[id];
    if ((bx.maxX - bx.minX) * (bx.maxZ - bx.minZ) > FOCUS.OBJ_MAX_AREA) return -1;
    return id;
  }

  // ---- cosa c'è al centro dello schermo ----
  function raycast(o, d, maxT) {
    const step = vs * 0.5;
    for (let t = 0.25; t <= maxT; t += step) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const ix = Math.floor((x - b.minX) / vs), iy = Math.floor((y - b.minY) / vs), iz = Math.floor((z - b.minZ) / vs);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= vx || iy >= vy || iz >= vz) continue;
      if (vox[(iz * vy + iy) * vx + ix] >= hitMin) return { t, x, y, z };
    }
    return null;
  }

  function pick(camPos, camDir) {
    const hit = raycast(camPos, camDir, FOCUS.MAX_DIST + 0.6);
    if (!hit) return null;
    const id = objectAt(hit.x, hit.y, hit.z);
    if (id >= 0) {
      const bx = boxes[id], o = objects[id];
      const y0 = world.floorY, y1 = Math.max(o.top, y0 + 0.2);
      // distanza dalla superficie del riquadro: per un oggetto grande conta quanto sei vicino a lui, non al centro
      return {
        key: 'obj' + id, objectId: id, label: o.labelIt || null, dist: hit.t, hit,
        c: [(bx.minX + bx.maxX) / 2, (y0 + y1) / 2, (bx.minZ + bx.maxZ) / 2],
        h: [(bx.maxX - bx.minX) / 2 + 0.04, (y1 - y0) / 2 + 0.04, (bx.maxZ - bx.minZ) / 2 + 0.04],
        r: 0.02,
      };
    }
    return { key: 'spot', objectId: -1, label: null, dist: hit.t, hit, c: [hit.x, hit.y, hit.z], h: [0, 0, 0], r: FOCUS.SPOT_RADIUS };
  }

  const same = (a, c) => !!a && !!c && a.key === c.key
    && (a.key !== 'spot' || Math.hypot(a.c[0] - c.hit.x, a.c[1] - c.hit.y, a.c[2] - c.hit.z) < FOCUS.SPOT_STICK);

  // ---- stato: cosa è a fuoco e quanto ----
  let current = null;      // la zona a fuoco (o in attesa)
  let dwell = 0;
  let amt = 0;             // 0..1, quanto è a fuoco la zona attuale (prima della distanza)
  let distF = 0;           // 0..1, effetto della distanza

  function update(dt, camPos, camDir, enabled = true) {
    const cand = enabled ? pick(camPos, camDir) : null;
    const inRange = cand && cand.dist <= FOCUS.MAX_DIST;
    if (current && inRange && same(current, cand)) {
      dwell += dt;
      if (current.key === 'spot') {               // la zona segue piano lo sguardo
        const k = Math.min(1, dt * 3);
        for (let i = 0; i < 3; i++) current.c[i] += (cand.c[i] - current.c[i]) * k;
      }
      current.dist = cand.dist;
      const target = dwell >= FOCUS.DWELL ? 1 : 0;
      amt = target > amt ? Math.min(1, amt + dt / FOCUS.FADE_IN) : Math.max(0, amt - dt / FOCUS.FADE_OUT);
    } else {
      amt = Math.max(0, amt - dt / FOCUS.FADE_OUT);
      if (amt === 0) { current = inRange ? cand : null; dwell = 0; }
    }
    const dist = current ? current.dist : FOCUS.MAX_DIST;
    const dTarget = 1 - smoothstep(FOCUS.FULL_DIST, FOCUS.MAX_DIST, dist);
    distF += (dTarget - distF) * Math.min(1, dt * 4);
    const level = smoothstep(0, 1, amt) * distF;
    return { level, region: current, engaged: !!current && dwell >= FOCUS.DWELL };
  }

  return { update, voxelSize: vs };
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
