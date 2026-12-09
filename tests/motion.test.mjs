// 動態外觀驗收：點擊區、內容可見性、浮動導覽、鍵盤焦點、暫停／減少動態／模組失敗、文字對比。
// 執行方式同 browser.test.mjs（MYSQL_HOME、PLAYWRIGHT_DIR，選用 BROWSER=webkit、SHOTS）。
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = async (q, a = []) => (await env.db.query(q, a))[0];
const shot = (page, name, full = false) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `motion-${engine}-${name}.png`), fullPage: full });
async function open({ width = 375, height = 740, touch = true, reducedMotion = 'no-preference', routes = [] } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const seen = { errors: [], requests: [] };
  page.on('pageerror', (e) => seen.errors.push(e.message));
  page.on('request', (r) => seen.requests.push(r.url()));
  for (const [pattern, handler] of routes) await page.route(pattern, handler);
  await page.goto(env.base);
  await page.locator('.room').first().waitFor();
  return { context, page, seen };
}
const scrollTo = (page, y) => page.evaluate((v) => window.scrollTo({ top: v, behavior: 'instant' }), y);

/** 目前可互動元素的最小尺寸與整頁溢出 */
const measure = (page) => page.evaluate(() => {
  const small = [];
  for (const el of document.querySelectorAll('a,button,input,select,summary')) {
    const target = el.type === 'checkbox' ? el.closest('label') : el;
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const b = target.getBoundingClientRect();
    if (!b.width) continue;
    if (b.width < 43.5 || b.height < 43.5) small.push(`${el.tagName} ${el.name || el.textContent.trim().slice(0, 10)} ${b.width.toFixed(1)}x${b.height.toFixed(1)}`);
  }
  return { small, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
/** 畫面內仍半透明的內容 */
const faded = (page) => page.evaluate(() => [...document.querySelectorAll('main h2, main h3, main form, main label, main button, main .room, main .section-heading, .intro h1, .intro p, .fx-char, #admin summary')]
  .filter((el) => {
    if (!el.checkVisibility() || el.disabled) return false;
    const b = el.getBoundingClientRect();
    if (!b.width || b.bottom < 40 || b.top > innerHeight - 40) return false;
    for (let n = el; n; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.99) return true;
    return false;
  }).map((el) => el.tagName + ' ' + el.textContent.trim().slice(0, 15)));

for (const width of [320, 375]) {
  test(`M1 ${width}px 動態中取樣：點擊區 ≥44px、無整頁橫向捲動、捲到之處內容可見`, { timeout: 90000 }, async () => {
    const { context, page, seen } = await open({ width });
    const small = new Set(); let overflow = 0;
    const sample = async (times) => { for (let i = 0; i < times; i++) { const r = await measure(page); r.small.forEach((x) => small.add(x)); overflow = Math.max(overflow, r.overflow); await sleep(40); } };
    await sample(40);
    await shot(page, `top-${width}`);
    const stuck = new Set();
    for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += 450) {
      await scrollTo(page, y); await sample(5);
      await sleep(1700);
      (await faded(page)).forEach((x) => stuck.add(x));
    }
    for (let y = await page.evaluate(() => scrollY); y > 0; y -= 600) { await scrollTo(page, y); await sample(4); }
    await shot(page, `full-${width}`, true);
    assert.deepEqual({ small: [...small], overflow, stuck: [...stuck], errors: seen.errors }, { small: [], overflow: 0, stuck: [], errors: [] });
    await context.close();
  });

  test(`${width}px 浮動導覽：下捲隱藏、上捲出現、點選到區塊且標題不被遮`, { timeout: 90000 }, async () => {
    const { context, page, seen } = await open({ width });
    await page.locator('#schedule .sc-table').waitFor();
    await sleep(1500);
    const nav = page.locator('.masthead nav');
    await scrollTo(page, 1400); await sleep(150); await scrollTo(page, 1900); await sleep(700);
    assert.equal(await nav.isVisible(), false, '下捲應收起');
    await scrollTo(page, 1700); await sleep(800);
    assert.equal(await nav.isVisible(), true, '上捲應出現');
    const box = await nav.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0, JSON.stringify(box));
    await shot(page, `float-${width}`);
    const problems = [];
    for (const [name, id] of [['預約', 'booking'], ['管理登記', 'manage'], ['查時段', 'availability']]) {
      await scrollTo(page, 2200); await sleep(150); await scrollTo(page, 2000); await sleep(800);
      await nav.getByRole('link', { name }).tap();
      await sleep(2000);
      const r = await page.evaluate((i) => {
        const h = document.querySelector(`#${i} h2`).getBoundingClientRect();
        const n = document.querySelector('.masthead nav');
        const b = n.getBoundingClientRect();
        const shown = getComputedStyle(n).visibility !== 'hidden' && n.classList.contains('fx-float');
        return { top: Math.round(h.top), bottom: Math.round(h.bottom), navBottom: shown ? Math.round(b.bottom) : 0, hash: location.hash, current: document.querySelector('.masthead nav a[aria-current]')?.hash };
      }, id);
      if (r.hash !== '#' + id || r.bottom > 740 || r.top < r.navBottom - 1 || r.current !== '#' + id) problems.push(`${name}: ${JSON.stringify(r)}`);
      const f = await faded(page); if (f.length) problems.push(`${name} 內容未顯示 ${f}`);
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}

for (const width of [375, 1100]) {
  test(`鍵盤 ${width}px：Tab／Shift+Tab 走訪，焦點可見、有框線、不被浮動導覽遮住`, { timeout: 280000 }, async (t) => {
    const { context, page, seen } = await open({ width, touch: false });
    await page.locator('#schedule .sc-table').waitFor();
    await sleep(2200);
    const key = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
    const problems = new Set(); const visited = new Set(); let steps = 0;
    for (const k of [key, 'Shift+' + key]) {
      let repeats = 0;
      for (let i = 0; i < 140 && repeats < 3; i++) {
        await page.keyboard.press(k);
        await sleep(110);
        // 課表格子數量多，只取樣
        const info = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          return { slot: el.classList.contains('sc-slot'), id: `${el.tagName} ${el.name || el.textContent.trim().slice(0, 14)}` };
        });
        if (!info) { repeats++; continue; }
        steps++;
        if (info.slot) { visited.add('課表格'); continue; }
        await sleep(900);
        const r = await page.evaluate(() => {
          const el = document.activeElement;
          const b = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          let alpha = 1; for (let n = el; n; n = n.parentElement) alpha *= Number(getComputedStyle(n).opacity);
          const x = Math.min(innerWidth - 1, Math.max(0, b.left + b.width / 2));
          const y = Math.min(innerHeight - 1, Math.max(0, b.top + b.height / 2));
          const hit = document.elementFromPoint(x, y);
          const nav = document.querySelector('.masthead nav.fx-float');
          const n = nav && getComputedStyle(nav).visibility !== 'hidden' ? nav.getBoundingClientRect() : null;
          // Chrome 日期欄的行事曆圖示是內部元件，焦點框由瀏覽器畫在圖示上（截圖確認），外層不匹配 :focus
          const inner = el.type === 'date' && !el.matches(':focus');
          return { inView: b.bottom > 0 && b.top < innerHeight, alpha, outline: inner || (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none',
            covered: !(hit && (el === hit || el.contains(hit) || hit.contains(el))),
            underNav: !!n && !nav.contains(el) && b.left < n.right && b.right > n.left && b.top < n.bottom - 2 && b.bottom <= n.bottom + 2 };
        });
        visited.add(info.id);
        if (!r.inView || r.alpha < 0.99 || !r.outline || r.covered || r.underNav) problems.add(`${k} ${info.id} ${JSON.stringify(r)}`);
        if (k === key && /SUMMARY 教室管理/.test(info.id)) break;
        if (k !== key && /A 活動教室|^A 活動教室/.test(info.id)) break;
      }
    }
    t.diagnostic(`走訪 ${steps} 步、${visited.size} 個不同目標`);
    assert.ok(visited.size >= 15, [...visited].join('|'));
    assert.deepEqual([...problems], []);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}

// 測試用 WebKit 不以鍵盤聚焦任何連結（無動畫時亦然），此項僅 Chrome 可驗
test('鍵盤：頁面下方導覽收起時，仍可用鍵盤回到導覽連結', { timeout: 60000, skip: engine === 'webkit' }, async (t) => {
  const { context, page } = await open({ touch: false });
  await sleep(1500);
  await scrollTo(page, 1500); await sleep(150); await scrollTo(page, 2100); await sleep(800);
  await page.locator('#booking-form [name=room_id]').focus();
  await sleep(800);
  const key = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
  const trail = [];
  let reached = false;
  for (let i = 0; i < 90 && !reached; i++) {
    await page.keyboard.press('Shift+' + key); await sleep(120);
    const r = await page.evaluate(() => ({ nav: !!document.activeElement.closest('.masthead nav'), id: document.activeElement.textContent.trim().slice(0, 8), visible: getComputedStyle(document.activeElement).visibility }));
    trail.push(r.id); reached = r.nav;
  }
  t.diagnostic(`往回 ${trail.length} 步${reached ? '到達導覽' : '未到導覽'}`);
  assert.ok(reached, trail.join('|'));
  await context.close();
});

const frame = (page) => page.evaluate(() => document.querySelector('.fx-sphere')?.toDataURL());
const effectsState = (page) => page.evaluate(() => ({ pause: !!document.querySelector('.fx-pause'), chars: document.querySelectorAll('.fx-char').length,
  title: document.querySelector('.intro h1').textContent, hidden: [...document.querySelectorAll('main *')].filter((e) => e.style.opacity === '0').length }));
const loadedMotion = (seen) => seen.requests.filter((u) => /vendor\/(motion|three)|visuals\/scene/.test(u));

test('暫停／播放背景動畫：暫停後畫面停住、播放後繼續；按鈕可鍵盤操作且 ≥44px', { timeout: 60000 }, async () => {
  const { context, page, seen } = await open();
  const pause = page.locator('.fx-pause');
  await pause.waitFor();
  const a = await frame(page); await sleep(500); assert.notEqual(await frame(page), a, '播放中應變化');
  assert.ok((await pause.boundingBox()).height >= 43.5);
  await pause.tap(); await sleep(300);
  const b = await frame(page); await sleep(700); assert.equal(await frame(page), b, '暫停後應停住');
  assert.equal(await pause.innerText(), '播放背景動畫');
  await page.mouse.move(100, 100); await scrollTo(page, 900); await scrollTo(page, 0); await sleep(600);
  assert.equal(await frame(page), b, '捲離再回來仍暫停');
  await pause.focus(); await page.keyboard.press('Enter'); await sleep(500);
  assert.notEqual(await frame(page), b);
  assert.deepEqual(seen.errors, []);
  await context.close();
});

async function bookOk(page, date) {
  const f = page.locator('#booking-form');
  await f.locator('[name=room_id]').selectOption('1');
  await f.locator('[name=date]').evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, date);
  await f.locator('[name=from]').selectOption('10:00'); await f.locator('[name=to]').selectOption('10:30');
  for (const [k, v] of Object.entries({ activity_name: '動態降級', expected_attendees: '2', name: 'n', contact: 'c' })) await f.locator(`[name=${k}]`).fill(v);
  await f.locator('button[type=submit]').tap();
  await f.locator('.message').filter({ hasText: /登記已儲存/ }).waitFor();
  assert.equal((await sql('SELECT COUNT(*) n FROM bookings WHERE start_at=?', [date + ' 02:00:00']))[0].n, 1);
}

test('一開始就減少動態：不下載 Motion／Three、無暫停鈕與拆字、粒子靜止、內容全顯示、可登記', { timeout: 60000 }, async () => {
  const { context, page, seen } = await open({ reducedMotion: 'reduce' });
  await page.locator('#schedule .sc-table').waitFor(); await sleep(1000);
  const a = await frame(page); await sleep(700); assert.equal(await frame(page), a);
  assert.deepEqual(await effectsState(page), { pause: false, chars: 0, title: '活動教室使用登記', hidden: 0 });
  await bookOk(page, '2039-03-01');
  assert.equal(await page.locator('.fx-burst').count(), 0);
  assert.deepEqual(loadedMotion(seen), []);
  assert.deepEqual(seen.errors, []);
  await shot(page, 'reduce', true);
  await context.close();
});

test('使用中切換減少動態再切回：效果拆除、內容保留；表單輸入不遺失', { timeout: 60000 }, async () => {
  const { context, page, seen } = await open();
  await page.locator('.fx-pause').waitFor(); await sleep(300);
  await page.locator('#booking-form [name=activity_name]').fill('切換前輸入');
  for (let i = 0; i < 3; i++) {
    await page.emulateMedia({ reducedMotion: 'reduce' }); await sleep(500);
    assert.deepEqual(await effectsState(page), { pause: false, chars: 0, title: '活動教室使用登記', hidden: 0 }, `第 ${i + 1} 次`);
    const a = await frame(page); await sleep(500); assert.equal(await frame(page), a);
    await page.emulateMedia({ reducedMotion: 'no-preference' }); await sleep(700);
  }
  assert.deepEqual(await page.evaluate(() => ['.fx-sphere', '.fx-progress', '.fx-kicker', '.fx-pause'].map((s) => document.querySelectorAll(s).length)), [1, 1, 1, 1]);
  assert.equal(await page.locator('#booking-form [name=activity_name]').inputValue(), '切換前輸入');
  await bookOk(page, '2039-03-02');
  assert.deepEqual(seen.errors, []);
  await context.close();
});

test('正常動態：成功後彩點會清除且不擋操作、連點仍只一筆', { timeout: 60000 }, async () => {
  const { context, page, seen } = await open({ width: 320 });
  await sleep(1500);
  await bookOk(page, '2039-03-03');
  await sleep(2200);
  assert.equal(await page.locator('.fx-burst').count(), 0);
  assert.deepEqual(await faded(page), []);
  await shot(page, 'success');
  await page.locator('#use-receipt').tap();
  await page.locator('#edit-form').waitFor();
  await sleep(1800);
  assert.deepEqual(await faded(page), []);
  assert.deepEqual(seen.errors, []);
  await context.close();
});

const stub = (body) => (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body });
const real = 'export const animate = () => ({ stop(){}, cancel(){}, finished: Promise.resolve() }); export const stagger = () => 0;';
let day = 3;
for (const [label, routes] of [
  ['fx.js 下載失敗', [['**/visuals/fx.js', (r) => r.abort()]]],
  ['hero.js 下載失敗', [['**/visuals/hero.js', (r) => r.abort()]]],
  ['motion-fx 下載失敗', [['**/vendor/motion-fx.js', (r) => r.abort()]]],
  ['motion-mini 下載失敗', [['**/vendor/motion-mini.js', (r) => r.abort()]]],
  ['motion-fx 內容損壞', [['**/vendor/motion-fx.js', stub('export const = ;')]]],
  ['inView 丟錯', [['**/vendor/motion-fx.js', stub(real + 'export const inView = () => { throw new Error("x"); };')]]],
  ['第二次 inView 丟錯', [['**/vendor/motion-fx.js', stub(real + 'let n = 0; export const inView = () => { if (n++) throw new Error("x"); return () => {}; };')]]],
  ['animate 丟錯', [['**/vendor/motion-fx.js', stub('export const animate = () => { throw new Error("x"); }; export const stagger = () => 0; export const inView = (el, cb) => { cb(); return () => {}; };')]]],
  ['canvas 不支援', [['**/visuals/hero.js', async (r) => { const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()).replace("canvas.getContext?.('2d')", 'null') }); }]]],
]) {
  test(`降級 ${label}：內容全顯示、可登記`, { timeout: 60000 }, async () => {
    const date = `2039-03-${String(++day).padStart(2, '0')}`;
    const { context, page, seen } = await open({ routes });
    await sleep(2500);
    const stuck = new Set();
    for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += 600) { await scrollTo(page, y); await sleep(1500); (await faded(page)).forEach((x) => stuck.add(x)); }
    assert.deepEqual([...stuck], []);
    assert.equal(await page.locator('.intro h1').innerText().then((s) => s.replace(/\s/g, '')), '活動教室使用登記');
    await bookOk(page, date);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });
}

