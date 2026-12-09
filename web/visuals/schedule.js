// 教室 A／B 課表。資料由呼叫端提供的 load(date) 取得；本模組不直接呼叫 API。
import {
  SLOTS, MIN_DATE, MAX_DATE, taipeiNow, isDate, addDays, weekDates, dateLabel, pickRooms, columnCells, loadDays,
} from './schedule-model.js';

export function mountSchedule(container, { load, onSelect, onDateChange, date, now = () => taipeiNow() } = {}) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text; // 活動名稱等一律以文字寫入
    return node;
  };
  const button = (text, onClick, className = 'sc-button') => {
    const node = make('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  };

  let current = isDate(date) ? date : now().slice(0, 10);
  let mode = 'day';
  let letter = 'A';
  let days = new Map(); // 日期 -> 教室陣列；沒有鍵代表載入失敗
  let generation = 0;
  let loading = false;
  let destroyed = false;

  const root = make('div', 'sc-root');
  const toolbar = make('div', 'sc-toolbar');
  const dayMode = button('單日 A／B', () => setMode('day'));
  const weekMode = button('一週', () => setMode('week'));
  const previous = button('前一天', () => step(-1));
  const next = button('後一天', () => step(1));
  const dateInput = make('input', 'sc-date');
  dateInput.type = 'date';
  dateInput.min = MIN_DATE;
  dateInput.max = MAX_DATE;
  dateInput.setAttribute('aria-label', '課表日期');
  dateInput.addEventListener('change', () => setDate(dateInput.value));
  const roomTabs = make('span', 'sc-group');
  const tabs = ['A', 'B'].map((key) => {
    const tab = button(`教室 ${key}`, () => selectRoom(key));
    roomTabs.append(tab);
    return [key, tab];
  });
  const modes = make('span', 'sc-group');
  modes.append(dayMode, weekMode);
  const nav = make('span', 'sc-group');
  nav.append(previous, dateInput, next);
  toolbar.append(modes, nav, roomTabs);

  const legend = make('p', 'sc-legend');
  for (const [type, text] of [['free', '可登記'], ['busy', '已占用'], ['past', '已過時間']]) {
    legend.append(make('span', `sc-key sc-${type}`, text));
  }
  const status = make('p', 'sc-status');
  status.setAttribute('role', 'status');
  const retry = button('重新載入', () => refresh());
  const scroller = make('div', 'sc-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', '時段課表，可捲動');
  root.append(toolbar, legend, status, retry, scroller);
  container.replaceChildren(root);

  function syncControls() {
    dateInput.value = current;
    dayMode.setAttribute('aria-pressed', String(mode === 'day'));
    weekMode.setAttribute('aria-pressed', String(mode === 'week'));
    roomTabs.hidden = mode !== 'week';
    for (const [key, tab] of tabs) tab.setAttribute('aria-pressed', String(key === letter));
    previous.textContent = mode === 'week' ? '上一週' : '前一天';
    next.textContent = mode === 'week' ? '下一週' : '後一天';
  }

  function columns() {
    if (mode === 'day') {
      const rooms = pickRooms(days.get(current));
      return rooms.map((room) => ({ room, date: current, title: room.name, occupied: room.occupied }));
    }
    // 任一天找得到該教室即可建立欄位；缺資料的日子標為無資料
    const dates = weekDates(current);
    const known = dates.map((d) => pickRooms(days.get(d), [letter])[0]).find(Boolean);
    if (!known) return [];
    return dates.map((d) => {
      const room = pickRooms(days.get(d), [letter])[0];
      return { room: room ?? known, date: d, title: dateLabel(d), occupied: room?.occupied };
    });
  }

  function cellNode(cell, column) {
    const td = make('td', `sc-cell sc-${cell.type}`);
    if (cell.span > 1) td.rowSpan = cell.span;
    const when = `${column.room.name} ${dateLabel(column.date)} ${cell.from}–${cell.to}`;
    if (cell.type === 'free' && onSelect) {
      const pick = button('可登記', () => {
        pickDate(column.date); // 先通知換日，再帶入時段
        onSelect(column.room, { start_at: `${column.date}T${cell.from}`, end_at: `${column.date}T${cell.to}` });
      }, 'sc-slot');
      pick.setAttribute('aria-label', `${when} 可登記，選用此時段`);
      td.append(pick);
    } else if (cell.type === 'busy') {
      td.append(make('strong', '', '已占用'), make('span', 'sc-name', cell.name),
        make('span', 'sc-time', `${cell.from}–${cell.to}`));
    } else {
      td.textContent = { free: '可登記', past: '已過', unknown: '無資料' }[cell.type];
    }
    return td;
  }

  function draw() {
    syncControls();
    scroller.replaceChildren();
    const list = columns();
    scroller.hidden = !list.length;
    if (!list.length) return;
    const table = make('table', `sc-table sc-${mode}-view`);
    const caption = make('caption', '', mode === 'day'
      ? `${dateLabel(current)} 教室時段（台灣時間）`
      : `${list[0].room.name} 一週時段（台灣時間）`);
    const head = make('thead');
    const headRow = make('tr');
    const corner = make('th', 'sc-hour', '時間');
    corner.scope = 'col';
    headRow.append(corner);
    for (const column of list) {
      const th = make('th', '', column.title);
      th.scope = 'col';
      headRow.append(th);
    }
    head.append(headRow);
    const body = make('tbody');
    const clockNow = now();
    const cells = list.map((column) => columnCells(column.date, column.occupied, clockNow));
    SLOTS.forEach((slot, row) => {
      const tr = make('tr');
      const th = make('th', 'sc-hour', slot.from);
      th.scope = 'row';
      tr.append(th);
      list.forEach((column, i) => { if (cells[i][row]) tr.append(cellNode(cells[i][row], column)); });
      body.append(tr);
    });
    table.append(caption, head, body);
    scroller.append(table);
    // 今天較晚時，直接捲到第一個可登記的時段（往上捲仍看得到已過時段）
    const firstOpen = SLOTS.findIndex((_, row) => cells.some((column) => column[row]?.type === 'free'));
    scroller.scrollTop = 0;
    if (firstOpen > 0) {
      scroller.scrollTop = body.children[firstOpen].getBoundingClientRect().top - head.getBoundingClientRect().bottom;
    }
  }

  async function refresh() {
    if (destroyed) return;
    const mine = ++generation;
    loading = true;
    const wanted = mode === 'day' ? [current] : weekDates(current);
    syncControls();
    scroller.replaceChildren(); // 不讓舊日期的空檔留在畫面上
    scroller.hidden = true;
    retry.hidden = true;
    status.textContent = '正在載入課表…';
    const loaded = await loadDays(wanted, load, () => mine === generation && !destroyed);
    if (mine !== generation || destroyed) return;
    days = loaded;
    loading = false;
    draw();
    const failed = wanted.length - days.size;
    retry.hidden = !failed;
    message(failed, wanted.length);
  }

  function message(failed, total) {
    if (failed === total) status.textContent = '課表載入失敗，請重新載入，或用查詢清單確認時段。';
    else if (!columns().length) status.textContent = mode === 'day' ? '找不到啟用中的教室 A 或 B。' : `找不到啟用中的教室 ${letter}。`;
    else if (failed) status.textContent = `有 ${failed} 天載入失敗，標示為「無資料」。`;
    else if (mode === 'day' && columns().length < 2) status.textContent = '目前只找到其中一間啟用中的教室。';
    else status.textContent = onSelect ? '點「可登記」即可帶入時段。' : '課表已更新。';
  }

  // 切換週檢視的教室不需重新下載
  function selectRoom(key) {
    letter = key;
    if (loading) { syncControls(); return; }
    draw();
    const total = weekDates(current).length;
    message(total - days.size, total);
  }

  // 呼叫端的回呼出錯不影響課表
  function notify(value) {
    try { onDateChange?.(value); } catch (error) { console.error(error); }
  }

  function setDate(value) {
    if (destroyed) return undefined;
    if (!isDate(value)) { dateInput.value = current; return undefined; }
    const changed = value !== current;
    current = value;
    const pending = refresh();
    if (changed) notify(value);
    return pending;
  }
  // 週表點選另一天：資料是同一週，只換日期、不重新下載
  function pickDate(value) {
    if (value === current) return;
    current = value;
    syncControls();
    notify(value);
  }
  function step(direction) { return setDate(addDays(current, direction * (mode === 'week' ? 7 : 1))); }
  function setMode(value) {
    if (value === mode) return undefined;
    mode = value;
    return refresh();
  }
  refresh();

  return {
    element: root,
    refresh,
    setDate,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation++;
      root.remove();
    },
  };
}
