// =====================================================================
//  DETTAGLIO PER LA MESSA A FUOCO
//  Quando una zona va a fuoco, si prendono di nuovo i punti dalla mesh originale,
//  ma solo dentro quella zona e molto più fitti (pochi millimetri l'uno dall'altro).
//  Così l'oggetto guardato mostra davvero la texture, invece di pallini più grossi.
// =====================================================================

import * as THREE from 'three';

export const DETAIL = {
  SPACING: 0.006,        // distanza voluta tra i punti fitti (m)
  MAX_POINTS: 300000,    // tetto per una singola zona
  MAX_TEXTURES: 2,       // texture decodificate tenute in memoria (le altre si rileggono se servono)
  CHUNK: 40000,          // triangoli esaminati prima di lasciare respirare la pagina
};

const nextFrame = () => new Promise(r => setTimeout(r, 0));

export function createDetailSampler(root, { scale = 1, skip = null } = {}) {
  const meshes = [];
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const matName = Array.isArray(o.material) ? '' : (o.material?.name || '');
    if (skip && (skip.test(o.name) || skip.test(matName))) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const box = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
    box.min.multiplyScalar(scale); box.max.multiplyScalar(scale);
    meshes.push({ mesh: o, box });
  });

  // texture decodificate, le più recenti in fondo
  const texCache = new Map();
  function readTexture(tex) {
    if (!tex || !tex.image) return null;
    if (texCache.has(tex.uuid)) {
      const t = texCache.get(tex.uuid);
      texCache.delete(tex.uuid); texCache.set(tex.uuid, t);
      return t;
    }
    const img = tex.image;
    const w = img.width || img.naturalWidth || 0, h = img.height || img.naturalHeight || 0;
    if (!w || !h) return null;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const t = { data: ctx.getImageData(0, 0, w, h).data, w, h };
    cv.width = cv.height = 0;                 // libera subito la memoria della tela
    texCache.set(tex.uuid, t);
    return t;
  }
  function trimCache() {
    while (texCache.size > DETAIL.MAX_TEXTURES) texCache.delete(texCache.keys().next().value);
  }

  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), cr = new THREE.Vector3();

  // region: { c:[x,y,z], h:[hx,hy,hz], r, soft }  (riquadro arrotondato, come nello shader)
  async function sample(region, isCancelled) {
    const pad = region.r + region.soft;
    const zone = new THREE.Box3(
      new THREE.Vector3(region.c[0] - region.h[0] - pad, region.c[1] - region.h[1] - pad, region.c[2] - region.h[2] - pad),
      new THREE.Vector3(region.c[0] + region.h[0] + pad, region.c[1] + region.h[1] + pad, region.c[2] + region.h[2] + pad),
    );
    const inZone = (x, y, z) => {
      const dx = Math.max(Math.abs(x - region.c[0]) - region.h[0], 0);
      const dy = Math.max(Math.abs(y - region.c[1]) - region.h[1], 0);
      const dz = Math.max(Math.abs(z - region.c[2]) - region.h[2], 0);
      return Math.hypot(dx, dy, dz) - region.r < region.soft;
    };

    // 1. i triangoli che toccano la zona (in coordinate del mondo, già in scala)
    const picked = [];       // { m, a, b, c, area }
    let totalArea = 0, seen = 0;
    for (const entry of meshes) {
      if (!entry.box.intersectsBox(zone)) continue;
      const { mesh } = entry;
      const g = mesh.geometry, p = g.attributes.position, idx = g.index;
      const n = idx ? idx.count : p.count;
      const mw = mesh.matrixWorld;
      for (let i = 0; i < n; i += 3) {
        const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
        va.fromBufferAttribute(p, ia).applyMatrix4(mw).multiplyScalar(scale);
        vb.fromBufferAttribute(p, ib).applyMatrix4(mw).multiplyScalar(scale);
        vc.fromBufferAttribute(p, ic).applyMatrix4(mw).multiplyScalar(scale);
        if (Math.max(va.x, vb.x, vc.x) < zone.min.x || Math.min(va.x, vb.x, vc.x) > zone.max.x
          || Math.max(va.y, vb.y, vc.y) < zone.min.y || Math.min(va.y, vb.y, vc.y) > zone.max.y
          || Math.max(va.z, vb.z, vc.z) < zone.min.z || Math.min(va.z, vb.z, vc.z) > zone.max.z) {
          if (++seen % DETAIL.CHUNK === 0) { await nextFrame(); if (isCancelled()) return null; }
          continue;
        }
        const area = cr.crossVectors(e1.subVectors(vb, va), e2.subVectors(vc, va)).length() / 2;
        if (area > 0) { picked.push({ entry, ia, ib, ic, area }); totalArea += area; }
        if (++seen % DETAIL.CHUNK === 0) { await nextFrame(); if (isCancelled()) return null; }
      }
    }
    if (!picked.length || totalArea <= 0) return null;

    // texture che servono a questa zona: si leggono una volta sola, prima di campionare
    const texFor = new Map();
    for (const t of picked) {
      const mesh = t.entry.mesh;
      if (texFor.has(mesh)) continue;
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      texFor.set(mesh, mat?.map && mesh.geometry.attributes.uv ? readTexture(mat.map) : null);
    }
    await nextFrame();
    if (isCancelled()) return null;

    // 2. quanti punti: la superficie toccata, alla distanza voluta (con un tetto)
    const want = Math.min(DETAIL.MAX_POINTS, Math.ceil(totalArea / (DETAIL.SPACING * DETAIL.SPACING)));
    const pos = new Float32Array(want * 3), col = new Float32Array(want * 3), nor = new Float32Array(want * 3);
    const cum = new Float64Array(picked.length);
    let acc = 0;
    for (let i = 0; i < picked.length; i++) { acc += picked[i].area; cum[i] = acc; }

    const uvA = new THREE.Vector2(), uvB = new THREE.Vector2(), uvC = new THREE.Vector2();
    const nrm = new THREE.Vector3();
    const tmpC = new THREE.Color();
    let k = 0;
    for (let s = 0; s < want; s++) {
      // triangolo scelto in proporzione all'area
      const r = Math.random() * acc;
      let lo = 0, hi = picked.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
      const t = picked[lo];
      const mesh = t.entry.mesh, g = mesh.geometry, mw = mesh.matrixWorld;
      va.fromBufferAttribute(g.attributes.position, t.ia).applyMatrix4(mw).multiplyScalar(scale);
      vb.fromBufferAttribute(g.attributes.position, t.ib).applyMatrix4(mw).multiplyScalar(scale);
      vc.fromBufferAttribute(g.attributes.position, t.ic).applyMatrix4(mw).multiplyScalar(scale);
      let u = Math.random(), v = Math.random();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const w0 = 1 - u - v;
      const x = va.x * w0 + vb.x * u + vc.x * v, y = va.y * w0 + vb.y * u + vc.y * v, z = va.z * w0 + vb.z * u + vc.z * v;
      if (!inZone(x, y, z)) continue;
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      nrm.crossVectors(e1.subVectors(vb, va), e2.subVectors(vc, va)).normalize();
      nor[k * 3] = nrm.x; nor[k * 3 + 1] = nrm.y; nor[k * 3 + 2] = nrm.z;

      // colore: texture, poi colori dei vertici, poi colore del materiale (come in meshToPoints)
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const tex = texFor.get(mesh);
      if (tex) {
        uvA.fromBufferAttribute(g.attributes.uv, t.ia); uvB.fromBufferAttribute(g.attributes.uv, t.ib); uvC.fromBufferAttribute(g.attributes.uv, t.ic);
        const tu = uvA.x * w0 + uvB.x * u + uvC.x * v, tv = uvA.y * w0 + uvB.y * u + uvC.y * v;
        const uu = ((tu % 1) + 1) % 1, vv = ((tv % 1) + 1) % 1;
        const px = Math.min(tex.w - 1, Math.floor(uu * tex.w)), py = Math.min(tex.h - 1, Math.floor(vv * tex.h));
        const o = (py * tex.w + px) * 4;
        col[k * 3] = tex.data[o] / 255; col[k * 3 + 1] = tex.data[o + 1] / 255; col[k * 3 + 2] = tex.data[o + 2] / 255;
      } else if (g.attributes.color) {
        const ca = g.attributes.color;
        for (let ch = 0; ch < 3; ch++) {
          const get = ch === 0 ? 'getX' : ch === 1 ? 'getY' : 'getZ';
          col[k * 3 + ch] = ca[get](t.ia) * w0 + ca[get](t.ib) * u + ca[get](t.ic) * v;
        }
      } else {
        tmpC.copy(mat?.color || new THREE.Color(0.7, 0.7, 0.7));
        col[k * 3] = tmpC.r; col[k * 3 + 1] = tmpC.g; col[k * 3 + 2] = tmpC.b;
      }
      k++;
      if (s % 50000 === 49999) { await nextFrame(); if (isCancelled()) return null; }
    }
    trimCache();
    if (!k) return null;
    return {
      pos: pos.subarray(0, k * 3), col: col.subarray(0, k * 3), nor: nor.subarray(0, k * 3),
      count: k, spacing: Math.sqrt(totalArea / want),
    };
  }

  return { sample, dispose() { texCache.clear(); } };
}
