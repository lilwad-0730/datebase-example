// M1、M3–M6 輔助驗收（瀏覽器模擬，不等於手機實機）。
// 執行：MYSQL_HOME=... PLAYWRIGHT_DIR=<含 node_modules/playwright-core 的目錄> node --test tests/browser.test.mjs
// 選用：BROWSER=webkit、SHOTS=<截圖資料夾>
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
async function open({ width = 390, reducedMotion = 'no-preference', init, block } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true,
    deviceScaleFactor: 2, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const seen = { requests: [], errors: [] };
  page.on('request', (r) => seen.requests.push(r.url()));
  page.on('pageerror', (e) => seen.errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  if (block) await page.route(block, (r) => r.abort());
  await page.goto(env.base);
  await page.locator('.room').first().waitFor();
  return { page, context, seen };
}
const form = (page, id) => ({
  el: (name) => page.locator(`#${id} [name="${name}"]`),
  msg: page.locator(`#${id} .message`),
  submit: page.locator(`#${id} button[type=submit]`),
});
async function fill(page, id, v) {
  const f = form(page, id);
  for (const [k, x] of Object.entries(v)) {
    if (['room_id', 'from', 'to'].includes(k)) await f.el(k).selectOption(String(x)); else await f.el(k).fill(String(x));
  }
  return f;
}
const data = (date, extra = {}) => ({ room_id: 1, date, from: '14:00', to: '15:00', activity_name: '手機流程', expected_attendees: 5, name: '代號甲', contact: 'a@example.invalid', ...extra });
const waitText = (loc, re) => loc.filter({ hasText: re }).waitFor();
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${engine}-${name}.png`), fullPage: true });

// 硬性門檻：點擊目標至少 24px（WCAG 2.5.8）；低於 44px 只記錄為建議。
async function layout(page, label, t) {
  const r = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const small = [], zoom = [], wide = [], under44 = [];
    for (const el of document.querySelectorAll('a,button,input,select,summary')) {
      const target = el.type === 'checkbox' ? el.closest('label') : el;
      const b = target.getBoundingClientRect();
      if (!el.checkVisibility() || !b.width) continue;
      const id = el.tagName + ':' + (el.name || el.textContent.trim().slice(0, 15));
      const size = `${id} ${Math.round(b.width)}x${Math.round(b.height)}`;
      if (b.height < 24 || b.width < 24) small.push(size);
      else if (b.height < 43.5) under44.push(size);
      if (b.right > width + 1 || b.left < -1) {
        let clipped = false;
        for (let parent = target.parentElement; parent; parent = parent.parentElement) {
          const bounds = parent.getBoundingClientRect();
          if (['auto', 'scroll'].includes(getComputedStyle(parent).overflowX)
            && parent.scrollWidth > parent.clientWidth
            && bounds.left >= -1 && bounds.right <= width + 1) {
            clipped = true;
            break;
          }
        }
        if (!clipped) wide.push(id);
      }
      if (/INPUT|SELECT/.test(el.tagName) && el.type !== 'checkbox' && parseFloat(getComputedStyle(el).fontSize) < 16) zoom.push(id);
    }
    return { overflow: Math.max(document.documentElement.scrollWidth, window.innerWidth) - width, small, zoom, wide, under44 };
  });
  const { under44, ...hard } = r;
  if (under44.length) t.diagnostic(`${label} 低於 44px：${under44.join('、')}`);
  assert.deepEqual(hard, { overflow: 0, small: [], zoom: [], wide: [] }, label);
}

for (const width of [320, 360, 390, 430]) {
  test(`M1 ${width}px：全流程版面、點擊尺寸、無水平捲動`, { timeout: 60000 }, async (t) => {
    const date = `2032-02-${String(width / 10 - 20).padStart(2, '0').slice(-2)}`;
    const { page, context, seen } = await open({ width });
    await layout(page, '首頁', t);
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await page.locator('.rv-button').first().waitFor();
    await layout(page, '示意卡', t);
    const f = await fill(page, 'booking-form', data(date, { activity_name: 'W'.repeat(150), name: 'N'.repeat(120), contact: 'c'.repeat(255) }));
    await f.submit.tap();
    await page.locator('#receipt').waitFor();
    await layout(page, '成功頁', t);
    await shot(page, `receipt-${width}`);
    await page.locator('#use-receipt').tap();
    await page.locator('#edit-form').waitFor();
    await layout(page, '修改表單', t);
    await fill(page, 'search-form', { date });
    await page.locator('#search-form button').tap();
    await waitText(page.locator('#search-message'), /找到/);
    for (const s of await page.locator('.room summary').filter({ hasText: '已占用' }).all()) await s.tap();
    await layout(page, '長字串占用清單', t);
    await page.locator('#admin summary').tap();
    await page.locator('#admin-login input').fill(env.admin);
    await page.locator('#admin-login button').tap();
    await page.locator('#admin-content').waitFor();
    await layout(page, '管理頁', t);
    await shot(page, `all-${width}`);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}

test('M3/M5 查詢→選時段→登記→重新整理→修改→取消，逐步核對資料庫；另一桌面瀏覽器可見', { timeout: 60000 }, async () => {
  const date = '2032-03-01';
  const { page, context, seen } = await open();
  assert.equal(await page.locator('#booking-form [name=date]').getAttribute('type'), 'date');
  await fill(page, 'search-form', { date, room_id: 1 });
  await page.locator('#search-form button').tap();
  await page.locator('.room').getByRole('button', { name: '選用時段' }).first().tap();
  const f = form(page, 'booking-form');
  assert.deepEqual([await f.el('date').inputValue(), await f.el('from').inputValue(), await f.el('to').inputValue()], [date, '08:00', '08:30']);
  await fill(page, 'booking-form', data(date, { expected_attendees: 25 }));
  await f.submit.tap();
  await waitText(f.msg, /容量/);
  await f.msg.scrollIntoViewIfNeeded();
  assert.equal(await f.el('activity_name').inputValue(), '手機流程');
  assert.equal(await f.el('contact').inputValue(), 'a@example.invalid');
  await f.el('expected_attendees').fill('24');
  await f.submit.tap();
  await page.locator('#receipt').waitFor();
  const id = await page.locator('#receipt-id').innerText();
  const code = await page.locator('#receipt-code').innerText();
  const get = async () => (await sql('SELECT * FROM bookings WHERE id=?', [id]))[0];
  assert.equal((await get()).start_at, `${date} 06:00:00`);

  const desktop = await browser.newPage();
  await desktop.goto(env.base);
  await desktop.locator('.room').first().waitFor();
  await desktop.locator('#search-form [name=date]').fill(date);
  await desktop.locator('#search-form button').click();
  await waitText(desktop.locator('.room').first(), /已占用時段（1 筆）/);
  await desktop.close();

  await page.reload();
  const l = await fill(page, 'lookup-form', { id, code });
  await l.submit.tap();
  const e = form(page, 'edit-form');
  await page.locator('#edit-form').waitFor();
  assert.equal(await e.el('from').inputValue(), '14:00');
  await e.el('from').selectOption('16:00'); await e.el('to').selectOption('15:00');
  await e.submit.tap();
  await waitText(e.msg, /開始須早於結束/);
  assert.equal(await e.el('from').inputValue(), '16:00');
  await e.el('to').selectOption('17:00'); await e.el('activity_name').fill('改過的活動');
  await e.submit.tap();
  await waitText(e.msg, /修改已儲存/);
  assert.deepEqual([(await get()).start_at, (await get()).activity_name], [`${date} 08:00:00`, '改過的活動']);
  await page.locator('#cancel-booking').tap();
  await waitText(l.msg, /已取消/);
  assert.equal((await get()).status, 'cancelled');
  await l.submit.tap();
  await waitText(l.msg, /已取消/);
  assert.equal(await page.locator('#edit-form').isVisible(), false);
  await fill(page, 'lookup-form', { code: 'bad' });
  await l.submit.tap();
  await waitText(l.msg, /管理碼錯誤/);
  assert.deepEqual(seen.errors, []);
  await context.close();
});

test('M4 送出中停用按鈕、連點只一筆；離線有提示、保留輸入、可重送', { timeout: 60000 }, async () => {
  const date = '2032-03-02';
  const { page, context } = await open();
  let posts = 0;
  await page.route('**/api/bookings', async (r) => { posts++; await new Promise((s) => setTimeout(s, 800)); await r.continue(); });
  const f = await fill(page, 'booking-form', data(date));
  await f.submit.evaluate((b) => { b.click(); b.click(); b.form.requestSubmit(); });
  assert.equal(await f.submit.isDisabled(), true);
  await page.locator('#receipt').waitFor();
  assert.equal(posts, 1);
  assert.equal((await sql("SELECT COUNT(*) n FROM bookings WHERE start_at=?", [date + ' 06:00:00']))[0].n, 1);
  await page.unroute('**/api/bookings');
  await fill(page, 'booking-form', { activity_name: '離線測試', from: '16:00', to: '17:00' });
  await context.setOffline(true);
  await f.submit.tap();
  await waitText(f.msg, /連線中斷/);
  assert.equal(await f.el('activity_name').inputValue(), '離線測試');
  assert.equal(await f.submit.isEnabled(), true);
  await context.setOffline(false);
  await f.submit.tap();
  await waitText(f.msg, /登記已儲存/);
  await context.close();
});

test('M4 伺服器無回應時 35 秒內應提示並解除停用', { timeout: 60000 }, async () => {
  const { page, context } = await open();
  let posts = 0;
  await page.route('**/api/bookings', () => { posts++; });
  const f = await fill(page, 'booking-form', data('2032-03-03'));
  await f.submit.tap();
  await page.waitForTimeout(35000);
  const state = { disabled: await f.submit.isDisabled(), message: await f.msg.innerText() };
  assert.ok(!state.disabled, JSON.stringify(state));
  assert.match(state.message, /逾時.*先查詢.*是否已登記/);
  assert.equal(await f.el('activity_name').inputValue(), '手機流程');
  assert.equal(posts, 1, '不得自動重送');
  await context.close();
});

test('M4 回應遺失（資料已寫入）：提示先查詢、不自動重送、只有一筆', { timeout: 60000 }, async () => {
  const { page, context } = await open();
  let posts = 0;
  await page.route('**/api/bookings', async (r) => { posts++; await r.fetch(); });
  const f = await fill(page, 'booking-form', data('2032-03-07'));
  await f.submit.tap();
  await f.msg.filter({ hasText: /逾時/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(2000);
  assert.equal(posts, 1);
  assert.equal(await f.submit.isEnabled(), true);
  assert.equal((await sql("SELECT COUNT(*) n FROM bookings WHERE start_at='2032-03-07 06:00:00'"))[0].n, 1);
  await context.close();
});

test('M4 查詢無回應：逾時提示且按鈕恢復', { timeout: 60000 }, async () => {
  const { page, context } = await open();
  await page.route('**/api/availability?*', () => {});
  await page.locator('#search-form button').tap();
  await page.locator('#search-message').filter({ hasText: /逾時/ }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#search-form button').isEnabled(), true);
  await context.close();
});

test('管理網頁：新增、修改、停用教室、登記者、代為取消；錯誤密碼', { timeout: 60000 }, async () => {
  const { page, context, seen } = await open();
  await page.locator('#admin summary').tap();
  await page.locator('#admin-login input').fill('wrong');
  await page.locator('#admin-login button').tap();
  await waitText(page.locator('#admin-login .message'), /密碼錯誤/);
  assert.equal(await page.locator('#admin-content').isVisible(), false);
  await page.locator('#admin-login input').fill(env.admin);
  await page.locator('#admin-login button').tap();
  const r = await fill(page, 'room-form', { name: '網頁新教室', location: '5F', capacity: 8, equipment: '白板' });
  await r.submit.tap();
  await waitText(r.msg, /已儲存/);
  const get = async () => (await sql("SELECT * FROM rooms WHERE name LIKE '網頁新教室%'"))[0];
  const id = (await get()).id;
  await page.waitForFunction((v) => document.getElementById('admin-rooms').value === v, String(id));
  await fill(page, 'room-form', { capacity: 9 });
  await r.submit.tap();
  await page.waitForFunction(() => document.querySelector('#room-form .message').textContent === '教室已儲存。');
  await page.waitForTimeout(300);
  assert.equal((await get()).capacity, 9);
  const b = await fill(page, 'booking-form', data('2032-03-04', { room_id: id }));
  await b.submit.tap();
  await page.locator('#receipt').waitFor();
  const bookingId = await page.locator('#receipt-id').innerText();
  await r.el('is_active').uncheck();
  await r.submit.tap();
  await page.waitForTimeout(800);
  assert.equal((await get()).is_active, 0);
  assert.equal(await page.locator(`#booking-form [name=room_id] option[value="${id}"]`).count(), 0);
  await page.locator('#use-receipt').tap();
  const e = form(page, 'edit-form');
  await page.locator('#edit-form').waitFor();
  await e.submit.tap();
  await waitText(e.msg, /停用.*只能取消/);
  const g = await fill(page, 'registrant-form', { name: '網頁登記者', contact: 'w@example.invalid' });
  await g.submit.tap();
  await waitText(page.locator('#admin-registrants'), /網頁登記者/);
  const c = await fill(page, 'admin-cancel', { id: bookingId });
  await c.submit.tap();
  await waitText(c.msg, /已取消/);
  assert.equal((await sql('SELECT status FROM bookings WHERE id=?', [bookingId]))[0].status, 'cancelled');
  assert.deepEqual(seen.errors, []);
  await context.close();
});

