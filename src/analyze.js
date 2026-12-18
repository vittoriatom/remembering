// =====================================================================
//  AUTOMATIC ANALYSIS OF THE MODEL
//  Reads the point cloud (positions, normals, colours) and works out by itself:
//   - the scale (if the model is in unusual units)
//  - the height of the floor and of the ceiling
//  - where you can walk (top-down map) and where the walls and furniture are
//  - the starting point and the direction to look towards
//  - the colours of each zone (used by the map and the music)
//  - the objects (furniture, fittings) and how relevant they are: the sound sources go on them
//  It does not use three.js: it works on arrays only, so it can be tested on its own.
// =====================================================================

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function analyzeCloud(cloud, opts = {}) {
  const { pos, nor, col, count } = cloud;
  const eyeHeight = opts.eyeHeight ?? 1.6;

  // ---- 1. extent and scale ----
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  let scale = 1;
  const H0 = maxY - minY;
  // real rooms are 2 to 6 metres high: outside this range the model is in another unit
  if (opts.autoScale !== false && (H0 < 1.5 || H0 > 15)) {
    scale = 3.2 / H0;
    for (let i = 0; i < count * 3; i++) pos[i] *= scale;
    minX *= scale; maxX *= scale; minY *= scale; maxY *= scale; minZ *= scale; maxZ *= scale;
  }
  const H = maxY - minY;

  // ---- 2. floor and ceiling: the "horizontal" points pile up at two heights ----
  const BIN = 0.05;
  const nb = Math.max(2, Math.ceil(H / BIN) + 1);
  const hist = new Float32Array(nb);
  for (let i = 0; i < count; i++) {
    if (Math.abs(nor[i * 3 + 1]) < 0.75) continue;
    hist[clamp(Math.floor((pos[i * 3 + 1] - minY) / BIN), 0, nb - 1)]++;
  }
  const sm = new Float32Array(nb);
  for (let i = 0; i < nb; i++) sm[i] = ((hist[i - 1] || 0) + hist[i] + (hist[i + 1] || 0)) / 3;
  const mid = Math.floor(nb * 0.55);
  let maxLow = 0, maxHigh = 0;
  for (let i = 0; i < mid; i++) maxLow = Math.max(maxLow, sm[i]);
  for (let i = mid; i < nb; i++) maxHigh = Math.max(maxHigh, sm[i]);
  let floorBin = 0;
  for (let i = 0; i < mid; i++) if (sm[i] >= 0.35 * maxLow) { floorBin = i; break; }
  let ceilBin = nb - 1;
  for (let i = nb - 1; i >= mid; i--) if (sm[i] >= 0.35 * maxHigh && maxHigh > 0.2 * maxLow) { ceilBin = i; break; }
  const floorY = minY + (floorBin + 0.5) * BIN;
  let ceilY = minY + (ceilBin + 0.5) * BIN;
  if (ceilY - floorY < 1.8) ceilY = Math.max(maxY, floorY + 2.5);
  const roomH = ceilY - floorY;
  const eye = floorY + Math.min(eyeHeight, roomH * 0.6);
  const bandLo = floorY + 0.35;
  const bandHi = floorY + Math.min(1.8, roomH * 0.75);

  // ---- 3. top-down grid ----
  const ext = Math.max(maxX - minX, maxZ - minZ);
  const cell = Math.max(0.25, ext / 320);
  const x0 = minX - cell, z0 = minZ - cell;
  const nx = Math.ceil((maxX - x0) / cell) + 2, nz = Math.ceil((maxZ - z0) / cell) + 2;
  const N = nx * nz;
  const occ = new Uint32Array(N), fl = new Uint32Array(N), slices = new Uint8Array(N);
  const sliceH = (bandHi - bandLo) / 4;
  const sr = new Float32Array(N), sg = new Float32Array(N), sb = new Float32Array(N);
  const fr = new Float32Array(N), fg = new Float32Array(N), fb = new Float32Array(N);
  const snx = new Float32Array(N), sny = new Float32Array(N), snz = new Float32Array(N);
  // high band (above the furniture, below the ceiling): a wall has points there too, a piece of furniture does not
  const highLo = bandHi + 0.1, highHi = ceilY - 0.2;
  const high = new Uint32Array(N);
  // height of the highest point of each cell (within 2.2 m of the floor, so hanging lamps count little)
  const top = new Float32Array(N).fill(-Infinity);
  const topLimit = floorY + Math.min(2.2, roomH - 0.25);
  for (let i = 0; i < count; i++) {
    const y = pos[i * 3 + 1];
    if (y < floorY - 0.5 || y > ceilY) continue;
    const ix = Math.floor((pos[i * 3] - x0) / cell), iz = Math.floor((pos[i * 3 + 2] - z0) / cell);
    const k = iz * nx + ix;
    if (y >= highLo && y <= highHi) high[k]++;
    if (y > floorY + 0.1 && y < topLimit && y > top[k]) top[k] = y;
    if (y >= bandLo && y <= bandHi) {
      occ[k]++; slices[k] |= 1 << Math.min(3, Math.floor((y - bandLo) / sliceH));
      sr[k] += col[i * 3]; sg[k] += col[i * 3 + 1]; sb[k] += col[i * 3 + 2];
      snx[k] += nor[i * 3]; sny[k] += nor[i * 3 + 1]; snz[k] += nor[i * 3 + 2];
    } else if (y < floorY + 0.3) {
      fl[k]++; fr[k] += col[i * 3]; fg[k] += col[i * 3 + 1]; fb[k] += col[i * 3 + 2];
    }
  }
  const nz_ = [];
  for (let k = 0; k < N; k++) if (occ[k] > 0) nz_.push(occ[k]);
  nz_.sort((a, b) => a - b);
  const p50 = nz_.length ? nz_[Math.floor(nz_.length * 0.5)] : 5;
  const p90 = nz_.length ? nz_[Math.floor(nz_.length * 0.9)] : 10;
  const thr = Math.max(3, 0.025 * p90);
  const obst = new Uint8Array(N);
  // a real obstacle (wall, furniture) fills at least two height bands: scattered points or hanging wires do not
  const bits = v => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1);
  for (let k = 0; k < N; k++) obst[k] = occ[k] >= thr && (bits(slices[k]) >= 2 || occ[k] >= 4 * thr) ? 1 : 0;

  // mean colour and mean normal vector of each cell (its length encodes the spread inside the cell)
  const rgb = new Float32Array(N * 3);
  const hasColor = new Uint8Array(N);
  const meanNor = new Float32Array(N * 3);
  for (let k = 0; k < N; k++) {
    if (occ[k] > 0) {
      rgb[k * 3] = sr[k] / occ[k]; rgb[k * 3 + 1] = sg[k] / occ[k]; rgb[k * 3 + 2] = sb[k] / occ[k];
      hasColor[k] = 1;
      meanNor[k * 3] = snx[k] / occ[k];
      meanNor[k * 3 + 1] = sny[k] / occ[k];
      meanNor[k * 3 + 2] = snz[k] / occ[k];
    } else if (fl[k] > 0) {
      rgb[k * 3] = fr[k] / fl[k]; rgb[k * 3 + 1] = fg[k] / fl[k]; rgb[k * 3 + 2] = fb[k] / fl[k];
      hasColor[k] = 1;
    }
  }

  // where there is floor: real floor points, with the small holes (under the furniture) filled
  // but WITHOUT widening the edges, otherwise you "walk" outside the walls
  const floorRaw = new Uint8Array(N);
  for (let k = 0; k < N; k++) floorRaw[k] = fl[k] >= 2 ? 1 : 0;
  const floorMask = closeMask(floorRaw, nx, nz, Math.max(2, Math.round(0.75 / cell)));
  const walk = new Uint8Array(N);
  for (let k = 0; k < N; k++) walk[k] = floorMask[k] && !obst[k] ? 1 : 0;
  keepMainAreas(walk, nx, nz);

  // ---- 4. starting point: the furthest from walls and furniture, near the centre ----
  const dist = distanceToBlocked(walk, nx, nz);
  let cxs = 0, czs = 0, nw = 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) if (walk[iz * nx + ix]) { cxs += ix; czs += iz; nw++; }
  cxs /= Math.max(1, nw); czs /= Math.max(1, nw);
  const cap = 2.5 / cell;
  const ranked = [];
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const k = iz * nx + ix;
    if (!walk[k]) continue;
    ranked.push({ k, s: Math.min(dist[k], cap) - 0.06 * Math.hypot(ix - cxs, iz - czs) });
  }
  ranked.sort((a, b) => b.s - a.s);
  // the start must be INSIDE the room: among the best candidates it picks the first one surrounded by walls
  const encGrid = { nx, nz, obst, cell };
  let best = ranked.length ? ranked[0].k : Math.floor(nz / 2) * nx + Math.floor(nx / 2);
  // checks the first 400 one by one, then the rest in steps (at most ~2000 tests in all)
  const tail = Math.max(1, Math.ceil((ranked.length - 400) / 1600));
  for (let i = 0; i < ranked.length; i += i < 400 ? 1 : tail) {
    const k = ranked[i].k;
    if (enclosure(encGrid, k % nx, Math.floor(k / nx)) >= ENCLOSED_MIN) { best = k; break; }
  }
  const six = best % nx, siz = Math.floor(best / nx);
  const startX = x0 + (six + 0.5) * cell, startZ = z0 + (siz + 0.5) * cell;

  // starting direction: towards where you can see furthest
  let bestLen = -1, bestAng = 0;
  for (let a = 0; a < 24; a++) {
    const ang = a / 24 * Math.PI * 2, dx = Math.cos(ang), dz = Math.sin(ang);
    let len = 0;
    while (len < 60) {
      const ix = Math.floor((startX + dx * len - x0) / cell), iz = Math.floor((startZ + dz * len - z0) / cell);
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || !walk[iz * nx + ix]) break;
      len += cell * 0.5;
    }
    if (len > bestLen) { bestLen = len; bestAng = ang; }
  }
  const yaw = Math.atan2(-Math.cos(bestAng), -Math.sin(bestAng));

  // ---- 5. brightness and colour references of the place (for the music) ----
  const Ls = [];
  for (let k = 0; k < N; k++) if (hasColor[k] && occ[k] > 0) Ls.push(lightness(rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2]));
  Ls.sort((a, b) => a - b);
  const lo = Ls.length ? Ls[Math.floor(Ls.length * 0.05)] : 0.2;
  const hi = Ls.length ? Ls[Math.floor(Ls.length * 0.95)] : 0.8;

  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  const grid = {
    cell, x0, z0, nx, nz, obst, walk, rgb, hasColor, occ, meanNor,
    occMed: Math.max(1, p50),
    lightLo: lo, lightHi: hi,
    detailLo: 0.05, detailHi: 0.65,
  };

  // ---- 6. detail density calibration, global summary and automatic anchors ----
  const width = maxX - minX, depth = maxZ - minZ;
  const walkArea = nw * cell * cell;
  const volume = walkArea > 1 ? walkArea * roomH : Math.max(10, width * depth * roomH * 0.5);
  const { spaceFeatures, anchors, objects, anchorCtx } = extractSpaceAndAnchors({
    grid, dist, eye, roomH, width, depth, walkArea, volume, diag,
    startX, startZ,
    objInput: { high, top, floorY, highBand: highHi - highLo, occBand: bandHi - bandLo, floorMask },
  });

  return {
    scale, floorY, ceilY, eye, roomH,
    bounds: { minX, maxX, minZ, maxZ, minY, maxY },
    diag,
    start: { x: startX, z: startZ, yaw },
    grid,
    spaceFeatures,
    anchors,
    objects,
    anchorCtx,
  };
}

