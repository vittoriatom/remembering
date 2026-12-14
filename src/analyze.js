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
  const snx = new Float32Array(N), sny = new Float32Array(N), snz = new Float32Array(N);
  for (let i = 0; i < count; i++) {
    const y = pos[i * 3 + 1];
    if (y < floorY - 0.5 || y > ceilY) continue;
    const ix = Math.floor((pos[i * 3] - x0) / cell), iz = Math.floor((pos[i * 3 + 2] - z0) / cell);
    const k = iz * nx + ix;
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
  // un ostacolo vero (muro, mobile) occupa almeno due fasce di altezza: i punti sparsi o i fili appesi no
  const bits = v => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1);
  for (let k = 0; k < N; k++) obst[k] = occ[k] >= thr && (bits(slices[k]) >= 2 || occ[k] >= 4 * thr) ? 1 : 0;

  // colore medio e vettore normale medio di ogni cella (la lunghezza codifica la dispersione intra-cella)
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
  const cap = 2.5 / cell;
  const ranked = [];
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const k = iz * nx + ix;
    if (!walk[k]) continue;
    ranked.push({ k, s: Math.min(dist[k], cap) - 0.06 * Math.hypot(ix - cxs, iz - czs) });
  }
  ranked.sort((a, b) => b.s - a.s);
  // la partenza deve essere DENTRO la stanza: tra i candidati migliori sceglie il primo circondato da pareti
  const encGrid = { nx, nz, obst, cell };
  let best = ranked.length ? ranked[0].k : Math.floor(nz / 2) * nx + Math.floor(nx / 2);
  // controlla i primi 400 uno per uno, poi il resto a passi (al massimo ~2000 test in tutto)
  const tail = Math.max(1, Math.ceil((ranked.length - 400) / 1600));
  for (let i = 0; i < ranked.length; i += i < 400 ? 1 : tail) {
    const k = ranked[i].k;
    if (enclosure(encGrid, k % nx, Math.floor(k / nx)) >= ENCLOSED_MIN) { best = k; break; }
  }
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

  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  const grid = {
    cell, x0, z0, nx, nz, obst, walk, rgb, hasColor, occ, meanNor,
    occMed: Math.max(1, p50),
    lightLo: lo, lightHi: hi,
    detailLo: 0.05, detailHi: 0.65,
  };

  // ---- 6. calibrazione densità dettagli, riepilogo globale e ancore automatiche ----
  const width = maxX - minX, depth = maxZ - minZ;
  const walkArea = nw * cell * cell;
  const volume = walkArea > 1 ? walkArea * roomH : Math.max(10, width * depth * roomH * 0.5);
  const { spaceFeatures, anchors } = extractSpaceAndAnchors({
    grid, dist, eye, roomH, width, depth, walkArea, volume, diag,
    startX, startZ,
  });

  return {
    scale, floorY, ceilY, eye, roomH,
    bounds: { minX, maxX, minZ, maxZ, minY, maxY },
    diag,
    start: { x: startX, z: startZ, yaw },
    grid,
    spaceFeatures,
    anchors,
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

// =====================================================================
//  DENTRO O FUORI DALLA STANZA
//  Un punto è "dentro" se, guardando in tutte le direzioni, quasi sempre si trova
//  una parete o un mobile. Da un punto fuori (terrazzo, strada, pezzi di pavimento
//  scansionati oltre i muri) molte direzioni si perdono nel vuoto senza incontrare nulla.
// =====================================================================
const ENCLOSED_MIN = 0.75;     // quota minima di direzioni chiuse da un ostacolo
const ENCLOSURE_RAYS = 16;
const ENCLOSURE_MAX_DIST = 30; // metri: oltre questa distanza senza ostacoli la direzione è "aperta"

export function enclosure({ nx, nz, obst, cell }, ix, iz) {
  const maxSteps = Math.ceil(ENCLOSURE_MAX_DIST / (cell * 0.5));
  let hits = 0;
  for (let r = 0; r < ENCLOSURE_RAYS; r++) {
    const ang = r / ENCLOSURE_RAYS * Math.PI * 2;
    const dx = Math.cos(ang) * 0.5, dz = Math.sin(ang) * 0.5;   // passi da mezza cella
    let x = ix + 0.5, z = iz + 0.5;
    for (let s = 0; s < maxSteps; s++) {
      x += dx; z += dz;
      const jx = Math.floor(x), jz = Math.floor(z);
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) break;     // uscito dal modello: direzione aperta
      if (obst[jz * nx + jx]) { hits++; break; }
    }
  }
  return hits / ENCLOSURE_RAYS;
}

