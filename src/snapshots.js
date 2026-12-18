// =====================================================================
//  VIEW OF THE SPACE FOR THE SERVER (image -> music)
//  Renders the point cloud off screen from the starting point and sends it
//  to the server, where Qwen2.5-VL "reads" it together with the user's memory.
// =====================================================================
import * as THREE from 'three';

const GLOBAL_W = 336, GLOBAL_H = 224;

function makeCamera(aspect) {
  const cam = new THREE.PerspectiveCamera(80, aspect, 0.05, 300);
  cam.rotation.order = 'YXZ';
  return cam;
}

function renderToCanvas(renderer, scene, target, cam, ctx2d, dx, dy) {
  const { width: w, height: h } = target;
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, cam);
  const px = new Uint8Array(w * h * 4);
  renderer.readRenderTargetPixels(target, 0, 0, w, h, px);
  // WebGL reads from the bottom: flip the rows
  const img = ctx2d.createImageData(w, h);
  const row = w * 4;
  for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  ctx2d.putImageData(img, dx, dy);
}

/**
 * @returns {{ global: string, anchors: Record<string, string> }} the overview as
 *   JPEG (data URL); anchors stays empty (the server no longer uses the anchor views)
 */
export function captureViews({ renderer, scene, material, world, eyeY, hide = [] }) {
  const u = material.uniforms;
  const saved = {
    size: u.uSize.value, min: u.uMinSize.value, max: u.uMaxSize.value, fog: u.uFogAmt.value,
    motion: u.uMotion?.value ?? 0,
    focus: u.uFocusAmt?.value ?? 0,
  };
  const visible = hide.map(o => o.visible);
  const prevTarget = renderer.getRenderTarget();
  const screenH = renderer.domElement.height || 1;
  const setDotScale = h => {
    const k = (h / screenH) * 1.25;      // dots in proportion to the resolution of the view
    u.uSize.value = saved.size * k;
    u.uMinSize.value = Math.max(1, saved.min * k);
    u.uMaxSize.value = Math.max(3, saved.max * k);
  };

  const out = { global: null, anchors: {} };
  const globalRT = new THREE.WebGLRenderTarget(GLOBAL_W, GLOBAL_H);
  try {
    hide.forEach(o => { o.visible = false; });
    if (u.uMotion) u.uMotion.value = 0;           // dots still in the pictures for the server
    if (u.uFocusAmt) u.uFocusAmt.value = 0;       // and no focus: the whole scene the same
    u.uFogAmt.value = Math.min(saved.fog, 0.5);   // less fog: the model must see the colours

    // Overview: from the starting point, towards the longest view
    // (the server uses only this view; skipping the 4×N anchor views saves seconds of GPU and upload).
    const cv = document.createElement('canvas');
    cv.width = GLOBAL_W; cv.height = GLOBAL_H;
    const g = cv.getContext('2d');
    const cam = makeCamera(GLOBAL_W / GLOBAL_H);
    cam.position.set(world.start.x, eyeY, world.start.z);
    cam.rotation.set(-0.05, world.start.yaw, 0);
    cam.updateMatrixWorld(true);
    setDotScale(GLOBAL_H);
    renderToCanvas(renderer, scene, globalRT, cam, g, 0, 0);
    out.global = cv.toDataURL('image/jpeg', 0.78);
  } finally {
    renderer.setRenderTarget(prevTarget);
    globalRT.dispose();
    u.uSize.value = saved.size;
    u.uMinSize.value = saved.min;
    u.uMaxSize.value = saved.max;
    u.uFogAmt.value = saved.fog;
    if (u.uMotion) u.uMotion.value = saved.motion;
    if (u.uFocusAmt) u.uFocusAmt.value = saved.focus;
    hide.forEach((o, i) => { o.visible = visible[i]; });
  }
  return out;
}