function dilate(src, nx, nz, r) {
  const tmp = new Uint8Array(nx * nz), out = new Uint8Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) {
    let last = -1e9;
    for (let ix = 0; ix < nx; ix++) if (src[iz * nx + ix] > 0) last = ix, tmp[iz * nx + ix] = 1; else if (ix - last <= r) tmp[iz * nx + ix] = 1;
    last = 1e9;
    for (let ix = nx - 1; ix >= 0; ix--) if (src[iz * nx + ix] > 0) last = ix; else if (last - ix <= r) tmp[iz * nx + ix] = 1;
  }
  for (let ix = 0; ix < nx; ix++) {
    let last = -1e9;
    for (let iz = 0; iz < nz; iz++) if (tmp[iz * nx + ix]) last = iz, out[iz * nx + ix] = 1; else if (iz - last <= r) out[iz * nx + ix] = 1;
    last = 1e9;
    for (let iz = nz - 1; iz >= 0; iz--) if (tmp[iz * nx + ix]) last = iz; else if (last - iz <= r) out[iz * nx + ix] = 1;
  }
  return out;
}

function closeMask(src, nx, nz, r) {
  const grown = dilate(src, nx, nz, r);
  const inv = new Uint8Array(grown.length);
  for (let k = 0; k < inv.length; k++) inv[k] = grown[k] ? 0 : 1;
  const shrunkInv = dilate(inv, nx, nz, r);          // what stays "empty" after shrinking
  const out = new Uint8Array(grown.length);
  for (let k = 0; k < out.length; k++) out[k] = shrunkInv[k] ? 0 : 1;
  return out;
}