// celle camminabili raggiungibili a piedi dalla cella sk (flood fill)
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
//   detail: 0 = superfici lisce, 1 = alta densità di dettagli (varianza normali)
// =====================================================================
// Calcola il dettaglio grezzo nell'intorno di (x, z) combinando:
//  - densità di superfici/oggetti presenti nel raggio (rispetto alla mediana del modello)
//  - dispersione sferica complessiva delle normali nell'intorno (intra-cella + inter-cella)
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
//  FEATURE GLOBALI E SELEZIONE AUTOMATICA DI 2-4 ANCORE SPAZIALI
//  Sceglie punti camminabili ben distanziati e percettivamente distinti
//  (luce, calore, saturazione, apertura, dettaglio), in modo deterministico.
// =====================================================================
function describeZone(f) {
  const light = f.bright > 0.62 ? 'luminosa' : f.bright < 0.38 ? 'in ombra' : 'raccolta';
  const temp = f.warm > 0.6 ? 'calda' : f.warm < 0.4 ? 'fredda' : (f.detail > 0.55 ? 'ricca di dettagli' : 'aperta');
  return `Zona ${light} e ${temp}`;
}

function moodDistance(a, b) {
  return Math.hypot(
    (a.bright - b.bright) * 1.2,
    (a.warm - b.warm) * 1.1,
    (a.sat - b.sat) * 0.9,
    (a.detail - b.detail) * 1.0,
    (a.open - b.open) * 0.8,
  );
}