/** 實色背景上的文字與控制框線對比（減少動態下量測，避免動畫中間值） */
const contrast = (page) => page.evaluate(() => {
  const parse = (s) => { const m = s.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return { c: m.slice(0, 3), a: m[3] ?? 1 }; };
  const mix = (top, base) => top.c.map((v, i) => v * top.a + base[i] * (1 - top.a));
  const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const background = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      let colour = parse(s.backgroundColor);
      if (colour.a === 0 && n.matches('.panel:not(.receipt), .room')) colour = parse(getComputedStyle(document.documentElement).getPropertyValue('--panel') && 'rgb(19, 19, 22)');
      if (colour.a > 0) layers.push(colour);
      if (colour.a === 1) break;
    }
    return layers.reverse().reduce((base, l) => mix(l, base), [10, 10, 11]);
  };
  const bad = []; let checked = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.intro, .top, svg, canvas, option') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || el.closest(':disabled')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || (/^(INPUT|SELECT)$/.test(el.tagName) && el.type !== 'checkbox');
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const s = getComputedStyle(el);
    if (own) {
      checked++;
      const bg = background(el); const fg = mix(parse(s.color), bg);
      const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
      const r = ratio(fg, bg);
      if (r < (large ? 3 : 4.5)) bad.push(`文字 ${el.tagName}.${el.className} 「${el.textContent.trim().slice(0, 12)}」 ${r.toFixed(2)}`);
    }
    if (/^(INPUT|SELECT)$/.test(el.tagName) && el.type !== 'checkbox' && parseFloat(s.borderTopWidth) > 0) {
      const r = ratio(parse(s.borderTopColor).c, background(el.parentElement));
      if (r < 3) bad.push(`框線 ${el.tagName} ${el.name} ${r.toFixed(2)}`);
    }
  }
  return { bad: [...new Set(bad)], checked };
});