// keeps only the walkable zones connected to each other (the large areas), drops unreachable islands
function keepMainAreas(walk, nx, nz) {
  const label = new Int32Array(walk.length).fill(-1), sizes = [];
  const stack = [];
  for (let s = 0; s < walk.length; s++) {
    if (!walk[s] || label[s] >= 0) continue;
    const id = sizes.length; let size = 0;
    label[s] = id; stack.push(s);
    while (stack.length) {
      const k = stack.pop(); size++;
      const ix = k % nx, iz = (k - ix) / nx;
      if (ix > 0 && walk[k - 1] && label[k - 1] < 0) { label[k - 1] = id; stack.push(k - 1); }
      if (ix < nx - 1 && walk[k + 1] && label[k + 1] < 0) { label[k + 1] = id; stack.push(k + 1); }
      if (iz > 0 && walk[k - nx] && label[k - nx] < 0) { label[k - nx] = id; stack.push(k - nx); }
      if (iz < nz - 1 && walk[k + nx] && label[k + nx] < 0) { label[k + nx] = id; stack.push(k + nx); }
    }
    sizes.push(size);
  }
  const biggest = Math.max(0, ...sizes);
  for (let k = 0; k < walk.length; k++) if (walk[k] && sizes[label[k]] < Math.max(30, biggest * 0.2)) walk[k] = 0;
}

function distanceToBlocked(walk, nx, nz) {
  const d = new Float32Array(nx * nz);
  const BIG = 1e6;
  for (let k = 0; k < d.length; k++) d[k] = walk[k] ? BIG : 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const k = iz * nx + ix; if (!d[k]) continue;
    let v = d[k];
    if (ix > 0) v = Math.min(v, d[k - 1] + 1);
    if (iz > 0) { v = Math.min(v, d[k - nx] + 1); if (ix > 0) v = Math.min(v, d[k - nx - 1] + 1.41); if (ix < nx - 1) v = Math.min(v, d[k - nx + 1] + 1.41); }
    d[k] = v;
  }
  for (let iz = nz - 1; iz >= 0; iz--) for (let ix = nx - 1; ix >= 0; ix--) {
    const k = iz * nx + ix; if (!d[k]) continue;
    let v = d[k];
    if (ix < nx - 1) v = Math.min(v, d[k + 1] + 1);
    if (iz < nz - 1) { v = Math.min(v, d[k + nx] + 1); if (ix < nx - 1) v = Math.min(v, d[k + nx + 1] + 1.41); if (ix > 0) v = Math.min(v, d[k + nx - 1] + 1.41); }
    d[k] = v;
  }
  return d;
}

// =====================================================================
//  INSIDE OR OUTSIDE THE ROOM
//  A point is "inside" if, looking in every direction, you almost always meet
//  a wall or a piece of furniture. From a point outside (terrace, street, bits of floor
//  scanned past the walls) many directions get lost in the void without meeting anything.
// =====================================================================
const ENCLOSED_MIN = 0.75;     // minimum share of directions closed by an obstacle
const ENCLOSURE_RAYS = 16;
const ENCLOSURE_MAX_DIST = 30; // metres: past this distance without obstacles the direction is "open"

export function enclosure({ nx, nz, obst, cell }, ix, iz) {
  const maxSteps = Math.ceil(ENCLOSURE_MAX_DIST / (cell * 0.5));
  let hits = 0;
  for (let r = 0; r < ENCLOSURE_RAYS; r++) {
    const ang = r / ENCLOSURE_RAYS * Math.PI * 2;
    const dx = Math.cos(ang) * 0.5, dz = Math.sin(ang) * 0.5;   // half-cell steps
    let x = ix + 0.5, z = iz + 0.5;
    for (let s = 0; s < maxSteps; s++) {
      x += dx; z += dz;
      const jx = Math.floor(x), jz = Math.floor(z);
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) break;     // out of the model: open direction
      if (obst[jz * nx + jx]) { hits++; break; }
    }
  }
  return hits / ENCLOSURE_RAYS;
}

