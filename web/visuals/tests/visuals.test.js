// node --test web/visuals/tests/visuals.test.js
import { startEffects } from '../fx.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { blockReason, lowPowerHint } from '../capability.js';
import { normalizeRoom, seatLayout, equipmentFlags } from '../layout.js';
import { createMotion } from '../motion.js';

const win = (reduce = false) => ({ matchMedia: () => ({ matches: reduce }), navigator: {} });

test('降級原因', () => {
  assert.equal(blockReason({ win: win(true), probe: () => true }), 'reduced-motion');
  assert.equal(blockReason({ win: win(), nav: { deviceMemory: 2 }, probe: () => true }), 'low-power');
  assert.equal(blockReason({ win: win(), nav: {}, probe: () => false }), 'no-webgl2');
  assert.equal(blockReason({ win: win(), nav: {}, probe: () => true }), null);
  assert.equal(lowPowerHint({ connection: { saveData: true } }), true);
  assert.equal(lowPowerHint({ hardwareConcurrency: 8 }), false);
});

test('教室資料與座位配置', () => {
  assert.deepEqual(normalizeRoom({ equipment: '投影機、白板', capacity: '20' }).equipment, ['投影機', '白板']);
  assert.equal(normalizeRoom(null).capacity, 0);
  assert.equal(normalizeRoom({ capacity: -3 }).capacity, 0);
  assert.equal(seatLayout(0).count, 0);
  assert.equal(seatLayout(500).count, 60);
  for (const n of [1, 2, 7, 30, 60]) {
    const { seats } = seatLayout(n);
    assert.equal(seats.length, n);
    assert.ok(seats.every((s) => Math.abs(s.x) <= 1 && Math.abs(s.z) <= 1));
  }
  assert.deepEqual(equipmentFlags(['Projector']), { screen: true, whiteboard: false });
});

const element = () => ({ style: { opacity: '', transform: 'none' }, isConnected: true });
const fakeModule = (calls) => async () => ({ animate: (...a) => {
  calls.push(a);
  return { finished: Promise.resolve(), cancel() {} };
} });

test('減少動態時不下載 Motion', async () => {
  let loads = 0;
  const motion = createMotion({ win: win(true), load: async () => { loads++; } });
  assert.equal(await motion.feedback(element(), 'success'), false);
  await motion.enter([element()]);
  assert.equal(loads, 0);
});

test('動畫結束後還原原本樣式', async () => {
  const calls = [];
  const motion = createMotion({ win: win(), load: fakeModule(calls) });
  const el = element();
  assert.equal(await motion.feedback(el, 'error'), true);
  assert.equal(calls.length, 1);
  assert.equal(el.style.transform, 'none');
});

test('載入失敗、太慢、空目標都不丟例外也不改元素', async () => {
  const el = element();
  const broken = createMotion({ win: win(), load: () => Promise.reject(new Error('offline')) });
  assert.equal(await broken.feedback(el, 'success'), false);
  let t = 0;
  const calls = [];
  const slow = createMotion({ win: win(), load: fakeModule(calls), now: () => (t += 1000) });
  assert.equal(await slow.feedback(el, 'success'), false);
  assert.equal(calls.length, 0);
  assert.equal(await slow.feedback(null), false);
  assert.deepEqual(await slow.enter(undefined), []);
  assert.deepEqual(el.style, { opacity: '', transform: 'none' });
});

test('動畫卡住時保險計時器仍會還原', async () => {
  let cancelled = false;
  const motion = createMotion({ win: win(), load: async () => ({ animate: (el) => {
    el.style.opacity = '0.4';
    return { finished: new Promise(() => {}), cancel() { cancelled = true; } };
  } }) });
  const el = element();
  await motion.enter(el);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(cancelled, true);
  assert.equal(el.style.opacity, '');
});

test('進場觀察器中途失敗時，已隱藏的內容全部還原', async () => {
  const node = () => ({ style: { opacity: '' }, children: [], hidden: false, offsetHeight: 0,
    classList: { toggle() {}, remove() {} },
    setAttribute() {}, removeAttribute() {}, append() {}, prepend() {}, remove() {},
    addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ top: 5000 }),
    querySelector: () => null, querySelectorAll: () => [] });
  const reveals = [node(), node(), node()];
  const masthead = node();
  const warnings = [];
  const fake = { ...node(), scrollY: 0, innerHeight: 800, innerWidth: 400, navigator: {},
    setTimeout, clearTimeout, console: { warn: (...a) => warnings.push(a) },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    document: { ...node(), body: node(), documentElement: { scrollHeight: 0 }, createElement: node,
      getElementById: () => null, querySelector: () => masthead, querySelectorAll: () => reveals } };
  let calls = 0;
  const effects = startEffects({ win: fake, load: async () => ({ animate() {}, stagger: () => 0,
    inView() { if (++calls === 3) throw new Error('observer'); return () => {}; } }) });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 3);
  assert.deepEqual(reveals.map((el) => el.style.opacity), ['', '', '']);
  assert.equal(warnings.length, 1);
  effects.destroy();
});
