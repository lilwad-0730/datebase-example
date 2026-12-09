// 唯一對外入口。不靜態匯入 Motion 或 Three.js；所有方法失敗時靜默降級。
import { createMotion } from './motion.js';
import { mountRoomPreview } from './room-preview.js';
import { mountSchedule } from './schedule.js';

export function initVisuals(options = {}) {
  const motion = createMotion(options);
  const views = new Map();
  // 頁面裝飾與動畫層；僅在實際頁面（有 .masthead）啟用，失敗不影響其他功能
  let effects;
  let closed = false;
  if (globalThis.document?.querySelector?.('.masthead')) {
    import('./fx.js').then(({ startEffects }) => { if (!closed) effects = startEffects(); }).catch(() => {});
  }
  return {
    enter(target) { return motion.enter(target).catch(() => []); },
    feedback(element, kind = 'success') { return motion.feedback(element, kind); },
    mountRoomPreview(container, room) {
      try {
        if (!container) return { destroy() {} };
        views.get(container)?.destroy();
        const view = mountRoomPreview(container, room, options);
        const handle = { element: view.element, destroy() {
          view.destroy();
          if (views.get(container) === handle) views.delete(container);
        } };
        views.set(container, handle);
        return handle;
      } catch { return { destroy() {} }; }
    },
    mountSchedule(container, scheduleOptions) {
      try {
        if (!container) return null;
        views.get(container)?.destroy();
        const view = mountSchedule(container, scheduleOptions);
        const handle = { ...view, destroy() {
          view.destroy();
          if (views.get(container) === handle) views.delete(container);
        } };
        views.set(container, handle);
        return handle;
      } catch { return null; } // null：呼叫端保留原本的查詢清單
    },
    destroy() {
      motion.destroy();
      closed = true;
      effects?.destroy();
      for (const view of [...views.values()]) view.destroy();
    },
  };
}
