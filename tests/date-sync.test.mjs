// 日期同步：課表、查詢、新登記共用日期；既有登記修改表單不受瀏覽日期影響。
// 執行方式同 browser.test.mjs（MYSQL_HOME、PLAYWRIGHT_DIR，選用 BROWSER=webkit）。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startEnv } from './env.mjs';

const pw = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? process.cwd(), 'package.json'))('playwright-core');
const engine = process.env.BROWSER ?? 'chromium';
let env, browser;
before(async () => {
  env = await startEnv();
  browser = engine === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ channel: 'chrome' });
}, { timeout: 180000 });
after(async () => { await browser?.close(); await env?.close(); }, { timeout: 60000 });

const sql = async (q, a = []) => (await env.db.query(q, a))[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function open({ width = 375, timezoneId = 'Asia/Taipei', block } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true, locale: 'zh-TW', timezoneId });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const seen = { errors: [], calls: [], writes: [] };
  page.on('pageerror', (e) => seen.errors.push(e.message));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/api/availability') seen.calls.push({ date: u.searchParams.get('date'), search: u.search.includes('%3A'), room: u.searchParams.get('room_id'), from: u.searchParams.get('from'), to: u.searchParams.get('to') });
    if (r.method() !== 'GET') seen.writes.push(r.method() + ' ' + u.pathname);
  });
  if (block) await page.route(block, (r) => r.abort());
  await page.goto(env.base);
  await page.locator('.room').first().waitFor();
  const box = page.locator('#schedule');
  if (!block) await box.locator('.sc-table').waitFor();
  const el = {
    search: page.locator('#search-form [name=date]'), booking: page.locator('#booking-form [name=date]'),
    schedule: box.locator('.sc-date'), edit: page.locator('#edit-form [name=date]'),
  };
  return { context, page, box, el, seen };
}
// 測試用 WebKit 以 fill＋blur 改日期欄會偶發漏掉變更；改為一次設值並發事件（模擬原生選擇器）
const change = async (input, value) => {
  if (engine !== 'webkit') { await input.fill(value); await input.blur(); return; }
  await input.evaluate((el, v) => {
    el.value = v;
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
  }, value);
};
const label = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（`;
let n = 0;
async function book(date, from = '10:00', to = '11:00', room = 1) {
  const name = `同步${++n}-${date}`;
  const r = await env.api('/bookings', { method: 'POST', data: { room_id: room, activity_name: name, expected_attendees: 2, start_at: `${date}T${from}`, end_at: `${date}T${to}`, registrant: { name: 'n', contact: 'c' } } });
  assert.equal(r.status, 201, r.text);
  return { ...r.body, name };
}
/** 三個日期欄、卡片標示、卡片內容、單日課表一致 */
async function consistent({ page, box, el }, date, { names = [], absent = [] } = {}) {
  await page.waitForFunction((d) => {
    const cards = [...document.querySelectorAll('.room-date')];
    return cards.length === 2 && cards.every((c) => c.textContent === `查詢日期：${d}`)
      && !document.querySelector('#search-form button').disabled;
  }, date).catch(async (error) => {
    const state = await page.evaluate(() => ({
      dates: [...document.querySelectorAll('input[type=date]')].map((x) => x.value),
      cards: [...document.querySelectorAll('.room-date')].map((x) => x.textContent),
      disabled: document.querySelector('#search-form button').disabled,
      search: document.querySelector('#search-message').textContent,
    }));
    throw new Error(`期望 ${date}；實際 ${JSON.stringify(state)}；${error.message}`);
  });
  assert.deepEqual([await el.search.inputValue(), await el.booking.inputValue()], [date, date]);
  if (await box.isVisible()) {
    assert.equal(await el.schedule.inputValue(), date);
    if (await box.locator('.sc-day-view').count() || !(await box.locator('.sc-week-view').count())) {
      await box.locator('.sc-day-view caption').filter({ hasText: label(date) }).waitFor();
    }
    for (const name of names) await box.locator('.sc-name').filter({ hasText: name }).first().waitFor();
  }
  const text = await page.locator('#availability').innerText();
  const html = await page.locator('#availability').innerHTML();
  for (const name of names) assert.ok(html.includes(name), `${date} 應顯示 ${name}`);
  for (const name of absent) assert.ok(!html.includes(name) && !text.includes(name), `${date} 不應顯示 ${name}`);
}

test('任一處改日期，其他欄位、卡片與課表一致；各只發一次查詢與一次課表請求；篩選保留', { timeout: 60000 }, async () => {
  const dates = ['2038-03-10', '2038-03-17', '2038-03-24'];
  const made = [];
  for (const d of dates) made.push(await book(d));
  const ui = await open();
  await ui.page.locator('#search-form [name=from]').selectOption('09:00');
  await ui.page.locator('#search-form [name=to]').selectOption('12:00');
  for (const [i, source] of ['search', 'booking', 'schedule'].entries()) {
    ui.seen.calls.length = 0;
    await change(ui.el[source], dates[i]);
    await consistent(ui, dates[i], { names: [made[i].name], absent: made.filter((_, k) => k !== i).map((m) => m.name) });
    await sleep(800);
    assert.deepEqual(ui.seen.calls.map((c) => c.date), [dates[i], dates[i]], `${source} 請求`);
    const search = ui.seen.calls.find((c) => c.from === '09:00');
    assert.equal(search?.to, '12:00', '查詢時間篩選應保留');
  }
  await ui.page.locator('#search-form button').tap();
  await consistent(ui, dates[2], { names: [made[2].name] });
  assert.deepEqual(ui.seen.writes, []);
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

for (const [title, days, timezoneId] of [
  ['閏日與跨月', ['2036-02-28', '2036-02-29', '2036-03-01'], 'America/Los_Angeles'],
  ['跨年', ['2038-12-31', '2039-01-01', '2039-01-02'], 'Pacific/Auckland'],
]) {
  test(`相鄰日期前後切換（${title}，裝置時區 ${timezoneId}）資料不串日`, { timeout: 60000 }, async () => {
    const made = [];
    for (const d of days) made.push(await book(d));
    const ui = await open({ timezoneId, width: 320 });
    await change(ui.el.search, days[0]);
    for (const [i, button] of [[0], [1, '後一天'], [2, '後一天'], [1, '前一天'], [0, '前一天']]) {
      if (button) await ui.box.getByRole('button', { name: button }).tap();
      await consistent(ui, days[i], { names: [made[i].name], absent: made.filter((_, k) => k !== i).map((m) => m.name) });
    }
    assert.equal(await ui.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.deepEqual(ui.seen.errors, []);
    await ui.context.close();
  });
}

test('週表跨日點格：先同步日期再帶時段、不重抓整週、送出寫入所點日期', { timeout: 60000 }, async () => {
  const monday = '2038-05-03', friday = '2038-05-07';
  const onMonday = await book(monday), onFriday = await book(friday, '09:00', '10:00', 2);
  const ui = await open();
  await change(ui.el.search, monday);
  await ui.box.getByRole('button', { name: '一週' }).tap();
  await ui.box.locator('.sc-week-view').waitFor();
  await ui.box.getByRole('button', { name: '教室 B', exact: true }).tap();
  await sleep(800);
  ui.seen.calls.length = 0;
  await ui.box.getByRole('button', { name: /教室 B 5\/7（五） 14:00–14:30 可登記/ }).tap();
  await consistent(ui, friday, { names: [onFriday.name], absent: [onMonday.name] });
  await sleep(800);
  assert.deepEqual(ui.seen.calls.map((c) => c.date), [friday], '只應有一次清單查詢');
  assert.equal(await ui.box.locator('.sc-week-view caption').filter({ hasText: '教室 B' }).count(), 1);
  const f = ui.page.locator('#booking-form');
  assert.deepEqual(await Promise.all(['room_id', 'date', 'from', 'to'].map((k) => f.locator(`[name=${k}]`).inputValue())), ['2', friday, '14:00', '14:30']);
  for (const [k, v] of Object.entries({ activity_name: '週跨日送出', expected_attendees: '2', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
  await f.locator('button[type=submit]').tap();
  await ui.box.locator('.sc-name').filter({ hasText: '週跨日送出' }).waitFor();
  assert.deepEqual(await sql("SELECT room_id, start_at FROM bookings WHERE activity_name='週跨日送出'"), [{ room_id: 2, start_at: `${friday} 06:00:00` }]);
  await consistent(ui, friday, { names: ['週跨日送出'] });
  await ui.box.getByRole('button', { name: '單日 A／B' }).tap();
  await consistent(ui, friday, { names: ['週跨日送出', onFriday.name], absent: [onMonday.name] });
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

test('週切換：下一週／上一週同步 ±7 天；改日期欄跳週後整週資料正確', { timeout: 60000 }, async () => {
  const a = await book('2038-06-09'), b = await book('2038-06-16'), c = await book('2038-07-14');
  const ui = await open();
  await change(ui.el.search, '2038-06-09');
  await ui.box.getByRole('button', { name: '一週' }).tap();
  const at = async (date, mine, others) => {
    await ui.page.waitForFunction((d) => [...document.querySelectorAll('.room-date')].every((x) => x.textContent === `查詢日期：${d}`) && document.querySelectorAll('.room-date').length === 2, date);
    assert.deepEqual([await ui.el.search.inputValue(), await ui.el.booking.inputValue(), await ui.el.schedule.inputValue()], [date, date, date]);
    await ui.box.locator('.sc-week-view .sc-name').filter({ hasText: mine.name }).waitFor();
    const week = await ui.box.innerText();
    for (const o of others) assert.ok(!week.includes(o.name), `${date} 週表不應含 ${o.name}`);
  };
  await at('2038-06-09', a, [b, c]);
  await ui.box.getByRole('button', { name: '下一週' }).tap(); await at('2038-06-16', b, [a, c]);
  await ui.box.getByRole('button', { name: '上一週' }).tap(); await at('2038-06-09', a, [b, c]);
  await change(ui.el.booking, '2038-07-14'); await at('2038-07-14', c, [a, b]);
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

test('快速連續改日期且回應亂序：最後日期勝出', { timeout: 60000 }, async () => {
  const old = await book('2038-08-02'), last = await book('2038-08-04');
  const ui = await open();
  await ui.page.route('**/api/availability?date=2038-08-0[23]*', async (r) => { await sleep(2500); await r.continue(); });
  await change(ui.el.search, '2038-08-02');
  await change(ui.el.booking, '2038-08-03');
  await change(ui.el.schedule, '2038-08-04');
  await sleep(4000);
  await consistent(ui, '2038-08-04', { names: [last.name], absent: [old.name] });
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

test('修改中的既有登記不受瀏覽日期影響；改修改表單日期也不動瀏覽日期；儲存寫入正確', { timeout: 60000 }, async () => {
  const own = await book('2038-09-06');
  const ui = await open();
  await ui.page.locator('#lookup-form [name=id]').fill(String(own.id));
  await ui.page.locator('#lookup-form [name=code]').fill(own.management_code);
  await ui.page.locator('#lookup-form button').tap();
  await ui.page.locator('#edit-form').waitFor();
  for (const [source, d] of [['search', '2038-09-13'], ['booking', '2038-09-14'], ['schedule', '2038-09-15']]) {
    await change(ui.el[source], d);
    await consistent(ui, d);
    assert.equal(await ui.el.edit.inputValue(), '2038-09-06', source);
  }
  await ui.box.getByRole('button', { name: '一週' }).tap();
  await ui.box.getByRole('button', { name: /教室 A 9\/17（五） 08:00–08:30 可登記/ }).tap();
  assert.equal(await ui.el.edit.inputValue(), '2038-09-06');
  await ui.page.locator('#edit-form [name=activity_name]').fill('只改名稱');
  await ui.page.locator('#edit-form button[type=submit]').tap();
  await ui.page.locator('#edit-form .message').filter({ hasText: /修改已儲存/ }).waitFor();
  const row = async () => (await sql('SELECT start_at, activity_name FROM bookings WHERE id=?', [own.id]))[0];
  assert.deepEqual(await row(), { start_at: '2038-09-06 02:00:00', activity_name: '只改名稱' });
  await change(ui.el.edit, '2038-09-20');
  assert.deepEqual([await ui.el.search.inputValue(), await ui.el.booking.inputValue(), await ui.el.schedule.inputValue()], ['2038-09-17', '2038-09-17', '2038-09-17']);
  await ui.page.locator('#edit-form button[type=submit]').tap();
  await ui.page.waitForFunction(() => document.querySelector('#edit-form .message').textContent === '修改已儲存。' && !document.querySelector('#edit-form button[type=submit]').disabled);
  await sleep(500);
  assert.equal((await row()).start_at, '2038-09-20 02:00:00');
  assert.equal(await ui.el.search.inputValue(), '2038-09-17');
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

test('瀏覽過去日期：同步顯示，但新登記不會寫入；改回未來即可送出', { timeout: 60000 }, async (t) => {
  const ui = await open();
  await change(ui.el.search, '2020-03-03');
  await consistent(ui, '2020-03-03');
  const f = ui.page.locator('#booking-form');
  await f.locator('[name=room_id]').selectOption('1');
  for (const [k, v] of Object.entries({ activity_name: '過去不可送', expected_attendees: '2', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
  await f.locator('button[type=submit]').tap();
  await sleep(800);
  // Chrome 由表單 min 擋下；WebKit 可能送出，此時必須由後端拒絕並顯示原因
  if (ui.seen.writes.length) await f.locator('.message.error').filter({ hasText: /開始時間須晚於現在/ }).waitFor();
  else assert.equal(await ui.el.booking.evaluate((x) => x.validity.rangeUnderflow), true);
  t.diagnostic(`過去日期送出的寫入請求：${ui.seen.writes.length}`);
  assert.equal((await sql("SELECT COUNT(*) n FROM bookings WHERE activity_name='過去不可送'"))[0].n, 0);
  await change(ui.el.booking, '2038-10-04');
  await consistent(ui, '2038-10-04');
  assert.equal(await f.locator('[name=activity_name]').inputValue(), '過去不可送');
  await f.locator('button[type=submit]').tap();
  await f.locator('.message').filter({ hasText: /登記已儲存/ }).waitFor();
  await consistent(ui, '2038-10-04', { names: ['過去不可送'] });
  await ui.context.close();
});

test('清空或超出範圍的日期不污染其他欄位', { timeout: 60000 }, async () => {
  const ui = await open();
  await change(ui.el.search, '2038-11-01');
  await consistent(ui, '2038-11-01');
  await change(ui.el.booking, '');
  assert.deepEqual([await ui.el.search.inputValue(), await ui.el.schedule.inputValue()], ['2038-11-01', '2038-11-01']);
  await change(ui.el.search, '1999-12-31');
  assert.equal(await ui.el.schedule.inputValue(), '2038-11-01');
  await change(ui.el.schedule, '');
  assert.equal(await ui.el.schedule.inputValue(), '2038-11-01');
  await change(ui.el.search, '2038-11-02');
  await consistent(ui, '2038-11-02');
  assert.deepEqual(ui.seen.errors, []);
  await ui.context.close();
});

for (const block of ['**/visuals/schedule.js', '**/visuals/**']) {
  test(`課表模組下載失敗（${block}）：查詢與新登記日期仍同步`, { timeout: 60000 }, async () => {
    const date = block.endsWith('schedule.js') ? '2038-12-06' : '2038-12-07';
    const ui = await open({ block });
    await change(ui.el.booking, date);
    await consistent(ui, date);
    await change(ui.el.search, '2038-12-08');
    await consistent(ui, '2038-12-08');
    await ui.page.locator('.room').first().getByRole('button', { name: '選用時段' }).tap();
    assert.equal(await ui.el.booking.inputValue(), '2038-12-08');
    assert.deepEqual(ui.seen.errors, []);
    await ui.context.close();
  });
}
