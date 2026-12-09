// Q-06：一般與文字放大 200%（模擬：根字級 32px）時，日期欄與下拉的目前值要放得下。
// 執行方式同 browser.test.mjs；設 BASE_URL 則對公開站唯讀檢查（只看查詢、登記、課表欄位）。
//判定：實際寬度 ≥ 同樣式、只含目前值的複本之自然寬度。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startEnv } from './env.mjs';

const pw = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? process.cwd(), 'package.json'))('playwright-core');
const engine = process.env.BROWSER ?? 'chromium';
let env, browser;
const PUBLIC = process.env.BASE_URL?.replace(/\/$/, '');
before(async () => {
  env = PUBLIC ? { base: PUBLIC, close: async () => {} } : await startEnv();
  browser = engine === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ channel: 'chrome' });
}, { timeout: 180000 });
after(async () => { await browser?.close(); await env?.close(); }, { timeout: 60000 });

const measure = (page) => page.evaluate(() => {
  const bad = []; let checked = 0;
  for (const el of document.querySelectorAll('input[type=date], input.sc-date, select')) {
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    checked++;
    const copy = el.cloneNode(false);
    if (el.tagName === 'SELECT') { const o = el.selectedOptions[0]; if (o) copy.append(o.cloneNode(true)); copy.selectedIndex = 0; }
    else { copy.value = el.value || '2026-11-26'; copy.size = 10; }
    const s = getComputedStyle(el);
    Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', width: 'max-content', minWidth: '0', maxWidth: 'none', flex: 'none',
      font: s.font, padding: s.padding, border: s.border });
    document.body.append(copy);
    const need = copy.getBoundingClientRect().width;
    copy.remove();
    const have = el.getBoundingClientRect().width;
    const id = `${el.form?.id || el.id || el.className} ${el.name}`;
    if (have < need - 1) bad.push(`${id} 寬 ${have.toFixed(0)} < 需 ${need.toFixed(0)}（${el.value}）`);
  }
  return { bad, checked, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});

for (const scale of [16, 32]) {
  for (const width of [320, 375, 390, 430]) {
    test(`根字級 ${scale}px、寬 ${width}px：查詢、登記、修改、管理、課表欄位值完整`, { timeout: 90000 }, async (t) => {
      const context = await browser.newContext({ viewport: { width, height: 740 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(env.base);
      await page.locator('#schedule .sc-table').waitFor();
      if (scale !== 16) await page.addStyleTag({ content: `html { font-size: ${scale}px !important; }` });
      let writes = 0;
      page.on('request', (r) => { if (r.method() !== 'GET') writes++; });
      if (!PUBLIC) {
      const date = `2041-${String(scale / 16).padStart(2, '0')}-${String([320, 375, 390, 430].indexOf(width) + 10)}`;
      const made = await (await env.api('/bookings', { method: 'POST', data: { room_id: 1, activity_name: 'clip', expected_attendees: 2, start_at: `${date}T20:00`, end_at: `${date}T20:30`, registrant: { name: 'n', contact: 'c' } } }));
      assert.equal(made.status, 201, made.text);
      await page.locator('#lookup-form [name=id]').fill(String(made.body.id));
      await page.locator('#lookup-form [name=code]').fill(made.body.management_code);
      await page.locator('#lookup-form button[type=submit]').tap();
      await page.locator('#edit-form').waitFor();
      await page.locator('#admin summary').tap();
      await page.locator('#admin-login input').fill(env.admin);
      await page.locator('#admin-login button').tap();
      await page.locator('#admin-content').waitFor();
      await page.locator('#admin-rooms').selectOption('1');
      }
      await page.locator('#booking-form [name=room_id]').selectOption('2');
      await page.waitForTimeout(500);
      const day = await measure(page);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `clip-${engine}-${scale}-${width}.png`), fullPage: true });
      await page.locator('#schedule').getByRole('button', { name: '一週' }).tap();
      await page.locator('.sc-week-view').waitFor();
      const week = await measure(page);
      t.diagnostic(`檢查 ${day.checked} 個欄位`);
      assert.ok(day.checked >= (PUBLIC ? 9 : 12), String(day.checked));
      if (PUBLIC) assert.equal(writes, 0);
      assert.deepEqual({ day: day.bad, week: week.bad, overflow: [day.overflow, week.overflow], errors }, { day: [], week: [], overflow: [0, 0], errors: [] });
      await context.close();
    });
  }
}
