// 公開網址前端驗收（會寫入少量假資料並取消自己建立的登記）。
// 執行：BASE_URL=https://... QA_LEDGER=<專案外的 json 路徑> PLAYWRIGHT_DIR=... [BROWSER=webkit] [SHOTS=...] node --test tests/public.test.mjs
// QA_LEDGER 存本次登記編號與管理碼供清理，勿放進專案或版控。不使用管理者密碼。
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';

const BASE = process.env.BASE_URL?.replace(/\/$/, '');
const LEDGER = process.env.QA_LEDGER;
if (!BASE || !LEDGER) throw new Error('需要 BASE_URL 與 QA_LEDGER');
const pw = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? process.cwd(), 'package.json'))('playwright-core');
const engine = process.env.BROWSER ?? 'chromium';
const RUN = `QA公開驗收-${engine}-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ledger = () => (existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : []);
const save = (list) => writeFileSync(LEDGER, JSON.stringify(list, null, 1));

async function api(url, options = {}) {
  const r = await fetch(BASE + '/api' + url, { signal: AbortSignal.timeout(30000), ...options });
  const t = await r.text();
  let body = null;
  try { body = JSON.parse(t); } catch { /* 非 JSON */ }
  return { status: r.status, body, text: t };
}
/** 只讀請求遇短暫喚醒或重啟時重試 */
async function read(url) {
  for (let i = 0; ; i++) {
    const r = await api(url).catch((e) => ({ status: 0, text: e.name }));
    if ((r.status && r.status < 500) || i >= 8) return r;
    await sleep(5000);
  }
}
const occupied = async (date) => (await read('/availability?date=' + date)).body.map((r) => r.occupied);

let browser;
const days = [];
/** 找兩間教室整天皆空的遠期日期，避免碰到他人資料 */
async function freshDate() {
  for (let i = 0; i < 40; i++) {
    const d = new Date(Date.UTC(2037, engine === 'webkit' ? 6 : 2, 1 + Math.floor(Math.random() * 100))).toISOString().slice(0, 10);
    if (!days.includes(d) && (await occupied(d)).every((o) => o.length === 0)) { days.push(d); return d; }
  }
  throw new Error('找不到空白日期');
}

async function cleanup() {
  const list = ledger();
  for (const item of list.filter((x) => x.run === RUN && !x.cancelled)) {
    for (let i = 0; i < 8; i++) {
      const r = await api('/bookings/' + item.id, { method: 'DELETE', headers: { 'X-Booking-Code': item.code } }).catch(() => ({ status: 0 }));
      if (r.status === 204) { item.cancelled = true; break; }
      await sleep(5000);
    }
  }
  save(list);
  return list.filter((x) => x.run === RUN);
}

before(async () => {
  assert.equal((await read('/health')).status, 200);
  browser = engine === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ channel: 'chrome' });
});
after(async () => { await cleanup(); await browser?.close(); }, { timeout: 120000 });

async function open({ width = 390, reducedMotion = 'no-preference', init, block } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  const seen = { errors: [], requests: [], bad: [], posts: 0 };
  page.on('pageerror', (e) => seen.errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  page.on('request', (r) => { seen.requests.push(r.url()); if (r.method() === 'POST') seen.posts++; });
  const pending = [];
  page.on('response', (r) => {
    if (r.status() >= 500) seen.bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`);
    if (r.request().method() === 'POST' && r.url() === BASE + '/api/bookings' && r.status() === 201) {
      pending.push(r.json().then((b) => save([...ledger(), { run: RUN, id: b.id, code: b.management_code, cancelled: false }])).catch(() => {}));
    }
  });
  if (block) await page.route(block, (r) => r.abort());
  const started = Date.now();
  await page.goto(BASE, { timeout: 60000 });
  await page.locator('.room').first().waitFor({ timeout: 60000 });
  seen.loadMs = Date.now() - started;
  const close = async () => { await Promise.all(pending); await context.close(); };
  return { page, context, seen, close };
}
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `public-${engine}-${name}.png`), fullPage: true });
const form = (page, id) => ({ el: (n) => page.locator(`#${id} [name="${n}"]`), msg: page.locator(`#${id} .message`), submit: page.locator(`#${id} button[type=submit]`) });
const says = (loc, re) => loc.filter({ hasText: re }).waitFor();
async function fill(page, id, values) {
  const f = form(page, id);
  for (const [k, v] of Object.entries(values)) {
    if (['room_id', 'from', 'to'].includes(k)) await f.el(k).selectOption(String(v)); else await f.el(k).fill(String(v));
  }
  return f;
}
const person = { name: 'QA假代號', contact: 'qa@example.invalid' };
async function scheduleDate(page, date) {
  const box = page.locator('#schedule');
  // 測試用 WebKit 沒有原生日期欄，改以一次設值並發事件
  if (engine === 'webkit') {
    await box.locator('.sc-date').evaluate((el, v) => { el.value = v; for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true })); }, date);
  } else {
    await box.locator('.sc-date').fill(date);
    await box.locator('.sc-date').blur();
  }
  await box.locator('.sc-table').filter({ hasText: `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（` }).waitFor();
  return box;
}

