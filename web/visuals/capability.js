// 能力判斷（純函式，可在 Node 測試）。不確定時偏向靜態替代。
export function prefersReducedMotion(win = globalThis) {
  try { return !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches; }
  catch { return true; }
}

export function lowPowerHint(nav = globalThis.navigator) {
  if (!nav) return false;
  // deviceMemory 與 saveData 並非所有瀏覽器支援；缺值不視為低效能。
  return nav.connection?.saveData === true
    || (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2)
    || (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 2);
}

export function createProbeContext(doc = globalThis.document) {
  try {
    const gl = doc.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext(); // 立即釋放探測用 context
    return true;
  } catch { return false; }
}

/** 回傳 null 代表可嘗試 3D，否則回傳原因代碼。 */
export function blockReason({ win = globalThis, nav = win.navigator, probe = createProbeContext } = {}) {
  if (prefersReducedMotion(win)) return 'reduced-motion';
  if (lowPowerHint(nav)) return 'low-power';
  if (!probe(win.document)) return 'no-webgl2';
  return null;
}