// walkable cells reachable on foot from cell sk (flood fill)
function reachableFrom(walk, nx, nz, sk) {
  const reach = new Uint8Array(nx * nz);
  if (sk < 0 || sk >= nx * nz || !walk[sk]) return reach;
  const stack = [sk];
  reach[sk] = 1;
  while (stack.length) {
    const k = stack.pop();
    const ix = k % nx, iz = (k - ix) / nx;
    if (ix > 0 && walk[k - 1] && !reach[k - 1]) { reach[k - 1] = 1; stack.push(k - 1); }
    if (ix < nx - 1 && walk[k + 1] && !reach[k + 1]) { reach[k + 1] = 1; stack.push(k + 1); }
    if (iz > 0 && walk[k - nx] && !reach[k - nx]) { reach[k - nx] = 1; stack.push(k - nx); }
    if (iz < nz - 1 && walk[k + nx] && !reach[k + nx]) { reach[k + nx] = 1; stack.push(k + nx); }
  }
  return reach;
}

export function lightness(r, g, b) { return 0.299 * r + 0.587 * g + 0.114 * b; }

// Can you stand at this point? (checks 4 points around it, radius ~10 cm, like the map)
export function canStand(grid, x, z, radius = 0.1) {
  const { cell, x0, z0, nx, nz, walk } = grid;
  for (const [ox, oz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]]) {
    const ix = Math.floor((x + ox - x0) / cell), iz = Math.floor((z + oz - z0) / cell);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || !walk[iz * nx + ix]) return false;
  }
  return true;
}

// =====================================================================
//  MOOD OF THE PLACE AT A POINT (drives the music)
//   bright: 0 = dark, 1 = light (compared with the rest of the model)
//   sat:    0 = dull colours, 1 = vivid colours
//   warm:   0 = cold (blue, green), 1 = warm (red, orange, yellow)
//   open:   0 = cramped, 1 = wide space
//   detail: 0 = smooth surfaces, 1 = high density of detail (variance of the normals)
// =====================================================================
// Computes the raw detail around (x, z) by combining:
//  - density of surfaces/objects within the radius (compared with the model's median)
//  - overall spherical spread of the normals around it (within and between cells)
function rawDetailAt(grid, x, z, radius = 3) {
  const { cell, x0, z0, nx, nz, occ, meanNor, occMed } = grid;
  const r = Math.ceil(radius / cell);
  const cx = Math.floor((x - x0) / cell), cz = Math.floor((z - z0) / cell);
  let wTot = 0, wOcc = 0, massSum = 0, mx = 0, my = 0, mz = 0;
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    const ix = cx + dx, iz = cz + dz;
    const d = Math.hypot(dx, dz) * cell;
    if (d > radius || ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
    const w = 1 - d / radius;
    wTot += w;
    const k = iz * nx + ix;
    if (!occ[k]) continue;
    const relMass = Math.min(2.5, occ[k] / Math.max(1, occMed));
    const wObj = w * relMass;
    wOcc += wObj;
    massSum += wObj;
    if (meanNor) {
      mx += meanNor[k * 3] * wObj;
      my += meanNor[k * 3 + 1] * wObj;
      mz += meanNor[k * 3 + 2] * wObj;
    }
  }
  if (wTot < 1e-6 || wOcc < 1e-6) return 0;
  const occDensity = clamp((massSum / wTot) * 2.2, 0, 1);
  const normDisp = clamp(1 - Math.hypot(mx, my, mz) / wOcc, 0, 1);
  return occDensity * 0.6 + normDisp * 0.4;
}

export function moodAt(grid, x, z, radius = 3) {
  const { cell, x0, z0, nx, nz, rgb, hasColor, walk, occ, lightLo, lightHi, detailLo, detailHi } = grid;
  const r = Math.ceil(radius / cell);
  const cx = Math.floor((x - x0) / cell), cz = Math.floor((z - z0) / cell);
  let wsum = 0, R = 0, G = 0, B = 0, free = 0, tot = 0;
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    const ix = cx + dx, iz = cz + dz;
    const d = Math.hypot(dx, dz) * cell;
    if (d > radius || ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
    const k = iz * nx + ix;
    tot++;
    if (walk[k]) free++;
    if (!hasColor[k] || !occ[k]) continue;
    const w = 1 - d / radius;
    wsum += w;
    R += rgb[k * 3] * w; G += rgb[k * 3 + 1] * w; B += rgb[k * 3 + 2] * w;
  }
  const open = clamp((free / Math.max(1, tot)) * 1.4, 0, 1);
  const rawD = rawDetailAt(grid, x, z, radius);
  const detail = clamp((rawD - detailLo) / Math.max(0.08, detailHi - detailLo), 0, 1);
  if (wsum < 1e-6) return { bright: 0.5, sat: 0.3, warm: 0.5, open, detail };
  R /= wsum; G /= wsum; B /= wsum;
  const L = lightness(R, G, B);
  const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
  const sat = mx > 1e-5 ? (mx - mn) / mx : 0;
  let hue = 0;
  if (mx - mn > 1e-5) {
    if (mx === R) hue = ((G - B) / (mx - mn) + 6) % 6;
    else if (mx === G) hue = (B - R) / (mx - mn) + 2;
    else hue = (R - G) / (mx - mn) + 4;
    hue *= 60;
  }
  const warm = sat < 0.08 ? 0.5 : (1 + Math.cos((hue - 30) * Math.PI / 180)) / 2;
  const bright = clamp((L - lightLo) / Math.max(0.05, lightHi - lightLo), 0, 1);
  return {
    bright,
    sat: clamp(sat * 1.6, 0, 1),
    warm,
    open,
    detail,
  };
}