async function layout(page, label, t) {
  const r = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const small = [], under44 = [], zoom = [], wide = [];
    for (const el of document.querySelectorAll('a,button,input,select,summary')) {
      const target = el.type === 'checkbox' ? el.closest('label') : el;
      const b = target.getBoundingClientRect();
      if (!el.checkVisibility() || !b.width) continue;
      const id = el.tagName + ':' + (el.name || el.textContent.trim().slice(0, 12));
      if (b.height < 24 || b.width < 24) small.push(id); else if (b.height < 43.5) under44.push(`${id} ${Math.round(b.height)}`);
      if ((b.right > width + 1 || b.left < -1) && !target.closest('.sc-scroll')) wide.push(id);
      if (/INPUT|SELECT/.test(el.tagName) && el.type !== 'checkbox' && parseFloat(getComputedStyle(el).fontSize) < 16) zoom.push(id);
    }
    return { overflow: document.documentElement.scrollWidth - width, small, zoom, wide, under44 };
  });
  const { under44, ...hard } = r;
  if (under44.length) t.diagnostic(`${label} 低於 44px：${under44.join('、')}`);
  assert.deepEqual(hard, { overflow: 0, small: [], zoom: [], wide: [] }, label);
}

for (const width of [320, 375, 390, 430]) {
  test(`版面 ${width}px：首頁、單日與一週課表、示意卡、管理入口（不寫入）`, { timeout: 120000 }, async (t) => {
    const { page, seen, close } = await open({ width });
    const box = page.locator('#schedule');
    await box.locator('.sc-table').waitFor();
    await layout(page, '單日', t);
    await shot(page, `day-${width}`);
    await box.getByRole('button', { name: '一週' }).tap();
    await box.locator('.sc-week-view').waitFor();
    await layout(page, '一週', t);
    await shot(page, `week-${width}`);
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await page.locator('.rv-button').first().waitFor();
    await page.locator('#admin summary').tap();
    await layout(page, '示意卡與管理入口', t);
    assert.equal(await page.locator('#admin-content').isVisible(), false);
    t.diagnostic(`首次載入 ${seen.loadMs}ms；5xx：${seen.bad.join(',') || '無'}`);
    assert.deepEqual(seen.errors, []);
    assert.equal(seen.posts, 0);
    await close();
  });
}