for (const width of [320, 375]) {
  test(`M1 ${width}px 靜態對比與版面：首頁、一週課表、錯誤、收據、修改、管理、3D`, { timeout: 90000 }, async (t) => {
    const { context, page, seen } = await open({ width, reducedMotion: 'reduce' });
    const problems = [];
    const check = async (label) => {
      await sleep(350);
      const c = await contrast(page); const m = await measure(page);
      t.diagnostic(`${label}：量 ${c.checked} 個文字元素`);
      problems.push(...c.bad.map((x) => `${label} ${x}`), ...m.small.map((x) => `${label} 小於44 ${x}`));
      if (m.overflow) problems.push(`${label} 溢出 ${m.overflow}`);
      await shot(page, `state-${width}-${label}`, true);
    };
    await page.locator('#schedule .sc-table').waitFor();
    await check('首頁');
    await page.locator('.room summary').filter({ hasText: '配置示意' }).first().tap();
    await page.locator('.rv-button').first().tap();
    await page.locator('.rv-card[data-state="reduced-motion"]').waitFor();
    await page.locator('#schedule').getByRole('button', { name: '一週' }).tap();
    await page.locator('.sc-week-view').waitFor();
    await check('週表與3D靜態');
    const f = page.locator('#booking-form');
    await f.locator('[name=room_id]').selectOption('2');
    await f.locator('[name=date]').evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, `2039-04-${width === 320 ? '01' : '02'}`);
    await f.locator('[name=from]').selectOption('10:00'); await f.locator('[name=to]').selectOption('11:00');
    for (const [k, v] of Object.entries({ activity_name: 'W'.repeat(100), expected_attendees: '13', name: 'N'.repeat(100), contact: 'c'.repeat(200) })) await f.locator(`[name=${k}]`).fill(v);
    await f.locator('button[type=submit]').tap(); await f.locator('.message.error').waitFor();
    await check('錯誤');
    await f.locator('[name=expected_attendees]').fill('2'); await f.locator('button[type=submit]').tap();
    await page.locator('#receipt').waitFor(); await check('收據');
    await page.locator('#use-receipt').tap(); await page.locator('#edit-form').waitFor(); await check('修改');
    await page.locator('#admin summary').tap();
    await page.locator('#admin-login input').fill(env.admin); await page.locator('#admin-login button').tap();
    await page.locator('#admin-content').waitFor(); await check('管理');
    assert.deepEqual(problems, []);
    assert.deepEqual(seen.errors, []);
    await context.close();
  });

  for (const motion of ['no-preference', 'reduce']) {
    test(`${width}px 首屏文字壓在粒子上的對比（${motion === 'reduce' ? '靜止' : '播放中取樣'}）`, { timeout: 90000 }, async (t) => {
      const { context, page } = await open({ width, reducedMotion: motion });
      await sleep(3000);
      // 量背景：暫時把文字本身變透明（保留陰影與底色），擷取各文字框內畫面
      const targets = await page.evaluate(() => [...document.querySelectorAll('.top .brand, .top nav a, .intro h1, .intro p:not(.fx-kicker), .fx-pause')].map((el, i) => {
        el.dataset.qa = i;
        const range = document.createRange(); range.selectNodeContents(el);
        const rects = [...range.getClientRects()].filter((r) => r.width > 2).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
        const s = getComputedStyle(el);
        return { name: el.tagName + ' ' + el.textContent.slice(0, 8), rects, color: s.color, large: parseFloat(s.fontSize) >= 24 };
      }));
      await page.addStyleTag({ content: '.top .brand, .top nav a, .intro h1, .intro h1 *, .intro p:not(.fx-kicker), .fx-pause { color: transparent !important; }' });
      await sleep(300);
      const worst = {};
      for (let i = 0; i < (motion === 'reduce' ? 1 : 12); i++) {
        const png = (await page.screenshot({ scale: 'css' })).toString('base64');
        const results = await page.evaluate(async ({ png, targets }) => {
          const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0);
          const lum = (v) => v.map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, k) => s + x * [0.2126, 0.7152, 0.0722][k], 0);
          return targets.map((t) => {
            const fg = lum(t.color.match(/[\d.]+/g).slice(0, 3).map(Number));
            const ratios = [];
            for (const r of t.rects) {
              if (r.y + r.height > c.height || r.y < 0) continue;
              const d = g.getImageData(Math.max(0, r.x), r.y, Math.max(1, Math.min(r.width, c.width - r.x)), r.height).data;
              for (let p = 0; p < d.length; p += 4) { const bg = lum([d[p], d[p + 1], d[p + 2]]); ratios.push((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)); }
            }
            ratios.sort((a, b) => a - b);
            const limit = t.large ? 3 : 4.5;
            return { name: t.name, limit, below: ratios.length ? ratios.filter((x) => x < limit).length / ratios.length : 0, p5: ratios[Math.floor(ratios.length * 0.05)] };
          });
        }, { png, targets });
        for (const r of results) if (!worst[r.name] || r.below > worst[r.name].below) worst[r.name] = r;
        await sleep(450);
      }
      const summary = Object.values(worst).map((r) => `${r.name}: 低於門檻像素 ${(r.below * 100).toFixed(1)}%，第5百分位 ${r.p5?.toFixed(2)}`);
      t.diagnostic(summary.join('；'));
      await shot(page, `hero-bg-${width}-${motion}`);
      // 門檻：文字框背景超過 10% 像素對比不足才算失敗
      assert.deepEqual(Object.values(worst).filter((r) => r.below > 0.10).map((r) => r.name), []);
      await context.close();
    });
  }
}