// =====================================================================
//  RELEVANT OBJECTS (geometric version, no neural networks)
//  On the top-down grid it tells furniture apart from walls:
//   - a wall has points in the high band too (up to the ceiling), a piece of furniture does not
//  Furniture cells next to each other form an object. For each object
//  it computes position, height, colour and a relevance score:
//   large, tall, coloured differently from the rest of the room, rich in shapes.
//  Only the objects you can reach on foot are kept.
// =====================================================================
const OBJ_MIN_AREA = 0.12;    // m²: below this it is noise or an object too small for the grid
const OBJ_MAX_AREA = 18;      // m²: above this it is almost always a piece of wall or of an outside scan
const WALL_HIGH_RATIO = 0.3;  // density in the high band compared with the low one above which the cell is a wall
const OBJ_REACH = 1.0;        // m: maximum distance from the reachable floor

export function findObjects(grid, { high, top, floorY, highBand, occBand, reach, floorMask }) {
  const { cell, x0, z0, nx, nz, obst, occ, rgb, meanNor } = grid;
  const N = nx * nz;

  // 1. furniture = obstacles that do not reach the ceiling
  const furn = new Uint8Array(N);
  const testWalls = highBand > 0.3;
  for (let k = 0; k < N; k++) {
    if (!obst[k]) continue;
    const ratio = testWalls ? (high[k] / highBand) / Math.max(1e-6, occ[k] / occBand) : 0;
    furn[k] = ratio < WALL_HIGH_RATIO ? 1 : 0;
  }

  // 2. near the reachable floor (within OBJ_REACH)
  const nearReach = dilate(reach, nx, nz, Math.max(1, Math.round(OBJ_REACH / cell)));

  // 3. groups of connected cells (8 neighbours)
  const label = new Int32Array(N).fill(-1);
  const groups = [];
  const stack = [];
  for (let s = 0; s < N; s++) {
    if (!furn[s] || label[s] >= 0) continue;
    const id = groups.length;
    const cells = [];
    let touchesBorder = false, near = false;
    label[s] = id; stack.push(s);
    while (stack.length) {
      const k = stack.pop();
      cells.push(k);
      const ix = k % nx, iz = (k - ix) / nx;
      if (ix === 0 || iz === 0 || ix === nx - 1 || iz === nz - 1) touchesBorder = true;
      if (nearReach[k]) near = true;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
        const j = jz * nx + jx;
        if (furn[j] && label[j] < 0) { label[j] = id; stack.push(j); }
      }
    }
    groups.push({ cells, touchesBorder, near });
  }

  // mean colour of all the reachable obstacles: used to tell what "stands out"
  let gR = 0, gG = 0, gB = 0, gW = 0;
  for (let k = 0; k < N; k++) {
    if (!obst[k] || !nearReach[k]) continue;
    gR += rgb[k * 3] * occ[k]; gG += rgb[k * 3 + 1] * occ[k]; gB += rgb[k * 3 + 2] * occ[k]; gW += occ[k];
  }
  if (gW > 0) { gR /= gW; gG /= gW; gB /= gW; } else { gR = gG = gB = 0.5; }
  const gL = lightness(gR, gG, gB);

  const cellArea = cell * cell;
  const objects = [];
  groups.forEach((g, id) => {
    const area = g.cells.length * cellArea;
    if (!g.near || g.touchesBorder || g.cells.length < 2 || area < OBJ_MIN_AREA || area > OBJ_MAX_AREA
        || looksLikeWall(g.cells, { nx, nz, cell, obst, furn, floorMask })) {
      for (const k of g.cells) label[k] = -1;
      return;
    }
    let w = 0, cx = 0, cz = 0, R = 0, G = 0, B = 0, mx = 0, my = 0, mz = 0;
    let ixMin = Infinity, ixMax = -Infinity, izMin = Infinity, izMax = -Infinity;
    const tops = [];
    for (const k of g.cells) {
      const ix = k % nx, iz = (k - ix) / nx;
      const o = occ[k];
      w += o;
      cx += (ix + 0.5) * o; cz += (iz + 0.5) * o;
      R += rgb[k * 3] * o; G += rgb[k * 3 + 1] * o; B += rgb[k * 3 + 2] * o;
      mx += meanNor[k * 3] * o; my += meanNor[k * 3 + 1] * o; mz += meanNor[k * 3 + 2] * o;
      if (top[k] > -Infinity) tops.push(top[k]);
      ixMin = Math.min(ixMin, ix); ixMax = Math.max(ixMax, ix);
      izMin = Math.min(izMin, iz); izMax = Math.max(izMax, iz);
    }
    cx /= w; cz /= w; R /= w; G /= w; B /= w;
    tops.sort((a, b) => a - b);
    // 80th percentile: the "real" height of the furniture, not fooled by a few stray points
    const topY = tops.length ? tops[Math.floor(tops.length * 0.8)] : floorY + 0.8;
    const height = Math.max(0.1, topY - floorY);

    const L = lightness(R, G, B);
    const mxC = Math.max(R, G, B), mnC = Math.min(R, G, B);
    const sat = mxC > 1e-5 ? (mxC - mnC) / mxC : 0;
    const colorDist = Math.hypot(R - gR, G - gG, B - gB);
    const contrast = clamp(colorDist / 0.25 * 0.7 + Math.abs(L - gL) / 0.3 * 0.3, 0, 1);
    const shape = clamp((1 - Math.hypot(mx, my, mz) / w) * 1.6, 0, 1);   // many different normals = rich shape

    const sizeS = clamp(Math.log(area / OBJ_MIN_AREA) / Math.log(4 / OBJ_MIN_AREA), 0, 1)
      * (area > 8 ? clamp(1 - (area - 8) / 10, 0.3, 1) : 1);           // huge blocks count less
    const heightS = clamp((height - 0.3) / 1.3, 0, 1);
    const relevance = 0.35 * sizeS + 0.2 * heightS + 0.3 * contrast + 0.15 * shape;

    // free cell closest to the centre: from there you "stand in front of" the object
    const cix = Math.floor(cx), ciz = Math.floor(cz);
    let access = -1, bestD = Infinity;
    const rr = Math.ceil(Math.max(ixMax - ixMin, izMax - izMin) / 2) + Math.round(OBJ_REACH / cell) + 1;
    for (let dz = -rr; dz <= rr; dz++) for (let dx = -rr; dx <= rr; dx++) {
      const jx = cix + dx, jz = ciz + dz;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
      const j = jz * nx + jx;
      if (!reach[j]) continue;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; access = j; }
    }
    if (access < 0) { for (const k of g.cells) label[k] = -1; return; }

    objects.push({
      id: objects.length,
      label: id,
      x: x0 + cx * cell,
      z: z0 + cz * cell,
      top: topY,
      height,
      area,
      size: [(ixMax - ixMin + 1) * cell, (izMax - izMin + 1) * cell],
      color: [R, G, B],
      sat,
      contrast,
      shape,
      relevance,
      access,
    });
  });

  // compact labels: grid.objLabel[k] = index in objects (or -1)
  const remap = new Map(objects.map((o, i) => [o.label, i]));
  for (let k = 0; k < N; k++) label[k] = label[k] >= 0 && remap.has(label[k]) ? remap.get(label[k]) : -1;
  for (const o of objects) delete o.label;
  objects.sort((a, b) => b.relevance - a.relevance);
  const order = new Map(objects.map((o, i) => [o.id, i]));
  for (let k = 0; k < N; k++) if (label[k] >= 0) label[k] = order.get(label[k]);
  objects.forEach((o, i) => { o.id = i; });
  grid.objLabel = label;
  return objects;
}

