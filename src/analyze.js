// =====================================================================
//  ANALISI AUTOMATICA DEL MODELLO
//  Legge la nuvola di punti (posizioni, normali, colori) e ricava da solo:
//   - la scala (se il modello è in unità strane)
//  - l'altezza del pavimento e del soffitto
//  - dove si può camminare (mappa dall'alto) e dove ci sono muri e mobili
//  - il punto di partenza e la direzione verso cui guardare
//  - i colori di ogni zona (servono per la mappa e per la musica)
//  Non usa three.js: lavora solo su array, così si può testare da solo.
// =====================================================================

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function analyzeCloud(cloud, opts = {}) {
  const { pos, nor, col, count } = cloud;
  const eyeHeight = opts.eyeHeight ?? 1.6;

  // ---- 1. estensione e scala ----
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  let scale = 1;
  const H0 = maxY - minY;
  // le stanze reali sono alte tra 2 e 6 metri: fuori da questo intervallo il modello è in un'altra unità
  if (opts.autoScale !== false && (H0 < 1.5 || H0 > 15)) {
    scale = 3.2 / H0;
    for (let i = 0; i < count * 3; i++) pos[i] *= scale;
    minX *= scale; maxX *= scale; minY *= scale; maxY *= scale; minZ *= scale; maxZ *= scale;
  }
  const H = maxY - minY;

  // ---- 2. pavimento e soffitto: i punti "orizzontali" si accumulano a due altezze ----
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

  // ---- 3. griglia vista dall'alto ----
  const ext = Math.max(maxX - minX, maxZ - minZ);
  const cell = Math.max(0.25, ext / 320);
  const x0 = minX - cell, z0 = minZ - cell;
  const nx = Math.ceil((maxX - x0) / cell) + 2, nz = Math.ceil((maxZ - z0) / cell) + 2;
  const N = nx * nz;
  const occ = new Uint32Array(N), fl = new Uint32Array(N), slices = new Uint8Array(N);
  const sliceH = (bandHi - bandLo) / 4;
  const sr = new Float32Array(N), sg = new Float32Array(N), sb = new Float32Array(N);
  const fr = new Float32Array(N), fg = new Float32Array(N), fb = new Float32Array(N);
  for (let i = 0; i < count; i++) {
    const y = pos[i * 3 + 1];
    if (y < floorY - 0.5 || y > ceilY) continue;
    const ix = Math.floor((pos[i * 3] - x0) / cell), iz = Math.floor((pos[i * 3 + 2] - z0) / cell);
    const k = iz * nx + ix;
    if (y >= bandLo && y <= bandHi) {
      occ[k]++; slices[k] |= 1 << Math.min(3, Math.floor((y - bandLo) / sliceH)); sr[k] += col[i * 3]; sg[k] += col[i * 3 + 1]; sb[k] += col[i * 3 + 2];
    } else if (y < floorY + 0.3) {
      fl[k]++; fr[k] += col[i * 3]; fg[k] += col[i * 3 + 1]; fb[k] += col[i * 3 + 2];
    }
  }
  const nz_ = [];
  for (let k = 0; k < N; k++) if (occ[k] > 0) nz_.push(occ[k]);
  nz_.sort((a, b) => a - b);
  const p90 = nz_.length ? nz_[Math.floor(nz_.length * 0.9)] : 10;
  const thr = Math.max(3, 0.025 * p90);
  const obst = new Uint8Array(N);
  // un ostacolo vero (muro, mobile) occupa almeno due fasce di altezza: i punti sparsi o i fili appesi no
  const bits = v => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1);
  for (let k = 0; k < N; k++) obst[k] = occ[k] >= thr && (bits(slices[k]) >= 2 || occ[k] >= 4 * thr) ? 1 : 0;

  // colore medio di ogni cella (muri e oggetti, altrimenti pavimento)
  const rgb = new Float32Array(N * 3);
  const hasColor = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    if (occ[k] > 0) { rgb[k * 3] = sr[k] / occ[k]; rgb[k * 3 + 1] = sg[k] / occ[k]; rgb[k * 3 + 2] = sb[k] / occ[k]; hasColor[k] = 1; }
    else if (fl[k] > 0) { rgb[k * 3] = fr[k] / fl[k]; rgb[k * 3 + 1] = fg[k] / fl[k]; rgb[k * 3 + 2] = fb[k] / fl[k]; hasColor[k] = 1; }
  }

  // dove c'è pavimento: punti di pavimento veri, con i piccoli buchi (sotto i mobili) riempiti
  // ma SENZA allargare i bordi, altrimenti si "cammina" fuori dai muri
  const floorRaw = new Uint8Array(N);
  for (let k = 0; k < N; k++) floorRaw[k] = fl[k] >= 2 ? 1 : 0;
  const floorMask = closeMask(floorRaw, nx, nz, Math.max(2, Math.round(0.75 / cell)));
  const walk = new Uint8Array(N);
  for (let k = 0; k < N; k++) walk[k] = floorMask[k] && !obst[k] ? 1 : 0;
  keepMainAreas(walk, nx, nz);

  // ---- 4. punto di partenza: il più lontano da muri e mobili, vicino al centro ----
  const dist = distanceToBlocked(walk, nx, nz);
  let cxs = 0, czs = 0, nw = 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) if (walk[iz * nx + ix]) { cxs += ix; czs += iz; nw++; }
  cxs /= Math.max(1, nw); czs /= Math.max(1, nw);
  let best = -1, bestScore = -Infinity;
  const cap = 2.5 / cell;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const k = iz * nx + ix;
    if (!walk[k]) continue;
    const s = Math.min(dist[k], cap) - 0.06 * Math.hypot(ix - cxs, iz - czs);
    if (s > bestScore) { bestScore = s; best = k; }
  }
  if (best < 0) best = Math.floor(nz / 2) * nx + Math.floor(nx / 2);
  const six = best % nx, siz = Math.floor(best / nx);
  const startX = x0 + (six + 0.5) * cell, startZ = z0 + (siz + 0.5) * cell;

  // direzione iniziale: verso dove si vede più lontano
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

  // ---- 5. riferimenti di luminosità e colore del luogo (per la musica) ----
  const Ls = [];
  for (let k = 0; k < N; k++) if (hasColor[k] && occ[k] > 0) Ls.push(lightness(rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2]));
  Ls.sort((a, b) => a - b);
  const lo = Ls.length ? Ls[Math.floor(Ls.length * 0.05)] : 0.2;
  const hi = Ls.length ? Ls[Math.floor(Ls.length * 0.95)] : 0.8;

  return {
    scale, floorY, ceilY, eye, roomH,
    bounds: { minX, maxX, minZ, maxZ, minY, maxY },
    diag: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ),
    start: { x: startX, z: startZ, yaw },
    grid: { cell, x0, z0, nx, nz, obst, walk, rgb, hasColor, occ, lightLo: lo, lightHi: hi },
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
  const shrunkInv = dilate(inv, nx, nz, r);          // ciò che resta "vuoto" dopo aver rimpicciolito
  const out = new Uint8Array(grown.length);
  for (let k = 0; k < out.length; k++) out[k] = shrunkInv[k] ? 0 : 1;
  return out;
}

