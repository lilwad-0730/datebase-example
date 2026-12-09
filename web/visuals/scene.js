// Three.js 教室示意。只在需要時繪製（沒有持續動畫迴圈）。
import * as THREE from './vendor/three.js';
import { seatLayout, equipmentFlags } from './layout.js';

const SLOW_FRAME_MS = 100;
const INTRO_MS = 1300;

export function createScene(stage, room, { onFail }) {
  const doc = stage.ownerDocument;
  const win = doc.defaultView;
  const canvas = doc.createElement('canvas');
  canvas.className = 'rv-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `${room.name} 3D 概念示意，內容與上方文字資訊相同。`);

  const resources = [];
  const keep = (x) => { resources.push(x); return x; };
  let renderer, observer, frame = 0, disposed = false;

  function lost(event) { event.preventDefault(); onFail('lost'); }
  function dispose() {
    if (disposed) return;
    disposed = true;
    win.cancelAnimationFrame(frame);
    observer?.disconnect();
    canvas.removeEventListener('webglcontextlost', lost);
    for (const r of resources) r.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    canvas.remove();
  }

  try {
    renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true,
    });
    renderer.setPixelRatio(Math.min(win.devicePixelRatio || 1, 1.5));
    canvas.addEventListener('webglcontextlost', lost);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x121214);
    const camera = new THREE.PerspectiveCamera(40, 1.6, 0.1, 100);
    const world = new THREE.Group();
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(3, 8, 5);
    scene.add(world, new THREE.HemisphereLight(0xffffff, 0x4a4a55, 2.2), sun);

    const unit = keep(new THREE.BoxGeometry(1, 1, 1));
    const material = (color) => keep(new THREE.MeshLambertMaterial({ color }));
    const box = (mat, [sx, sy, sz], [x, y, z]) => {
      const m = new THREE.Mesh(unit, mat);
      m.scale.set(sx, sy, sz);
      m.position.set(x, y, z);
      world.add(m);
    };
    const wall = material(0x4b4b55);
    box(material(0x26262b), [10, 0.2, 8], [0, -0.1, 0]);
    box(wall, [10, 1.8, 0.15], [0, 0.9, -4]);
    box(wall, [0.15, 1.8, 8], [-5, 0.9, 0]);
    const flags = equipmentFlags(room.equipment);
    if (flags.screen) box(material(0x8fd3ff), [3.4, 1.2, 0.1], [0, 1.05, -3.86]);
    if (flags.whiteboard) box(material(0xffffff), [0.1, 1, 3.2], [-4.87, 1, 0]);

    const { seats, columns, rows } = seatLayout(room.capacity);
    let placeSeats; // 進場時座位逐一落下
    if (seats.length) {
      const sw = Math.min(0.6, 5.6 / columns);
      const sd = Math.min(0.5, 3.6 / rows);
      const mesh = keep(new THREE.InstancedMesh(unit, material(0xffd60a), seats.length * 2));
      const m = new THREE.Matrix4();
      placeSeats = (progress) => {
        seats.forEach((s, i) => {
          const x = s.x * 3.9;
          const z = 0.6 + s.z * 2.5;
          const t = Math.max(0, Math.min(1, progress * 1.6 - (i / seats.length) * 0.6));
          const lift = (1 - t) ** 3 * 3;
          mesh.setMatrixAt(i * 2, m.makeScale(sw * t, 0.15 * t, sd * t).setPosition(x, 0.35 + lift, z));
          mesh.setMatrixAt(i * 2 + 1, m.makeScale(sw * t, 0.5 * t, 0.1 * t).setPosition(x, 0.6 + lift, z + sd / 2));
        });
        mesh.instanceMatrix.needsUpdate = true;
      };
      placeSeats(1);
      mesh.frustumCulled = false;
      world.add(mesh);
    }

    let angle = 0.45;
    let introStart = win.performance.now();
    let slowCount = 0;
    let frames = 0;
    let lastMs = 0;
    const render = () => {
      frame = 0;
      if (disposed) return;
      try {
        // 進場運鏡以時間計算，結束後回到只在需要時繪製
        const progress = introStart === null ? 1 : Math.min(1, (win.performance.now() - introStart) / INTRO_MS);
        const eased = 1 - (1 - progress) ** 3;
        placeSeats?.(progress);
        const view = angle - (1 - eased) * 0.85;
        const distance = 14 * Math.max(1, 1.5 / camera.aspect) * (1 + (1 - eased) * 0.5);
        camera.position.set(Math.sin(view) * distance * 0.75, distance * 0.62, Math.cos(view) * distance * 0.75);
        camera.lookAt(0, 0, 0);
        const start = win.performance.now();
        renderer.render(scene, camera);
        lastMs = win.performance.now() - start;
        // 第一幀含 shader 編譯，不列入；連續兩幀過慢才降級（只量主執行緒時間）
        if (frames++ > 0) slowCount = lastMs > SLOW_FRAME_MS ? slowCount + 1 : 0;
        if (slowCount >= 2) onFail('slow');
        else if (progress < 1) request();
        else introStart = null;
      } catch { onFail('failed'); }
    };
    const request = () => { if (!frame && !disposed) frame = win.requestAnimationFrame(render); };
    const rotate = (delta) => {
      angle = Math.max(-0.4, Math.min(1.3, angle + delta)); // 限制角度，避免牆面擋住教室
      request();
    };

    let dragX = null;
    canvas.addEventListener('pointerdown', (e) => { dragX = e.clientX; canvas.setPointerCapture?.(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => {
      if (dragX === null) return;
      rotate((dragX - e.clientX) * 0.008);
      dragX = e.clientX;
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { dragX = null; });

    const resize = () => {
      const width = stage.clientWidth || 320;
      renderer.setSize(width, Math.round(width * 0.625), false);
      camera.aspect = 1.6;
      camera.updateProjectionMatrix();
      request();
    };
    stage.append(canvas);
    observer = new win.ResizeObserver(resize);
    observer.observe(stage);
    resize();

    return {
      rotate,
      dispose,
      info: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, frames, lastMs }),
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