// Pieces of wall mistaken for furniture (under a window, low walls):
//  - they border the outside (neither floor nor obstacle) for much of their outline, or
//  - they are thin strips leaning against a wall for almost their whole length
function looksLikeWall(cells, { nx, nz, cell, obst, furn, floorMask }) {
  let outside = 0, wallSide = 0, sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0;
  for (const k of cells) {
    const ix = k % nx, iz = (k - ix) / nx;
    sx += ix; sz += iz; sxx += ix * ix; szz += iz * iz; sxz += ix * iz;
    let out = false, wall = false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) { out = true; continue; }
      const j = jz * nx + jx;
      if (!obst[j] && !floorMask[j]) out = true;
      else if (obst[j] && !furn[j]) wall = true;
    }
    if (out) outside++;
    if (wall) wallSide++;
  }
  const n = cells.length;
  if (outside / n > 0.25) return true;
  // thickness: short side of the ellipse that holds the cells (principal component analysis)
  const mx = sx / n, mz = sz / n;
  const cxx = sxx / n - mx * mx, czz = szz / n - mz * mz, cxz = sxz / n - mx * mz;
  const tr = cxx + czz, det = cxx * czz - cxz * cxz;
  const minorVar = Math.max(0, tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det)));
  const thickness = (Math.sqrt(minorVar) * 3.46 + 1) * cell;   // width of a uniform strip
  return thickness < 0.55 && wallSide / n > 0.5;
}

function describeObject(o) {
  if (o.labelIt) return o.labelIt;   // recognised by the network: the real name is more useful than a description
  const size = o.area < 0.6 ? 'small object' : o.area < 2.5 ? 'object' : 'large piece of furniture';
  const h = o.height > 1.3 ? ', tall' : o.height < 0.6 ? ', low' : '';
  const c = o.contrast > 0.6 ? (o.sat > 0.35 ? ', vivid colours' : ', stands out') : '';
  return `${size}${h}${c}`;
}

// =====================================================================
//  GLOBAL FEATURES AND AUTOMATIC CHOICE OF 1 TO 6 SPATIAL ANCHORS
//  How many anchors: by the walkable area inside the room (AREA_STEPS).
//  Where: on the relevant objects (or on free floor if there are fewer than two),
//  as far from each other as possible, deterministically (pickAnchors).
// =====================================================================
function describeZone(f) {
  const light = f.bright > 0.62 ? 'bright' : f.bright < 0.38 ? 'shaded' : 'cosy';
  const temp = f.warm > 0.6 ? 'warm' : f.warm < 0.4 ? 'cool' : (f.detail > 0.55 ? 'detailed' : 'open');
  return `${light[0].toUpperCase() + light.slice(1)}, ${temp} zone`;
}