test('課表選格→錯誤→成功→重新整理→查找→修改（含衝突）→取消', { timeout: 180000 }, async (t) => {
  const date = await freshDate();
  const { page, seen, close } = await open({ width: 375 });
  let box = await scheduleDate(page, date);
  await box.getByRole('button', { name: /教室 B .* 14:00–14:30 可登記/ }).tap();
  const f = form(page, 'booking-form');
  assert.deepEqual(await Promise.all(['room_id', 'date', 'from', 'to'].map((k) => f.el(k).inputValue())), ['2', date, '14:00', '14:30']);
  await fill(page, 'booking-form', { activity_name: `${RUN}-甲`, expected_attendees: 13, ...person });
  await f.submit.tap();
  await says(f.msg, /超過教室容量（12 人）/);
  assert.equal(await f.el('activity_name').inputValue(), `${RUN}-甲`);
  assert.equal((await occupied(date))[1].length, 0);
  await layout(page, '容量錯誤', t); await shot(page, 'error');
  await f.el('expected_attendees').fill('12');
  await f.submit.tap();
  await page.locator('#receipt').waitFor();
  await says(f.msg, /登記已儲存/);
  await layout(page, '成功收據', t); await shot(page, 'receipt');
  const id = await page.locator('#receipt-id').innerText();
  const code = await page.locator('#receipt-code').innerText();
  await box.locator('.sc-name').filter({ hasText: `${RUN}-甲` }).waitFor();
  // 第二筆自有登記，供衝突測試
  await fill(page, 'booking-form', { activity_name: `${RUN}-乙`, from: '16:00', to: '17:00' });
  await f.submit.tap();
  await box.locator('.sc-name').filter({ hasText: `${RUN}-乙` }).waitFor();
  await fill(page, 'booking-form', { activity_name: `${RUN}-重疊`, from: '16:30', to: '17:30' });
  await f.submit.tap();
  await says(f.msg, /已被登記/);

  await page.reload();
  box = await scheduleDate(page, date);
  await box.locator('.sc-name').filter({ hasText: `${RUN}-甲` }).waitFor();
  const publicText = (await read(`/availability?date=${date}`)).text + (await read(`/bookings?date=${date}`)).text;
  assert.doesNotMatch(publicText, /QA假代號|example\.invalid|management|contact|registrant/);
  assert.doesNotMatch(await box.innerText(), /QA假代號|example\.invalid/);

  const l = await fill(page, 'lookup-form', { id, code: 'qa-wrong' });
  await l.submit.tap();
  await says(l.msg, /管理碼錯誤/);
  await l.el('code').fill(code);
  await l.submit.tap();
  await page.locator('#edit-form').waitFor();
  const e = form(page, 'edit-form');
  await layout(page, '修改表單', t); await shot(page, 'edit');
  await fill(page, 'edit-form', { from: '16:00', to: '15:00' });
  await e.submit.tap(); await says(e.msg, /開始須早於結束/);
  await fill(page, 'edit-form', { from: '16:30', to: '17:30' });
  await e.submit.tap(); await says(e.msg, /已被登記/);
  await fill(page, 'edit-form', { from: '17:00', to: '18:00', activity_name: `${RUN}-甲改` });
  await e.submit.tap(); await says(e.msg, /修改已儲存/);
  await box.locator('.sc-name').filter({ hasText: `${RUN}-甲改` }).waitFor();
  const after = (await occupied(date))[1].map((o) => `${o.start_at.slice(11)}-${o.end_at.slice(11)}`);
  assert.deepEqual(after, ['16:00-17:00', '17:00-18:00']);
  await page.locator('#cancel-booking').tap();
  await says(l.msg, /已取消/);
  await box.locator('.sc-name').filter({ hasText: `${RUN}-甲改` }).waitFor({ state: 'detached' });
  await l.submit.tap(); await says(l.msg, /已取消/);
  assert.equal(await page.locator('#edit-form').isVisible(), false);
  assert.equal((await occupied(date))[1].length, 1);
  await shot(page, 'cancelled');
  t.diagnostic(`日期 ${date}；5xx：${seen.bad.join(',') || '無'}`);
  assert.deepEqual(seen.errors, []);
  await close();
});

test('降級：減少動態＋視覺模組下載失敗仍可登記；按鈕前不下載 3D', { timeout: 120000 }, async (t) => {
  const date = await freshDate();
  const first = await open({ reducedMotion: 'reduce' });
  await first.page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
  await first.page.locator('.rv-button').first().tap();
  await first.page.locator('.rv-card[data-state="reduced-motion"]').waitFor();
  assert.ok(!first.seen.requests.some((u) => /vendor\/three|vendor\/motion|visuals\/scene/.test(u)));
  await first.close();
  const { page, seen, close } = await open({ reducedMotion: 'reduce', block: '**/visuals/**' });
  assert.equal(await page.locator('#schedule').isVisible(), false);
  const f = await fill(page, 'booking-form', { room_id: 1, date, from: '10:00', to: '10:30', activity_name: `${RUN}-降級`, expected_attendees: 1, ...person });
  await f.submit.tap();
  await says(f.msg, /登記已儲存/);
  await page.locator('#search-form [name=date]').fill(date);
  await page.locator('#search-form button').tap();
  await page.locator('.room').first().filter({ hasText: '已占用時段（1 筆）' }).waitFor();
  t.diagnostic(`日期 ${date}`);
  assert.deepEqual(seen.errors, []);
  await close();
});

