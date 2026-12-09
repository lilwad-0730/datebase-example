// node --test web/visuals/tests/*.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { SLOTS, isDate, weekDates, pickRooms, columnCells, taipeiNow, loadDays } from '../schedule-model.js';
import { mountSchedule } from '../schedule.js';

const day = '2026-11-27';
const booking = (from, to, activity_name = '社課') => ({ start_at: `${day}T${from}`, end_at: `${day}T${to}`, activity_name });

test('時段列與日期', () => {
  assert.equal(SLOTS.length, 28);
  assert.deepEqual([SLOTS[0].from, SLOTS.at(-1).to], ['08:00', '22:00']);
  assert.equal(isDate('2026-02-30'), false);
  assert.equal(isDate(''), false);
  assert.deepEqual([weekDates(day)[0], weekDates(day)[6]], ['2026-11-23', '2026-11-29']);
  assert.equal(weekDates('2026-11-29')[0], '2026-11-23');
  assert.equal(taipeiNow(Date.parse('2026-11-26T20:00:00Z')), '2026-11-27T04:00');
});

test('只挑教室 A、B', () => {
  const rooms = [{ name: '示範教室 C' }, { name: '示範教室 B' }, { name: '示範教室Ａ' }, { name: 'LAB' }];
  assert.deepEqual(pickRooms(rooms).map((r) => r.name), ['示範教室Ａ', '示範教室 B']);
  assert.deepEqual(pickRooms(null), []);
});

test('占用合併、相鄰時段可登記', () => {
  const cells = columnCells(day, [booking('10:00', '11:30'), booking('11:30', '12:00', '會議')], '2026-11-26T00:00');
  assert.deepEqual([cells[3].type, cells[4].type, cells[4].span, cells[4].to], ['free', 'busy', 3, '11:30']);
  assert.deepEqual([cells[5], cells[6]], [null, null]);
  assert.deepEqual([cells[7].name, cells[7].span, cells[8].type], ['會議', 1, 'free']);
  assert.equal(cells.reduce((n, c) => n + (c?.span ?? 0), 0), 28);
});

test('已過時間、全天占用、沒資料不可當空檔', () => {
  const cells = columnCells(day, [], `${day}T09:00`);
  assert.deepEqual([cells[0].type, cells[2].type, cells[3].type], ['past', 'past', 'free']);
  assert.equal(columnCells(day, [booking('08:00', '22:00')], `${day}T09:00`)[0].span, 28);
  assert.ok(columnCells(day, undefined, `${day}T00:00`).every((c) => c.type === 'unknown'));
});

test('先請求第一天，完成後才並行其餘；失敗日不列入、作廢後停止', async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const pending = loadDays(['a', 'b', 'c'], async (d) => {
    calls.push(d);
    if (d === 'a') await gate;
    if (d === 'b') throw new Error('x');
    return [];
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, ['a']);
  release();
  assert.deepEqual([...(await pending).keys()], ['a', 'c']);
  const only = [];
  await loadDays(['a', 'b'], async (d) => { only.push(d); return []; }, () => false);
  assert.deepEqual(only, ['a']);
});

// 只實作課表用到的 DOM 介面
function fakeContainer() {
  const element = (tagName) => ({
    tagName, children: [], listeners: {}, attributes: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, handler) { this.listeners[type] = handler; },
    getBoundingClientRect: () => ({ top: 0, bottom: 0 }),
    remove() {},
  });
  return Object.assign(element('div'), { ownerDocument: { createElement: element } });
}
const find = (node, match) => (match(node) ? [node] : (node.children ?? []).flatMap((child) => find(child, match)));
const settle = () => new Promise((r) => setTimeout(r, 0));
const rooms = [{ name: '示例教室 A', occupied: [] }, { name: '示例教室 B', occupied: [] }];

test('換日只在日期實際改變時通知：外部 setDate、日期欄、前後鈕', async () => {
  const container = fakeContainer();
  const seen = [];
  const view = mountSchedule(container, { date: day, load: async () => rooms, onDateChange: (d) => seen.push(d) });
  const button = (text) => find(container, (n) => n.tagName === 'button' && n.textContent === text)[0];
  const input = find(container, (n) => n.tagName === 'input')[0];
  assert.deepEqual(seen, []);
  await view.setDate(day);
  view.setDate('2026-02-30');
  assert.deepEqual(seen, []);
  await view.setDate('2026-12-01');
  input.value = '2026-12-03'; input.listeners.change();
  input.value = ''; input.listeners.change();
  assert.equal(input.value, '2026-12-03');
  button('後一天').listeners.click();
  button('前一天').listeners.click();
  button('一週').listeners.click();
  button('下一週').listeners.click();
  button('上一週').listeners.click();
  assert.deepEqual(seen, ['2026-12-01', '2026-12-03', '2026-12-04', '2026-12-03', '2026-12-10', '2026-12-03']);
  view.destroy();
  view.setDate(day);
  assert.equal(seen.length, 6);
});

test('週表跨日點格：先通知該日再帶入時段、不重新下載；回呼丟錯不影響', async () => {
  const container = fakeContainer();
  const events = [];
  let loads = 0;
  const original = console.error;
  console.error = () => {};
  try {
    mountSchedule(container, {
      date: day, now: () => '2026-11-01T00:00', load: async () => { loads++; return rooms; },
      onDateChange: (d) => { events.push(['date', d]); throw new Error('x'); },
      onSelect: (_, interval) => events.push(['select', interval.start_at]),
    });
    find(container, (n) => n.textContent === '一週')[0].listeners.click();
    await settle();
    const before = loads;
    const slot = find(container, (n) => n.className === 'sc-slot')[0]; // 週一 08:00
    slot.listeners.click();
    slot.listeners.click();
    assert.deepEqual(events, [['date', '2026-11-23'], ['select', '2026-11-23T08:00'], ['select', '2026-11-23T08:00']]);
    assert.equal(loads, before);
    assert.equal(find(container, (n) => n.tagName === 'input')[0].value, '2026-11-23');
  } finally { console.error = original; }
});