function extractSpaceAndAnchors({ grid, dist, eye, roomH, width, depth, walkArea, volume, diag, startX, startZ, objInput }) {
  const { cell, x0, z0, nx, nz, walk } = grid;
  const startK = Math.floor((startZ - z0) / cell) * nx + Math.floor((startX - x0) / cell);
  const reach = reachableFrom(walk, nx, nz, startK);
  const walkIndices = [];
  for (let k = 0; k < nx * nz; k++) if (walk[k]) walkIndices.push(k);

  // Subsamples at most ~260 walkable cells, evenly and deterministically
  const stride = Math.max(1, Math.floor(walkIndices.length / 260));
  const sampleRadius = clamp(diag * 0.18, 2.0, 4.5);

  // Calibrates the 5%-95% percentiles of the raw detail on the model (like lightLo/lightHi for the light)
  const rawDetails = [];
  const rawCoords = [];
  for (let i = 0; i < walkIndices.length; i += stride) {
    const k = walkIndices[i];
    const ix = k % nx, iz = (k - ix) / nx;
    const x = x0 + (ix + 0.5) * cell;
    const z = z0 + (iz + 0.5) * cell;
    rawCoords.push({
      x, z,
      clearance: dist[k] * cell,
      reachable: !!reach[k],
      enclosed: enclosure(grid, ix, iz),
    });
    rawDetails.push(rawDetailAt(grid, x, z, 3));
  }
  if (rawDetails.length >= 4) {
    const sorted = [...rawDetails].sort((a, b) => a - b);
    grid.detailLo = sorted[Math.floor(sorted.length * 0.05)];
    grid.detailHi = sorted[Math.floor(sorted.length * 0.95)];
  }

  const candidates = rawCoords.map(c => ({
    ...c,
    features: moodAt(grid, c.x, c.z, sampleRadius),
  }));

  // Fallback if the walk mask is almost empty
  if (!candidates.length) {
    const fallbackMood = moodAt(grid, startX, startZ, 3);
    candidates.push({ x: startX, z: startZ, clearance: 1, reachable: true, enclosed: 1, features: fallbackMood });
  }

  // Global averages of the space
  const avg = { bright: 0, sat: 0, warm: 0, open: 0, detail: 0 };
  for (const c of candidates) {
    avg.bright += c.features.bright;
    avg.sat += c.features.sat;
    avg.warm += c.features.warm;
    avg.open += c.features.open;
    avg.detail += c.features.detail;
  }
  const inv = 1 / candidates.length;
  avg.bright *= inv; avg.sat *= inv; avg.warm *= inv; avg.open *= inv; avg.detail *= inv;

  const reverbDecay = clamp(1.5 + Math.max(0, Math.log10(Math.max(10, volume)) - 1.0) * 2.6, 1.8, 8.5);
  const reverbWet = clamp(0.22 + avg.open * 0.45, 0.2, 0.72);

  const spaceFeatures = {
    width: +width.toFixed(2),
    depth: +depth.toFixed(2),
    height: +roomH.toFixed(2),
    walkArea: +walkArea.toFixed(1),
    volume: +volume.toFixed(1),
    diag: +diag.toFixed(2),
    bright: +avg.bright.toFixed(3),
    warm: +avg.warm.toFixed(3),
    sat: +avg.sat.toFixed(3),
    open: +avg.open.toFixed(3),
    detail: +avg.detail.toFixed(3),
    reverbSuggested: {
      decay: +reverbDecay.toFixed(2),
      wet: +reverbWet.toFixed(2),
    },
  };

  // ---- WHERE THE SOURCES MAY GO ----
  // A source can only sit in a cell that is:
  //  1. reachable on foot from the starting point
  //  2. inside the room (surrounded by walls, see enclosure)
  //  3. at least minClear metres from walls and furniture
  // If the model is odd and no cell passes every check, the constraints are relaxed one step at a time.
  const inside = candidates.filter(c => c.reachable && c.enclosed >= ENCLOSED_MIN);
  const ref = inside.length ? inside : candidates.filter(c => c.reachable);
  // size of the "inner" part (not of the bounding box, which can include outside floor)
  let ixMin = Infinity, ixMax = -Infinity, izMin = Infinity, izMax = -Infinity;
  for (const c of (ref.length ? ref : candidates)) {
    ixMin = Math.min(ixMin, c.x); ixMax = Math.max(ixMax, c.x);
    izMin = Math.min(izMin, c.z); izMax = Math.max(izMax, c.z);
  }
  const roomW = ixMax - ixMin + cell, roomD = izMax - izMin + cell;
  const roomDiag = Math.max(cell * 2, Math.hypot(roomW, roomD));
  const insideArea = walkArea * (ref.length / Math.max(1, candidates.length));
  const minClear = 0.45;   // metres from walls and furniture (as before)

  const levels = [
    c => c.reachable && c.enclosed >= ENCLOSED_MIN && c.clearance >= minClear,
    c => c.reachable && c.enclosed >= ENCLOSED_MIN && c.clearance >= minClear * 0.5,
    c => c.reachable && c.enclosed >= 0.6,
    c => c.reachable,
    () => true,
  ];
  let pool = candidates;
  for (const ok of levels) {
    const p = candidates.filter(ok);
    if (p.length >= 2) { pool = p; break; }
  }

  // Target number of anchors (1-6, the most the server accepts) by the inner walkable area:
  // classroom 25.1.3 (~52 m²) = 2, house (~88 m²) = 4, museum (~280 m²) = 5.
  // Fewer can come out if there are not enough objects or points minSep apart.
  const AREA_STEPS = [20, 60, 85, 180, 400];   // m²: below the first threshold 1 anchor, above the last 6
  const targetCount = 1 + AREA_STEPS.filter(a => insideArea >= a).length;
  const minSep = Math.max(Math.min(2.0, roomDiag * 0.3), roomDiag * 0.18);

  // ---- OBJECTS: the sources go on top of the relevant objects, if there are enough ----
  const objects = objInput ? findObjects(grid, { ...objInput, reach }) : [];
  const objCandidates = [];
  for (const o of objects) {
    const aix = o.access % nx, aiz = (o.access - aix) / nx;
    const enclosed = enclosure(grid, aix, aiz);
    if (enclosed < ENCLOSED_MIN) continue;   // objects outside the room (terraces, street)
    objCandidates.push({
      x: o.x, z: o.z,
      enclosed,
      object: o,
      features: moodAt(grid, o.x, o.z, sampleRadius),
    });
  }
  // everything needed to choose the anchors stays in anchorCtx: when object recognition
  // adds the labels, reselectAnchors() chooses them again
  const anchorCtx = { pool, objCandidates, targetCount, minSep, roomDiag, eye };
  const anchors = buildAnchors(anchorCtx);
  return { spaceFeatures, anchors, objects, anchorCtx };
}