for (const [label, options, state] of [
  ['一般情況', {}, null],
  ['無 WebGL 2（腳本模擬）', { init: () => { const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? null : o.call(this, t, ...a); }; } }, 'no-webgl2'],
  ['Three.js 與 Motion 下載失敗', { block: '**/visuals/vendor/**' }, 'failed|no-webgl2|low-power'],
]) {
  test(`3D ${label}（不寫入）`, { timeout: 90000 }, async (t) => {
    const { page, seen, close } = await open(options);
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await page.locator('.rv-button').first().tap();
    await page.waitForFunction(() => !['idle', 'loading'].includes(document.querySelector('.rv-card').dataset.state));
    const got = await page.locator('.rv-card').getAttribute('data-state');
    t.diagnostic(`3D 狀態 ${got}`);
    if (state) assert.match(got, new RegExp(`^(${state})$`)); else assert.ok(['ready', 'no-webgl2', 'low-power'].includes(got), got);
    await shot(page, '3d-' + (state?.split('|')[0] ?? 'normal'));
    await page.locator('#schedule .sc-table').waitFor();
    assert.deepEqual(seen.errors, []);
    assert.equal(seen.posts, 0);
    await close();
  });
}

test('網路錯誤狀態（瀏覽器端攔截，不送到伺服器）：502–504、離線', { timeout: 120000 }, async (t) => {
  const { page, context, close } = await open({ width: 320 });
  const f = await fill(page, 'booking-form', { room_id: 1, date: '2037-12-01', from: '10:00', to: '10:30', activity_name: '不會送出', expected_attendees: 1, ...person });
  for (const status of [502, 503, 504]) {
    let hits = 0;
    await page.route('**/api/bookings', (r) => { hits++; return r.fulfill({ status, body: '' }); });
    await f.submit.tap();
    await says(f.msg, /喚醒.*先查詢.*是否已登記/);
    await sleep(1500);
    assert.equal(hits, 1);
    await page.unroute('**/api/bookings');
    await fill(page, 'booking-form', { activity_name: `不會送出${status}` });
  }
  await layout(page, '喚醒錯誤', t);
  await context.setOffline(true);
  await f.submit.tap();
  await says(f.msg, /連線中斷/);
  assert.equal(await f.el('activity_name').inputValue(), '不會送出504');
  await shot(page, 'offline');
  await close();
});

