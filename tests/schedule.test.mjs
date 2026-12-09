// A／B 課表驗收：資料對 SQL、R4／R6／R9、點格帶入、失敗不得當空檔、M6。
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
async function open({ timezoneId = 'Asia/Taipei', block, reducedMotion = 'no-preference', init } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 740 }, hasTouch: true, isMobile: true, locale: 'zh-TW', timezoneId, reducedMotion });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const bodies = [], errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.url().includes('/api/availability')) bodies.push(r.text().catch(() => '')); });
  if (block) await page.route(block, (r) => r.abort());
  await page.goto(env.base);
  await page.locator('.room').first().waitFor();
  const box = page.locator('#schedule');
  if (!block) await box.locator('.sc-table').waitFor();
  return { context, page, box, bodies, errors };
}
async function go(box, date) {
  await box.locator('.sc-date').fill(date);
  await box.locator('.sc-date').blur();
  const label = `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（`;
  await box.locator('.sc-table').filter({ hasText: label }).waitFor();
}
let n = 0;
async function book(room, date, from, to, extra = {}) {
  const r = await env.api('/bookings', { method: 'POST', data: { room_id: room, activity_name: `課${++n}`, expected_attendees: 2,
    start_at: `${date}T${from}`, end_at: `${date}T${to}`, registrant: { name: '課表祕密名', contact: 'schedule-secret@example.invalid' }, ...extra } });
  assert.equal(r.status, 201, r.text);
  return r.body;
}
const SLOTS = Array.from({ length: 28 }, (_, i) => [480 + i * 30, 510 + i * 30].map((m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`));
/** SQL（UTC）推得的台灣時間占用 */
const expected = async (room, date) => (await sql(`SELECT activity_name name, DATE_FORMAT(start_at + INTERVAL 8 HOUR,'%H:%i') f, DATE_FORMAT(end_at + INTERVAL 8 HOUR,'%H:%i') t
  FROM bookings WHERE room_id=? AND status='confirmed' AND DATE(start_at + INTERVAL 8 HOUR)=? ORDER BY start_at`, [room, date]));
/** 依 rowSpan 還原表格，回傳每欄 28 格 */
const grid = (box) => box.locator('.sc-table tbody').evaluate((body) => {
  const columns = body.parentElement.querySelectorAll('thead th').length - 1;
  const out = Array.from({ length: columns }, () => Array(28).fill(null));
  [...body.rows].forEach((tr, row) => {
    let c = 0;
    for (const td of tr.querySelectorAll('td')) {
      while (out[c][row]) c++;
      const type = [...td.classList].find((x) => /^sc-(free|busy|past|unknown)$/.test(x)).slice(3);
      const cell = { type, name: td.querySelector('.sc-name')?.textContent, time: td.querySelector('.sc-time')?.textContent, label: td.querySelector('button')?.getAttribute('aria-label') };
      for (let k = 0; k < td.rowSpan; k++) out[c][row + k] = cell;
    }
  });
  return { rows: [...body.rows].map((r) => r.querySelector('th').textContent), out };
});
async function checkColumn(cells, room, date) {
  const rows = await expected(room, date);
  SLOTS.forEach(([from, to], i) => {
    const hit = rows.find((b) => from < b.t && to > b.f);
    const cell = cells[i];
    if (hit) assert.deepEqual([cell.type, cell.name, cell.time], ['busy', hit.name, `${hit.f}–${hit.t}`], `${date} 教室${room} ${from}`);
    else {
      assert.equal(cell.type, 'free', `${date} 教室${room} ${from} 應為空檔`);
      assert.match(cell.label, new RegExp(`教室 ${'AB'[room - 1]} .*${from}–${to}`));
    }
  });
}

test('單日課表 56 格逐格對 SQL：跨多格、相鄰、首末格、取消不占用；非台灣時區裝置顯示相同；R9', { timeout: 60000 }, async () => {
  const date = '2036-03-05';
  await book(1, date, '08:00', '09:30'); await book(1, date, '10:00', '10:30'); await book(1, date, '10:30', '11:00');
  await book(1, date, '21:30', '22:00'); await book(2, date, '09:00', '10:00'); await book(2, date, '13:00', '22:00');
  const gone = await book(1, date, '12:00', '13:00', { activity_name: '已取消不可見' });
  await env.api('/bookings/' + gone.id, { method: 'DELETE', code: gone.management_code });
  for (const timezoneId of ['Asia/Taipei', 'America/Los_Angeles', 'Pacific/Auckland']) {
    const { context, box, bodies, errors } = await open({ timezoneId });
    await go(box, date);
    const g = await grid(box);
    assert.deepEqual(g.rows, SLOTS.map((s) => s[0]));
    assert.equal(g.out.length, 2);
    await checkColumn(g.out[0], 1, date); await checkColumn(g.out[1], 2, date);
    assert.doesNotMatch(await box.innerHTML(), /已取消不可見|課表祕密名|schedule-secret/);
    assert.doesNotMatch((await Promise.all(bodies)).join(), /課表祕密名|schedule-secret|management|contact|registrant|已取消不可見/);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('一週課表 A、B：週一到週日、每格對 SQL；點格帶入並寫入正確 UTC', { timeout: 60000 }, async () => {
  const week = ['2036-04-07', '2036-04-08', '2036-04-09', '2036-04-10', '2036-04-11', '2036-04-12', '2036-04-13'];
  await book(1, week[0], '08:00', '09:00'); await book(1, week[6], '20:00', '22:00'); await book(2, week[2], '11:00', '12:30');
  await book(1, '2036-04-06', '10:00', '11:00', { activity_name: '上週不可見' }); await book(2, '2036-04-14', '10:00', '11:00', { activity_name: '下週不可見' });
  const { context, page, box, errors } = await open();
  await go(box, week[3]);
  await box.getByRole('button', { name: '一週' }).tap();
  for (const [index, letter] of ['A', 'B'].entries()) {
    await box.getByRole('button', { name: `教室 ${letter}`, exact: true }).tap();
    await box.locator('.sc-week-view caption').filter({ hasText: `教室 ${letter}` }).waitFor();
    const g = await grid(box);
    assert.equal(g.out.length, 7);
    for (let d = 0; d < 7; d++) await checkColumn(g.out[d], index + 1, week[d]);
    assert.doesNotMatch(await box.innerText(), /不可見/);
  }
  await box.getByRole('button', { name: /教室 B 4\/13（日） 21:30–22:00 可登記/ }).tap();
  const f = page.locator('#booking-form');
  const values = async () => Promise.all(['room_id', 'date', 'from', 'to'].map((k) => f.locator(`[name=${k}]`).inputValue()));
  assert.deepEqual(await values(), ['2', week[6], '21:30', '22:00']);
  assert.match(page.url(), /#booking$/);
  for (const [k, v] of Object.entries({ activity_name: '週表點選', expected_attendees: '12', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
  await f.locator('button[type=submit]').tap();
  await box.locator('.sc-name').filter({ hasText: '週表點選' }).waitFor();
  const [row] = await sql("SELECT room_id, start_at, end_at FROM bookings WHERE activity_name='週表點選'");
  assert.deepEqual(row, { room_id: 2, start_at: `${week[6]} 13:30:00`, end_at: `${week[6]} 14:00:00` });
  await box.getByRole('button', { name: '下一週' }).tap();
  await box.locator('.sc-name').filter({ hasText: '下週不可見' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('R4 過去日期無可登記格；今天僅未來時段可點', { timeout: 60000 }, async () => {
  const { context, box } = await open();
  await go(box, '2020-06-01');
  assert.equal(await box.locator('.sc-slot').count(), 0);
  assert.equal(await box.locator('td.sc-past').count(), 56);
  const now = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
  const today = now().slice(0, 10);
  const t0 = now(); await go(box, today); const g = await grid(box); const t1 = now();
  SLOTS.forEach(([from], i) => {
    const start = `${today}T${from}`;
    if (start <= t0) assert.equal(g.out[0][i].type, 'past', from);
    else if (start > t1) assert.equal(g.out[0][i].type, 'free', from);
  });
  await context.close();
});

test('他人先占用後點舊空格：送出被拒、保留輸入、不重複寫入', { timeout: 60000 }, async () => {
  const date = '2036-05-05';
  const { context, page, box } = await open();
  await go(box, date);
  await book(1, date, '10:00', '10:30');
  await box.getByRole('button', { name: /教室 A .* 10:00–10:30 可登記/ }).tap();
  const f = page.locator('#booking-form');
  for (const [k, v] of Object.entries({ activity_name: '晚一步', expected_attendees: '2', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
  await f.locator('button[type=submit]').tap();
  await f.locator('.message').filter({ hasText: /已被登記/ }).waitFor();
  assert.equal(await f.locator('[name=activity_name]').inputValue(), '晚一步');
  assert.equal((await expected(1, date)).length, 1);
  await context.close();
});

test('載入失敗不得顯示為空檔；單日失敗可重載；週檢視部分失敗標無資料', { timeout: 60000 }, async () => {
  const { context, box, page } = await open();
  await page.route('**/api/availability?date=2036-06-04&*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }));
  await box.locator('.sc-date').fill('2036-06-04'); await box.locator('.sc-date').blur();
  await box.locator('.sc-status').filter({ hasText: /載入失敗/ }).waitFor();
  assert.equal(await box.locator('.sc-slot').count(), 0);
  await box.getByRole('button', { name: '一週' }).tap();
  await box.locator('.sc-status').filter({ hasText: /1 天載入失敗/ }).waitFor();
  const g = await grid(box);
  assert.ok(g.out[2].every((c) => c.type === 'unknown'));
  await page.unroute('**/api/availability?date=2036-06-04&*');
  await box.getByRole('button', { name: '重新載入' }).tap();
  await box.getByRole('button', { name: /6\/4（三） 08:00–08:30 可登記/ }).waitFor();
  await context.close();
});

test('快速切換日期：較慢的舊回應不得覆蓋新日期', { timeout: 60000 }, async () => {
  await book(1, '2036-07-01', '10:00', '11:00', { activity_name: '舊日期活動' });
  const { context, box, page } = await open();
  await page.route('**/api/availability?date=2036-07-01&*', async (r) => { await new Promise((s) => setTimeout(s, 2500)); await r.continue(); });
  await box.locator('.sc-date').fill('2036-07-01'); await box.locator('.sc-date').blur();
  await go(box, '2036-07-02');
  await page.waitForTimeout(3500);
  assert.equal(await box.locator('.sc-date').inputValue(), '2036-07-02');
  assert.doesNotMatch(await box.innerText(), /舊日期活動/);
  await context.close();
});

test('R6 停用 B：課表不提供 B 的格子；重新啟用後回來', { timeout: 60000 }, async () => {
  const date = '2036-08-04';
  await book(2, date, '10:00', '11:00', { activity_name: '停用教室活動' });
  const set = (is_active) => env.api('/rooms/2', { method: 'PUT', admin: true, data: { name: '示範教室 B', location: '展示館 3 樓', capacity: 12, equipment: '白板', is_active } });
  assert.equal((await set(false)).status, 200);
  const { context, box } = await open();
  await go(box, date);
  assert.equal((await grid(box)).out.length, 1);
  assert.equal(await box.getByRole('button', { name: /教室 B .*可登記/ }).count(), 0);
  assert.doesNotMatch(await box.innerText(), /停用教室活動/);
  await box.locator('.sc-status').filter({ hasText: /只找到其中一間/ }).waitFor();
  await box.getByRole('button', { name: '一週' }).tap();
  await box.getByRole('button', { name: '教室 B', exact: true }).tap();
  await box.locator('.sc-status').filter({ hasText: /找不到啟用中的教室 B/ }).waitFor();
  assert.equal(await box.locator('.sc-slot').count(), 0);
  assert.equal((await set(true)).status, 200);
  await box.getByRole('button', { name: '單日 A／B' }).tap();
  await box.locator('.sc-name').filter({ hasText: '停用教室活動' }).waitFor();
  await context.close();
});

for (const [label, options] of [
  ['減少動態效果', { reducedMotion: 'reduce' }],
  ['無 WebGL', { init: () => { HTMLCanvasElement.prototype.getContext = () => null; } }],
  ['Three.js 與 Motion 下載失敗', { block: '**/visuals/vendor/**' }],
  ['課表模組下載失敗', { block: '**/visuals/schedule.js' }],
  ['整個視覺模組下載失敗', { block: '**/visuals/**' }],
]) {
  test(`M6 ${label}：仍可查詢登記`, { timeout: 60000 }, async () => {
    const date = `2036-09-${String(++n % 28 + 1).padStart(2, '0')}`;
    const { context, page, box, errors } = await open(options);
    const moduleBlocked = /schedule\.js|visuals\/\*\*$/.test(options.block ?? '');
    const f = page.locator('#booking-form');
    if (moduleBlocked) {
      assert.equal(await box.isVisible(), false);
      await f.locator('[name=room_id]').selectOption('1');
      await f.locator('[name=date]').fill(date);
      await f.locator('[name=from]').selectOption('10:00'); await f.locator('[name=to]').selectOption('10:30');
    } else {
      await box.locator('.sc-table').waitFor();
      await go(box, date);
      await box.getByRole('button', { name: /教室 A .* 10:00–10:30 可登記/ }).tap();
    }
    for (const [k, v] of Object.entries({ activity_name: `降級${n}`, expected_attendees: '2', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
    await f.locator('button[type=submit]').tap();
    await f.locator('.message').filter({ hasText: /登記已儲存/ }).waitFor();
    assert.equal((await expected(1, date)).length, 1);
    await page.locator('#search-form [name=date]').fill(date);
    await page.locator('#search-form button').tap();
    await page.locator('.room').first().filter({ hasText: '已占用時段（1 筆）' }).waitFor();
    assert.deepEqual(errors, []);
    await context.close();
  });
}