// Recomputes the anchors after the objects have changed relevance or label
export function reselectAnchors(world) {
  if (!world?.anchorCtx) return world?.anchors || [];
  world.anchors = buildAnchors(world.anchorCtx);
  return world.anchors;
}

function buildAnchors({ pool, objCandidates, targetCount, minSep, roomDiag, eye }) {
  const useObjects = objCandidates.length >= 2;
  const selected = pickAnchors(useObjects ? objCandidates : pool, { targetCount, minSep, objectMode: useObjects });

  // Computes a range in proportion to the distance to the nearest anchor
  return selected.map((a, idx) => {
    let nearest = roomDiag * 0.5;
    for (let j = 0; j < selected.length; j++) {
      if (j === idx) continue;
      const d = Math.hypot(a.x - selected[j].x, a.z - selected[j].z);
      if (d < nearest) nearest = d;
    }
    // range in proportion to the room: in a small room it must not be "heard" from outside
    const radius = clamp(nearest * 0.72, Math.min(3.2, Math.max(2.0, roomDiag * 0.45)), Math.max(4.5, roomDiag * 0.42));
    const o = a.object;
    // the source sits on the top surface of the object (never above eye height)
    const y = o ? clamp(o.top, o.top - o.height + 0.4, eye + 0.2) : eye;
    return {
      id: `a${idx + 1}`,
      title: o ? `${describeZone(a.features)} · ${describeObject(o)}` : describeZone(a.features),
      pos: [+a.x.toFixed(2), +y.toFixed(2), +a.z.toFixed(2)],
      radius: +radius.toFixed(2),
      inside: +a.enclosed.toFixed(2),
      source: o ? 'object' : 'free',
      object: o ? {
        id: o.id,
        area: +o.area.toFixed(2),
        height: +o.height.toFixed(2),
        size: o.size.map(v => +v.toFixed(2)),
        relevance: +o.relevance.toFixed(3),
        label: o.label || null,          // class recognised by the network (English, COCO), if any
        labelIt: o.labelIt || null,
        labelScore: o.label ? +o.labelScore.toFixed(2) : 0,
      } : null,
      features: {
        bright: +a.features.bright.toFixed(3),
        warm: +a.features.warm.toFixed(3),
        sat: +a.features.sat.toFixed(3),
        open: +a.features.open.toFixed(3),
        detail: +a.features.detail.toFixed(3),
      },
    };
  });
}

// Chooses the anchors as far from each other as possible: of all the layouts
// it takes the one where the two closest anchors are as far apart as possible.
// In object mode it chooses only among objects that are relevant enough (REL_MIN).
// It is deterministic: the same analysis always gives the same result.
const REL_MIN = 0.6;

function pickAnchors(pool, { targetCount, minSep, objectMode }) {
  if (!pool.length) return [];
  const rel = c => (objectMode ? (c.object?.relevance ?? 0) : 0);
  let elig = pool;
  if (objectMode) {
    const byRel = [...pool].sort((a, b) => rel(b) - rel(a));
    elig = byRel.filter(c => rel(c) >= REL_MIN);
    if (elig.length < targetCount) elig = byRel.slice(0, targetCount);
  }
  const n = elig.length;
  const D = [];
  for (let i = 0; i < n; i++) {
    D.push(new Float32Array(n));
    for (let j = 0; j < n; j++) D[i][j] = Math.hypot(elig[i].x - elig[j].x, elig[i].z - elig[j].z);
  }
  const minPair = set => {
    let m = Infinity;
    for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) m = Math.min(m, D[set[i]][set[j]]);
    return m;
  };
  const relSum = set => set.reduce((s, i) => s + rel(elig[i]), 0);
  const better = (a, b) => {           // is a better than b? first the minimum distance, on a tie the relevance
    const da = minPair(a), db = minPair(b);
    if (Math.abs(da - db) > 1e-3) return da > db;
    return relSum(a) > relSum(b) + 1e-6;
  };

  // best layout with k anchors: farthest-point from each candidate, then swaps
  const bestSet = k => {
    let best = null;
    for (let s = 0; s < n; s++) {
      const set = [s];
      while (set.length < k) {
        let bi = -1, bd = -1;
        for (let c = 0; c < n; c++) {
          if (set.includes(c)) continue;
          let d = Infinity;
          for (const i of set) d = Math.min(d, D[c][i]);
          if (d > bd + 1e-6 || (Math.abs(d - bd) <= 1e-6 && rel(elig[c]) > rel(elig[bi]))) { bd = d; bi = c; }
        }
        if (bi < 0) break;
        set.push(bi);
      }
      if (!best || better(set, best)) best = set;
    }
    // improve by swapping one anchor at a time while the minimum distance grows
    for (let improved = true, it = 0; improved && it < 50; it++) {
      improved = false;
      for (let p = 0; p < best.length; p++) {
        for (let c = 0; c < n; c++) {
          if (best.includes(c)) continue;
          const trial = best.slice(); trial[p] = c;
          if (better(trial, best)) { best = trial; improved = true; }
        }
      }
    }
    return best;
  };

  // if the anchors are not all minSep apart it uses one fewer (never fewer than 2)
  for (let k = Math.min(targetCount, n); k >= 1; k--) {
    const set = bestSet(k);
    if (k <= 2 || minPair(set) >= minSep) return set.map(i => elig[i]);
  }
  return [];
}