// 動態版（不寫入）
for (const width of [320, 375]) {
  test(`動態版 ${width}px：點擊區 ≥44px、內容顯示、日期同步、浮動導覽、暫停`, { timeout: 120000 }, async () => {
    const { page, seen, close } = await open({ width });
    const small = new Set(), stuck = new Set();
    let overflow = 0;
    const sample = async () => {
      const r = await page.evaluate(() => {
        const small = [];
        for (const el of document.querySelectorAll('a,button,input,select,summary')) {
          const target = el.type === 'checkbox' ? el.closest('label') : el;
          if (!el.checkVisibility({ visibilityProperty: true })) continue;
          const b = target.getBoundingClientRect();
          if (b.width && (b.width < 43.5 || b.height < 43.5)) small.push(`${el.tagName} ${el.name || el.textContent.trim().slice(0, 8)} ${b.width.toFixed(1)}x${b.height.toFixed(1)}`);
        }
        return { small, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      r.small.forEach((x) => small.add(x)); overflow = Math.max(overflow, r.overflow);
    };
    for (let i = 0; i < 20; i++) { await sample(); await sleep(60); }
    const frame = () => page.evaluate(() => document.querySelector('.fx-sphere').toDataURL());
    const pause = page.locator('.fx-pause');
    const a = await frame(); await sleep(500); assert.notEqual(await frame(), a);
    await pause.tap(); await sleep(300); const b = await frame(); await sleep(600); assert.equal(await frame(), b);
    await shot(page, `motion-top-${width}`);
    for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += 500) {
      await page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y); await sample(); await sleep(1600);
      (await page.evaluate(() => [...document.querySelectorAll('main h2, main form, main .room, .section-heading')].filter((el) => {
        const r = el.getBoundingClientRect();
        if (!el.checkVisibility() || r.bottom < 40 || r.top > innerHeight - 40) return false;
        for (let n = el; n; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.99) return true;
        return false;
      }).map((el) => el.id || el.textContent.trim().slice(0, 12)))).forEach((x) => stuck.add(x));
    }
    await page.evaluate(() => scrollBy({ top: -300, behavior: 'instant' })); await sleep(900);
    await page.locator('.masthead nav').getByRole('link', { name: '預約' }).tap(); await sleep(1800);
    assert.match(page.url(), /#booking$/);
    await page.locator('#search-form [name=date]').evaluate((el) => { el.value = '2037-12-15'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => [...document.querySelectorAll('.room-date')].every((x) => x.textContent === '查詢日期：2037-12-15') && document.querySelector('#schedule .sc-date').value === '2037-12-15' && document.querySelector('#booking-form [name=date]').value === '2037-12-15');
    assert.deepEqual({ small: [...small], overflow, stuck: [...stuck], errors: seen.errors, posts: seen.posts }, { small: [], overflow: 0, stuck: [], errors: [], posts: 0 });
    await close();
  });
}
test('動態版：減少動態不下載 Motion／Three；Motion-fx 下載失敗內容仍在', { timeout: 90000 }, async () => {
  const quiet = await open({ reducedMotion: 'reduce' });
  await quiet.page.locator('#schedule .sc-table').waitFor(); await sleep(1500);
  assert.ok(!quiet.seen.requests.some((u) => /vendor\/(motion|three)|visuals\/scene/.test(u)));
  assert.equal(await quiet.page.locator('.fx-pause, .fx-char').count(), 0);
  await quiet.close();
  const broken = await open({ block: '**/vendor/motion-fx.js' });
  await broken.page.locator('#booking-title').scrollIntoViewIfNeeded(); await sleep(1500);
  assert.equal(await broken.page.evaluate(() => [...document.querySelectorAll('main *')].filter((e) => e.style.opacity === '0').length), 0);
  assert.deepEqual(broken.seen.errors, []);
  await broken.close();
});

// 200% 放大（不寫入）：文字放大＝根字級加倍；版面放大＝CSS 寬度減半（1280→640、750→375）
for (const [label, width, textScale] of [['文字 200%', 320, true], ['文字 200%', 375, true], ['版面 200%（1280 視窗）', 640, false], ['版面 200%（750 視窗）', 375, false]]) {
  test(`200% ${label} ${width}px：無整頁橫向捲動、內容不被裁掉、控制項可捲到並可點`, { timeout: 120000 }, async (t) => {
    const { page, seen, close } = await open({ width, reducedMotion: 'reduce' });
    if (textScale) await page.addStyleTag({ content: 'html { font-size: 32px !important; }' });
    await page.locator('#schedule .sc-table').waitFor();
    await page.locator('#schedule').getByRole('button', { name: '一週' }).tap();
    await page.locator('.sc-week-view').waitFor();
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await page.locator('#admin summary').tap();
    await sleep(800);
    const result = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const clipped = [], covered = [], offscreen = [];
      for (const el of document.querySelectorAll('h1,h2,h3,label,button,a,summary,p,input,select')) {
        if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('.sc-scroll')) continue;
        const s = getComputedStyle(el);
        const id = el.tagName + ' ' + (el.name || el.textContent.trim().slice(0, 10));
        if (!/INPUT|SELECT/.test(el.tagName) && ['hidden', 'clip'].includes(s.overflowX) && el.scrollWidth > el.clientWidth + 1) clipped.push(id);
        const b = el.getBoundingClientRect();
        if (b.width && (b.right > width + 1 || b.left < -1)) offscreen.push(id);
      }
      for (const el of document.querySelectorAll('main button, main input, main select, main summary')) {
        if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('.sc-scroll')) continue;
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        const target = el.closest('label') ?? el;
        if (!hit || !(target.contains(hit) || hit.contains(el))) covered.push(el.tagName + ' ' + (el.name || el.textContent.trim().slice(0, 10)));
      }
      return { overflow: document.documentElement.scrollWidth - width, clipped, offscreen, covered, rootFont: getComputedStyle(document.documentElement).fontSize };
    });
    t.diagnostic(`根字級 ${result.rootFont}`);
    delete result.rootFont;
    await page.evaluate(() => scrollTo(0, 0)); await sleep(300);
    await shot(page, `zoom-${textScale ? 'text' : 'layout'}-${width}`);
    assert.deepEqual(result, { overflow: 0, clipped: [], offscreen: [], covered: [] });
    assert.deepEqual(seen.errors, []);
    assert.equal(seen.posts, 0);
    await close();
  });
}

test('清理：本次建立的登記全部取消，公開清單不再出現', { timeout: 120000 }, async (t) => {
  const mine = await cleanup();
  t.diagnostic(`建立 ${mine.length} 筆：#${mine.map((x) => x.id).join('、#')}`);
  assert.ok(mine.every((x) => x.cancelled), '仍有未取消的登記');
  for (const d of days) assert.ok(!(await read('/bookings?date=' + d)).text.includes(RUN), `${d} 仍有本次登記（可能回應遺失）`);
});
