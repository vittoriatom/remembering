// =====================================================================
//  FOCUS
//  If you stop and look at an object (or a point in space) from close enough,
//  its dots get denser and take their real colours, while the rest
//  dims a little. When you look elsewhere or step away, the effect fades.
//
//  What you look at: the centre of the screen is followed through a 3D grid of "occupied
//  cells" (built once from the point cloud). If the point hit lies on
//  an object found by the analysis (furniture, etc.) the whole object comes into focus;
//  otherwise a round zone around the point you look at.
// =====================================================================

export const FOCUS = {
  MAX_DIST: 2.6,       // beyond this distance (m) no focus
  FULL_DIST: 1.8,      // closer than this the effect is full; between FULL and MAX it fades
  DWELL: 0.6,          // seconds you must stay on the same object before it starts
  FADE_IN: 0.9,        // seconds to reach full focus
  FADE_OUT: 0.45,      // seconds to go back to normal when you look elsewhere
  SPOT_RADIUS: 0.6,    // radius (m) of the focus zone when you are not looking at an object
  SPOT_STICK: 0.45,    // as long as the point you look at stays within this distance, it is "the same point"
  SOFT: 0.25,          // width (m) of the soft edge of the focus zone
  OBJ_MAX_AREA: 6,     // objects with a larger footprint (m²) are treated as a zone
  BOOST: 1.7,          // the dots in focus grow by this factor (an almost solid surface)
  DIM: 0.3,            // how much the rest of the scene dims (0 = not at all)
};

const VOXEL_MAX_CELLS = 20e6;

export function createFocus(world, cloud) {
  const { pos, count } = cloud;
  const b = world.bounds;

  // ---- 3D grid: how many particles fall in each cell ----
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
  // threshold for "there is a surface here": half the typical filling of a cell
  let filled = 0, sum = 0;
  for (let k = 0; k < vox.length; k++) if (vox[k]) { filled++; sum += vox[k]; }
  const hitMin = Math.max(2, Math.round((filled ? sum / filled : 4) * 0.25));

  // ---- 3D box of each object, from the map cells ----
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
    if (y > o.top + 0.15) return -1;                       // you are looking above the object
    const bx = boxes[id];
    if ((bx.maxX - bx.minX) * (bx.maxZ - bx.minZ) > FOCUS.OBJ_MAX_AREA) return -1;
    return id;
  }

  // ---- what is at the centre of the screen ----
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
      // distance from the surface of the box: for a large object what counts is how close you are to it, not to its centre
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

  // ---- state: what is in focus and how much ----
  let current = null;      // the zone in focus (or waiting)
  let dwell = 0;
  let amt = 0;             // 0..1, how much the current zone is in focus (before distance)
  let distF = 0;           // 0..1, effect of the distance

  function update(dt, camPos, camDir, enabled = true) {
    const cand = enabled ? pick(camPos, camDir) : null;
    const inRange = cand && cand.dist <= FOCUS.MAX_DIST;
    if (current && inRange && same(current, cand)) {
      dwell += dt;
      if (current.key === 'spot') {               // the zone slowly follows the gaze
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
