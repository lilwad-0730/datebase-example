// 首屏裝飾：2D canvas 粒子球。離開畫面、分頁隱藏或使用者暫停時停止繪製。
export function createSphere(win, canvas, { still = false } = {}) {
  const context = canvas.getContext?.('2d');
  if (!context) return { active: false, toggle: () => true, destroy() {} };
  const count = (win.innerWidth < 640 ? 1100 : 3200);
  // 費波那契球面分布，另加少量環帶粒子
  const points = Array.from({ length: count }, (_, i) => {
    const ring = i % 5 === 0;
    const y = ring ? (Math.random() - 0.5) * 0.16 : 1 - (2 * (i + 0.5)) / count;
    const radius = Math.sqrt(Math.max(0, 1 - y * y)) * (ring ? 1.08 + Math.random() * 0.22 : 1);
    const angle = i * 2.399963;
    return [Math.cos(angle) * radius, y, Math.sin(angle) * radius, ring];
  });
  let width = 0;
  let height = 0;
  let frame = 0;
  let visible = true;
  let paused = false;
  let destroyed = false;
  let angle = 0.6;
  let last = 0;
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const born = win.performance.now();

  function draw(time) {
    const grow = still ? 1 : 1 - Math.pow(1 - Math.min(1, (time - born) / 1400), 3);
    pointer.x += (pointer.tx - pointer.x) * 0.05;
    pointer.y += (pointer.ty - pointer.y) * 0.05;
    context.clearRect(0, 0, width, height);
    const narrow = width < 640;
    const cx = width * (narrow ? 0.82 : 0.72);
    const cy = height * (narrow ? 0.36 : 0.52);
    const r = Math.min(width * (narrow ? 0.36 : 0.26), height * 0.46) * (0.4 + grow * 0.6);
    const spin = angle + pointer.x * 0.6;
    const tilt = 0.38 + pointer.y * 0.35;
    const [sa, ca, st, ct] = [Math.sin(spin), Math.cos(spin), Math.sin(tilt), Math.cos(tilt)];
    for (const [x, y, z, ring] of points) {
      const rx = x * ca + z * sa;
      const rz = z * ca - x * sa;
      const ry = y * ct - rz * st;
      const depth = rz * ct + y * st; // -1（遠）到 1（近）
      const light = Math.max(0, (depth + 1) / 2);
      context.globalAlpha = (0.12 + light * 0.88) * grow;
      context.fillStyle = ring ? '#ff9f0a' : light > 0.75 ? '#fff3b0' : '#ffd60a';
      const size = 0.9 + light * (ring ? 2.4 : 1.9);
      context.fillRect(cx + rx * r * (1 + depth * 0.12), cy + ry * r * (1 + depth * 0.12), size, size);
    }
    context.globalAlpha = 1;
  }

  function tick(time) {
    frame = 0;
    if (destroyed || paused || !visible || win.document.hidden) return;
    angle += Math.min(50, time - (last || time)) * 0.00022;
    last = time;
    draw(time);
    frame = win.requestAnimationFrame(tick);
  }
  const wake = () => { last = 0; if (!still && !frame && !destroyed) frame = win.requestAnimationFrame(tick); };

  function resize() {
    const box = canvas.getBoundingClientRect();
    const ratio = Math.min(win.devicePixelRatio || 1, 1.5);
    width = box.width;
    height = box.height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(still ? born : win.performance.now());
    wake();
  }
  const onPointer = (e) => {
    pointer.tx = e.clientX / win.innerWidth - 0.5;
    pointer.ty = e.clientY / win.innerHeight - 0.5;
  };
  const sizes = new win.ResizeObserver(resize);
  sizes.observe(canvas);
  const sight = new win.IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake(); });
  sight.observe(canvas);
  win.addEventListener('pointermove', onPointer, { passive: true });
  win.document.addEventListener('visibilitychange', wake);
  resize();

  return {
    active: true,
    toggle() { paused = !paused; if (!paused) wake(); return paused; },
    destroy() {
      destroyed = true;
      win.cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
      win.removeEventListener('pointermove', onPointer);
      win.document.removeEventListener('visibilitychange', wake);
    },
  };
}