test('R6 管理網頁列出停用教室既有登記、可代取消、清單刷新', { timeout: 60000 }, async (t) => {
  await env.api('/bookings', { method: 'POST', data: { room_id: 2, activity_name: '停用前既有活動', expected_attendees: 2, start_at: '2032-03-05T10:00', end_at: '2032-03-05T11:00', registrant: { name: 'x', contact: 'y' } } });
  await env.api('/rooms/2', { method: 'DELETE', admin: true });
  const { page, context } = await open();
  await page.locator('#admin summary').tap();
  await page.locator('#admin-login input').fill(env.admin);
  await page.locator('#admin-login button').tap();
  await page.locator('#admin-content').waitFor();
  await page.locator('#admin-rooms').selectOption('2');
  const item = page.locator('#inactive-bookings li').filter({ hasText: '停用前既有活動' });
  await item.waitFor();
  const [{ id }] = await sql("SELECT id FROM bookings WHERE activity_name='停用前既有活動'");
  assert.match(await item.innerText(), new RegExp(`#${id} 示範教室 B.*2032-03-05 10:00–11:00`, 's'));
  await layout(page, '停用教室清單', t);
  await shot(page, 'disabled-room');
  await item.getByRole('button').tap();
  assert.equal(await page.locator('#admin-cancel [name=id]').inputValue(), String(id));
  await page.locator('#admin-cancel button').tap();
  await item.waitFor({ state: 'detached' });
  assert.equal((await sql('SELECT status FROM bookings WHERE id=?', [id]))[0].status, 'cancelled');
  // 停用與啟用教室後清單即時刷新
  await env.api('/bookings', { method: 'POST', data: { room_id: 1, activity_name: '刷新檢查活動', expected_attendees: 2, start_at: '2032-03-08T10:00', end_at: '2032-03-08T11:00', registrant: { name: 'x', contact: 'y' } } });
  await page.locator('#admin-rooms').selectOption('1');
  const refreshed = page.locator('#inactive-bookings li').filter({ hasText: '刷新檢查活動' });
  await page.locator('#room-form [name=is_active]').uncheck();
  await page.locator('#room-form button[type=submit]').tap();
  await refreshed.waitFor();
  await page.locator('#room-form [name=is_active]').check();
  await page.locator('#room-form button[type=submit]').tap();
  await refreshed.waitFor({ state: 'detached' });
  await context.close();
});

