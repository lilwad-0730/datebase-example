// Motion mini（WAAPI）短暫回饋。第一次使用才下載；任何失敗都保持元素原樣。
import { prefersReducedMotion } from './capability.js';

const LATE_MS = 150; // 模組太晚載到就略過，避免已顯示的內容閃一下

export function createMotion({
  win = globalThis,
  load = () => import('./vendor/motion-mini.js'),
  now = () => Date.now(),
} = {}) {
  let module;
  const running = new Set();
  const media = (() => { try { return win.matchMedia?.('(prefers-reduced-motion: reduce)'); } catch { return null; } })();
  const stopAll = () => { for (const item of [...running]) item.stop(); };
  const onChange = (e) => { if (e.matches) stopAll(); };
  media?.addEventListener?.('change', onChange);

  async function run(el, keyframes, options) {
    try {
      if (!el?.style || prefersReducedMotion(win) || win.document?.hidden) return false;
      const started = now();
      module ??= load();
      const { animate } = await module;
      if (now() - started > LATE_MS || prefersReducedMotion(win) || el.isConnected === false) return false;
      // 同一元素重播前先結束舊動畫，避免把中間值當成原始樣式
      for (const item of [...running]) if (item.el === el) item.stop();
      const original = Object.keys(keyframes).map((k) => [k, el.style[k]]);
      const controls = animate(el, keyframes, options);
      let done = false;
      let guard;
      const item = { el, stop() {
        if (done) return;
        done = true;
        clearTimeout(guard);
        running.delete(item);
        try { controls.cancel(); } catch { /* 已結束 */ }
        for (const [k, v] of original) el.style[k] = v;
      } };
      running.add(item);
      // 保險：分頁未繪製時動畫可能停在起點，時間到一律還原
      guard = setTimeout(item.stop, ((options.duration ?? 0.3) + (options.delay ?? 0)) * 1000 + 200);
      controls.finished.then(item.stop, item.stop);
      return true;
    } catch { return false; }
  }

  return {
    enter(target) {
      let list = [];
      try { list = !target ? [] : target.style ? [target] : Array.from(target); } catch { /* 忽略 */ }
      return Promise.all(list.map((el, i) => run(
        el,
        { opacity: [0.2, 1], transform: ['translateY(36px)', 'translateY(0px)'] },
        { duration: 0.25, delay: Math.min(i, 5) * 0.09, ease: 'cubic-bezier(.2, 1.35, .4, 1)' },
      )));
    },
    feedback(el, kind) {
      return kind === 'error'
        ? run(el, { transform: ['translateX(0px)', 'translateX(-6px)', 'translateX(5px)', 'translateX(-3px)', 'translateX(0px)'] }, { duration: 0.28 })
        : run(el, { transform: ['scale(0.97)', 'scale(1.015)', 'scale(1)'] }, { duration: 0.24 });
    },
    stopAll,
    destroy() { stopAll(); media?.removeEventListener?.('change', onChange); },
  };
}