// tiene solo le zone percorribili collegate fra loro (le aree grandi), scarta le isole irraggiungibili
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

export function lightness(r, g, b) { return 0.299 * r + 0.587 * g + 0.114 * b; }

// Si può stare in questo punto? (controlla 4 punti attorno, raggio ~10 cm, come la mappa)
export function canStand(grid, x, z, radius = 0.1) {
  const { cell, x0, z0, nx, nz, walk } = grid;
  for (const [ox, oz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]]) {
    const ix = Math.floor((x + ox - x0) / cell), iz = Math.floor((z + oz - z0) / cell);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || !walk[iz * nx + ix]) return false;
  }
  return true;
}

// =====================================================================
//  ATMOSFERA DEL LUOGO IN UN PUNTO (guida la musica)
//   bright: 0 = scuro, 1 = chiaro (rispetto al resto del modello)
//   sat:    0 = colori spenti, 1 = colori vivi
//   warm:   0 = freddo (blu, verde), 1 = caldo (rosso, arancio, giallo)
//   open:   0 = angusto, 1 = spazio ampio
// =====================================================================
export function moodAt(grid, x, z, radius = 3) {
  const { cell, x0, z0, nx, nz, rgb, hasColor, walk, occ, lightLo, lightHi } = grid;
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
    wsum += w; R += rgb[k * 3] * w; G += rgb[k * 3 + 1] * w; B += rgb[k * 3 + 2] * w;
  }
  if (wsum < 1e-6) return { bright: 0.5, sat: 0.3, warm: 0.5, open: 0.5 };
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
  return { bright, sat: clamp(sat * 1.6, 0, 1), warm, open: clamp((free / Math.max(1, tot)) * 1.4, 0, 1) };
}
