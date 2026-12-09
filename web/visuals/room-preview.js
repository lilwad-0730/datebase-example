// 靜態資訊卡永遠存在；3D 是按下按鈕後才載入的附加示意。
import { blockReason } from './capability.js';
import { normalizeRoom, seatLayout, equipmentFlags, MAX_SEATS } from './layout.js';

export const MESSAGES = {
  idle: '3D 示意為選用功能，按下按鈕才會載入。',
  loading: '正在載入 3D 示意…',
  ready: '3D 示意已顯示。可左右拖曳或用按鈕旋轉。',
  'reduced-motion': '你的裝置已開啟「減少動態效果」，改顯示靜態配置圖。',
  'low-power': '為節省效能或流量，改顯示靜態配置圖。',
  'no-webgl2': '此裝置或瀏覽器無法順暢使用 3D（WebGL 2），改顯示靜態配置圖。',
  slow: '3D 繪製速度過慢，已改回靜態配置圖。',
  lost: '3D 畫面中斷，已改回靜態配置圖。',
  failed: '3D 示意載入失敗，已改回靜態配置圖。重新整理頁面可再試。',
  closed: '已關閉 3D 示意。',
};

const LOAD_TIMEOUT_MS = 10000;

function make(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // 資料一律以文字寫入
  return node;
}

function staticPlan(doc, room) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  const add = (tag, attrs) => {
    const n = doc.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.append(n);
  };
  const { seats, columns, rows } = seatLayout(room.capacity);
  const flags = equipmentFlags(room.equipment);
  svg.setAttribute('viewBox', '0 0 320 200');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${room.name}平面示意圖，非實際尺寸。上方為前方。`);
  svg.setAttribute('class', 'rv-plan');
  add('rect', { x: 2, y: 2, width: 316, height: 196, rx: 8, class: 'rv-floor' });
  if (flags.screen) add('rect', { x: 110, y: 10, width: 100, height: 7, class: 'rv-screen' });
  if (flags.whiteboard) add('rect', { x: 10, y: 55, width: 7, height: 90, class: 'rv-board' });
  const w = Math.min(18, 200 / Math.max(columns, 1));
  const h = Math.min(14, 100 / Math.max(rows, 1));
  for (const s of seats) {
    add('rect', { x: 160 + s.x * 125 - w / 2, y: 112 + s.z * 66 - h / 2, width: w, height: h, rx: 3, class: 'rv-seat' });
  }
  return svg;
}

export function mountRoomPreview(container, data, {
  win = globalThis,
  check = () => blockReason({ win }),
  loadScene = () => import('./scene.js'),
  timeoutMs = LOAD_TIMEOUT_MS,
} = {}) {
  const doc = container.ownerDocument;
  const room = normalizeRoom(data);
  const root = make(doc, 'section', 'rv-card');
  root.setAttribute('aria-label', `${room.name}教室示意`);

  const info = make(doc, 'dl', 'rv-info');
  for (const [label, value] of [
    ['位置', room.location || '未提供'],
    ['容納人數', room.capacity ? `${room.capacity} 人` : '未提供'],
    ['設備', room.equipment.join('、') || '未提供'],
  ]) info.append(make(doc, 'dt', '', label), make(doc, 'dd', '', value));

  const stage = make(doc, 'div', 'rv-stage');
  const plan = staticPlan(doc, room);
  stage.append(plan);
  const seatNote = room.capacity > MAX_SEATS ? `座位僅繪出 ${MAX_SEATS} 個。` : '';
  const note = make(doc, 'p', 'rv-note', `空間配置概念示意，非實際尺寸或設備位置。${seatNote}`);
  const status = make(doc, 'p', 'rv-status');
  status.setAttribute('role', 'status');

  let scene = null;
  let pending = false;
  let generation = 0; // 用來作廢過期的非同步載入
  let destroyed = false;

  const controls = make(doc, 'div', 'rv-controls');
  const button = (label, onClick) => {
    const b = make(doc, 'button', 'rv-button', label);
    b.type = 'button'; // 放在表單內也不會送出
    b.addEventListener('click', onClick);
    controls.append(b);
    return b;
  };
  const toggle = button('顯示 3D 示意', () => { if (scene || pending) stop('closed'); else start(); });
  const left = button('向左旋轉', () => scene?.rotate(-Math.PI / 8));
  const right = button('向右旋轉', () => scene?.rotate(Math.PI / 8));

  root.append(make(doc, 'h3', 'rv-title', room.name), info, stage, controls, status, note);
  container.replaceChildren(root);

  function setState(state) {
    root.setAttribute('data-state', state);
    status.textContent = MESSAGES[state];
    left.hidden = right.hidden = state !== 'ready';
    toggle.textContent = state === 'ready' ? '關閉 3D 示意' : state === 'loading' ? '取消載入' : '顯示 3D 示意';
  }

  function showPlan(show) {
    plan.style.display = show ? '' : 'none';
  }

  function stop(state) {
    generation++;
    pending = false;
    const old = scene;
    scene = null;
    try { old?.dispose(); } catch { /* 靜態畫面仍需恢復 */ }
    showPlan(true);
    if (!destroyed) setState(state);
  }

  async function start() {
    const mine = ++generation;
    try {
      const reason = check();
      if (reason) return setState(reason);
      pending = true;
      setState('loading');
      let timer;
      const module = await Promise.race([
        loadScene(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
      ]).finally(() => clearTimeout(timer));
      if (mine !== generation) return;
      showPlan(false);
      const created = module.createScene(stage, room, {
        onFail: (why) => { if (mine === generation) stop(why); },
      });
      if (mine !== generation) return created?.dispose(); // 建立途中已回報失敗
      scene = created;
      pending = false;
      setState('ready');
    } catch {
      if (mine === generation) stop('failed');
    }
  }

  let media = null;
  try { media = win.matchMedia?.('(prefers-reduced-motion: reduce)'); } catch { /* 忽略 */ }
  const onMotionChange = (e) => { if (e.matches && (scene || pending)) stop('reduced-motion'); };
  media?.addEventListener?.('change', onMotionChange);

  setState('idle');

  return {
    element: root,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop('closed');
      media?.removeEventListener?.('change', onMotionChange);
      root.remove();
    },
  };
}