test('XSS 字串在公開清單以文字顯示', async () => {
  await env.api('/bookings', { method: 'POST', data: { room_id: 1, activity_name: '<img src=x onerror="window.__x=1">', expected_attendees: 2, start_at: '2032-03-06T10:00', end_at: '2032-03-06T11:00', registrant: { name: 'x', contact: 'y' } } });
  const { page, context } = await open();
  await page.locator('#search-form [name=date]').fill('2032-03-06');
  await page.locator('#search-form button').tap();
  await waitText(page.locator('.room').first(), /<img src=x/);
  assert.equal(await page.evaluate(() => window.__x === undefined && !document.querySelector('.room img')), true);
  await context.close();
});

// M6
async function bookOk(page, date) {
  const f = await fill(page, 'booking-form', data(date));
  await f.submit.tap();
  await waitText(f.msg, /登記已儲存/);
  await page.locator('#search-form [name=date]').fill(date);
  await page.locator('#search-form button').tap();
  await waitText(page.locator('.room').first(), /已占用時段（1 筆）/);
}
const threeLoaded = (seen) => seen.requests.some((u) => /vendor\/three|visuals\/scene/.test(u));
async function openPreview(page) {
  await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
  await page.locator('.rv-button').first().waitFor();
}
const cases = [
  ['減少動態效果', { reducedMotion: 'reduce' }, 'reduced-motion', '2032-04-01'],
  ['無 WebGL 2', { init: () => { const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? null : o.call(this, t, ...a); }; } }, 'no-webgl2', '2032-04-02'],
  ['Three.js 下載失敗', { block: '**/vendor/three.js', init: () => { Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 }); const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? { getExtension: () => null } : o.call(this, t, ...a); }; } }, 'failed', '2032-04-03'],
];
for (const [label, options, state, date] of cases) {
  test(`M6 ${label}：靜態替代且可查詢登記`, { timeout: 60000 }, async () => {
    const { page, context, seen } = await open(options);
    await openPreview(page);
    assert.equal(threeLoaded(seen), false, '按鈕前不得下載 3D');
    await page.locator('.rv-button').first().tap();
    await page.locator(`.rv-card[data-state="${state}"]`).waitFor({ timeout: 15000 });
    assert.equal(await page.locator('.rv-plan').isVisible(), true);
    if (state !== 'failed') assert.equal(threeLoaded(seen), false);
    if (label === '減少動態效果') assert.equal(seen.requests.some((u) => /motion-mini/.test(u)), false);
    await shot(page, 'm6-' + state);
    await bookOk(page, date);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}
for (const [label, block, date] of [['Motion 下載失敗', '**/vendor/motion-mini.js', '2032-04-04'], ['整個視覺模組下載失敗', '**/visuals/**', '2032-04-05']]) {
  test(`M6 ${label}：可查詢登記`, { timeout: 60000 }, async () => {
    const { page, context, seen } = await open({ block });
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await bookOk(page, date);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}

test('M6 一般情況：按需載入 3D；記錄是否實際繪出', { timeout: 60000 }, async (t) => {
  const { page, context, seen } = await open();
  await openPreview(page);
  assert.equal(threeLoaded(seen), false);
  await page.locator('.rv-button').first().tap();
  await page.waitForFunction(() => !['idle', 'loading'].includes(document.querySelector('.rv-card').dataset.state), null, { timeout: 15000 });
  const state = await page.locator('.rv-card').getAttribute('data-state');
  t.diagnostic(`3D 狀態：${state}；已下載 three：${threeLoaded(seen)}`);
  await shot(page, 'm6-normal');
  assert.deepEqual(seen.errors, []);
  await context.close();
});

// 休眠相容：前端重試與提示（以攔截請求模擬閘道錯誤與慢速連線）
test('喚醒：GET 遇 503 兩次後成功，共 3 次；持續 502 只試 3 次並提示', { timeout: 60000 }, async () => {
  const { page, context } = await open();
  await fill(page, 'search-form', { date: '2034-05-01', room_id: 1, from: '09:00', to: '10:00' });
  // 課表也查 availability；只攔截這次表單的教室、日期與時間範圍。
  const target = (url) => url.pathname === '/api/availability'
    && url.searchParams.get('date') === '2034-05-01'
    && url.searchParams.get('room_id') === '1'
    && url.searchParams.get('from') === '09:00'
    && url.searchParams.get('to') === '10:00';
  let hits = 0;
  await page.route(target, (r) => (++hits < 3 ? r.fulfill({ status: 503, body: '' }) : r.continue()));
  await page.locator('#search-form button').tap();
  await waitText(page.locator('#search-message'), /找到 1 間教室/);
  assert.equal(hits, 3);
  await page.unroute(target);
  hits = 0;
  await page.route(target, (r) => { hits++; return r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>bad</h1>' }); });
  await page.locator('#search-form button').tap();
  await waitText(page.locator('#search-message'), /可能仍在喚醒/);
  await page.waitForTimeout(2500);
  assert.equal(hits, 3);
  assert.equal(await page.locator('#search-form button').isEnabled(), true);
  await context.close();
});

for (const status of [502, 503, 504]) {
  test(`喚醒：POST／PUT／DELETE 遇 ${status} 不自動重送、保留輸入`, { timeout: 60000 }, async () => {
    const date = `2033-01-${status - 490}`;
    const { page, context } = await open();
    const f = await fill(page, 'booking-form', data(date));
    await f.submit.tap();
    await page.locator('#receipt').waitFor();
    await page.locator('#use-receipt').tap();
    await page.locator('#edit-form').waitFor();
    const hits = {};
    await page.route('**/api/bookings**', (r) => { const m = r.request().method(); if (m === 'GET') return r.continue(); hits[m] = (hits[m] ?? 0) + 1; return r.fulfill({ status, body: '' }); });
    await fill(page, 'booking-form', { activity_name: '閘道錯誤', from: '16:00', to: '17:00' });
    await f.submit.tap();
    await waitText(f.msg, /喚醒.*先查詢.*是否已登記/);
    assert.equal(await f.el('activity_name').inputValue(), '閘道錯誤');
    const e = form(page, 'edit-form');
    await e.submit.tap();
    await waitText(e.msg, /喚醒/);
    await page.locator('#cancel-booking').tap();
    await page.waitForTimeout(2500);
    assert.deepEqual(hits, { POST: 1, PUT: 1, DELETE: 1 });
    await context.close();
  });
}

const slow = (page, ms) => page.route('**/api/**', async (r) => { await new Promise((s) => setTimeout(s, ms)); await r.continue(); });

test('喚醒提示：慢速時出現，完成後換成結果', { timeout: 60000 }, async () => {
  const { page, context } = await open();
  await slow(page, 1500);
  await page.locator('#search-form button').tap();
  await waitText(page.locator('#search-message'), /可能正在喚醒/);
  await waitText(page.locator('#search-message'), /找到/);
  const f = await fill(page, 'booking-form', data('2033-02-01'));
  await f.submit.tap();
  await waitText(f.msg, /可能正在喚醒/);
  await waitText(f.msg, /登記已儲存/);
  await page.waitForTimeout(1000);
  assert.match(await f.msg.innerText(), /登記已儲存/);
  await context.close();
});

async function slowAdmin(action, formId, expected) {
  const { page, context } = await open();
  await page.locator('#admin summary').tap();
  await page.locator('#admin-login input').fill(env.admin);
  await page.locator('#admin-login button').tap();
  await page.locator('#admin-content').waitFor();
  const f = await action(page);
  await slow(page, 450);
  const done = page.waitForLoadState('networkidle');
  await f.submit.tap();
  await page.waitForFunction((id) => !document.querySelector(`#${id} button[type=submit]`).disabled, formId, { polling: 100 });
  await page.waitForTimeout(1500);
  await done;
  const message = await f.msg.innerText();
  await context.close();
  assert.match(message, expected, `最終訊息：「${message}」`);
}
test('慢速連線：儲存教室後成功訊息仍在', { timeout: 60000 }, () => slowAdmin(
  (page) => fill(page, 'room-form', { name: '慢速教室', location: '1F', capacity: 3 }), 'room-form', /教室已儲存/));
test('慢速連線：新增登記者後成功訊息仍在', { timeout: 60000 }, () => slowAdmin(
  (page) => fill(page, 'registrant-form', { name: '慢速登記者', contact: 'x' }), 'registrant-form', /登記者已建立/));
test('慢速連線：代為取消後成功訊息仍在', { timeout: 60000 }, async () => {
  const r = await env.api('/bookings', { method: 'POST', data: { room_id: 1, activity_name: '慢速取消', expected_attendees: 2, start_at: '2033-02-02T10:00', end_at: '2033-02-02T11:00', registrant: { name: 'x', contact: 'y' } } });
  await slowAdmin((page) => fill(page, 'admin-cancel', { id: r.body.id }), 'admin-cancel', /登記已取消/);
});

for (const width of [320, 390]) {
  test(`課表 ${width}px：單日與一週版面、占用文字化、選格帶入、登記後刷新`, { timeout: 60000 }, async (t) => {
    const date = width === 320 ? '2033-03-07' : '2033-03-14';
    await env.api('/bookings', { method: 'POST', data: { room_id: 1, activity_name: '<img src=x onerror="window.__s=1">', expected_attendees: 2, start_at: `${date}T09:00`, end_at: `${date}T10:00`, registrant: { name: '課表秘密', contact: 'sc-secret@example.invalid' } } });
    const { page, context, seen } = await open({ width });
    const box = page.locator('#schedule');
    await box.locator('.sc-table').waitFor();
    await box.locator('.sc-date').fill(date);
    await box.locator('.sc-date').blur();
    await box.locator('.sc-name').filter({ hasText: '<img' }).first().waitFor();
    assert.equal(await page.evaluate(() => window.__s === undefined && !document.querySelector('#schedule img')), true);
    assert.doesNotMatch(await box.innerText(), /課表秘密|sc-secret/);
    await layout(page, '單日課表', t);
    await shot(page, `schedule-day-${width}`);
    await box.getByRole('button', { name: /教室 A .* 14:00–14:30 可登記/ }).tap();
    const f = form(page, 'booking-form');
    assert.deepEqual([await f.el('room_id').inputValue(), await f.el('date').inputValue(), await f.el('from').inputValue(), await f.el('to').inputValue()], ['1', date, '14:00', '14:30']);
    await fill(page, 'booking-form', { activity_name: '課表登記', expected_attendees: 2, name: 'n', contact: 'c' });
    await f.submit.tap();
    await box.locator('.sc-name').filter({ hasText: '課表登記' }).waitFor();
    await box.getByRole('button', { name: '一週' }).tap();
    await box.locator('.sc-week-view').waitFor();
    assert.equal(await box.locator('thead th').count(), 8);
    await layout(page, '一週課表', t).catch((e) => { throw e; });
    await shot(page, `schedule-week-${width}`);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}