function extractSpaceAndAnchors({ grid, dist, eye, roomH, width, depth, walkArea, volume, diag, startX, startZ }) {
  const { cell, x0, z0, nx, nz, walk } = grid;
  const startK = Math.floor((startZ - z0) / cell) * nx + Math.floor((startX - x0) / cell);
  const reach = reachableFrom(walk, nx, nz, startK);
  const walkIndices = [];
  for (let k = 0; k < nx * nz; k++) if (walk[k]) walkIndices.push(k);

  // Sottocampiona al massimo ~260 celle camminabili in modo uniforme e deterministico
  const stride = Math.max(1, Math.floor(walkIndices.length / 260));
  const sampleRadius = clamp(diag * 0.18, 2.0, 4.5);

  // Calibra i percentili 5%-95% del dettaglio grezzo sul modello (come lightLo/lightHi per la luce)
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

  // Fallback se la maschera walk fosse quasi vuota
  if (!candidates.length) {
    const fallbackMood = moodAt(grid, startX, startZ, 3);
    candidates.push({ x: startX, z: startZ, clearance: 1, reachable: true, enclosed: 1, features: fallbackMood });
  }

  // Medie globali dello spazio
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

  // ---- VINCOLO DI POSIZIONE DELLE SORGENTI ----
  // Una sorgente può stare solo in una cella:
  //  1. raggiungibile a piedi dal punto di partenza
  //  2. dentro la stanza (circondata da pareti, vedi enclosure)
  //  3. ad almeno minClear metri da muri e mobili
  // Se il modello è strano e nessuna cella passa tutti i controlli, i vincoli si allentano un passo alla volta.
  const inside = candidates.filter(c => c.reachable && c.enclosed >= ENCLOSED_MIN);
  const ref = inside.length ? inside : candidates.filter(c => c.reachable);
  // misure della parte "interna" (non del bounding box, che può includere pavimento esterno)
  let ixMin = Infinity, ixMax = -Infinity, izMin = Infinity, izMax = -Infinity;
  for (const c of (ref.length ? ref : candidates)) {
    ixMin = Math.min(ixMin, c.x); ixMax = Math.max(ixMax, c.x);
    izMin = Math.min(izMin, c.z); izMax = Math.max(izMax, c.z);
  }
  const roomW = ixMax - ixMin + cell, roomD = izMax - izMin + cell;
  const roomDiag = Math.max(cell * 2, Math.hypot(roomW, roomD));
  const insideArea = walkArea * (ref.length / Math.max(1, candidates.length));
  const minClear = 0.45;   // metri da muri e mobili (come prima)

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

  // Numero target di ancore (2-4) proporzionale alla superficie interna camminabile
  const targetCount = insideArea < 20 || roomDiag < 8 ? 2 : insideArea < 70 ? 3 : 4;
  const minSep = Math.max(Math.min(2.0, roomDiag * 0.3), roomDiag * 0.18);
  const selected = [];

  // Ancora 1: punto con maggiore carattere locale, preferibilmente non coincidente col punto di partenza
  let first = pool[0], bestFirst = -Infinity;
  for (const c of pool) {
    const dStart = Math.hypot(c.x - startX, c.z - startZ) / Math.max(1, roomDiag);
    const contrast = moodDistance(c.features, avg);
    const score = contrast * 0.65 + Math.min(dStart, 0.6) * 0.55 + Math.min(c.clearance, 1.5) * 0.08;
    if (score > bestFirst) { bestFirst = score; first = c; }
  }
  selected.push(first);

  // Ancore 2..N: farthest-point sampling combinato (distanza spaziale + contrasto atmosferico)
  while (selected.length < targetCount && pool.length > selected.length) {
    let best = null, bestScore = -Infinity, bestMinD = 0;
    for (const c of pool) {
      let minD = Infinity, minF = Infinity;
      for (const s of selected) {
        const d = Math.hypot(c.x - s.x, c.z - s.z);
        if (d < minD) minD = d;
        const fd = moodDistance(c.features, s.features);
        if (fd < minF) minF = fd;
      }
      if (minD < 0.25) continue;
      const spatialNorm = minD / Math.max(1, roomDiag);
      const score = spatialNorm * 0.72 + minF * 0.28 + Math.min(c.clearance, 1.5) * 0.04;
      if (score > bestScore) { bestScore = score; best = c; bestMinD = minD; }
    }
    if (!best) break;
    if (selected.length >= 2 && bestMinD < minSep) break;
    selected.push(best);
  }

  // Calcola raggio d'azione proporzionato alla distanza verso l'ancora vicina
  const anchors = selected.map((a, idx) => {
    let nearest = roomDiag * 0.5;
    for (let j = 0; j < selected.length; j++) {
      if (j === idx) continue;
      const d = Math.hypot(a.x - selected[j].x, a.z - selected[j].z);
      if (d < nearest) nearest = d;
    }
    // raggio d'azione proporzionato alla stanza: in una stanza piccola non deve "sentirsi" da fuori
    const radius = clamp(nearest * 0.72, Math.min(3.2, Math.max(2.0, roomDiag * 0.45)), Math.max(4.5, roomDiag * 0.42));
    return {
      id: `a${idx + 1}`,
      title: describeZone(a.features),
      pos: [+a.x.toFixed(2), +eye.toFixed(2), +a.z.toFixed(2)],
      radius: +radius.toFixed(2),
      inside: +a.enclosed.toFixed(2),
      features: {
        bright: +a.features.bright.toFixed(3),
        warm: +a.features.warm.toFixed(3),
        sat: +a.features.sat.toFixed(3),
        open: +a.features.open.toFixed(3),
        detail: +a.features.detail.toFixed(3),
      },
    };
  });

  return { spaceFeatures, anchors };
}
