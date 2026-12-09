// migrate 與部署包本機驗收。選用 DEPLOY_DIR=<已解壓並 npm ci 的部署包>，否則測專案根目錄。
// 不連 Railway。以 MYSQL_URL（含需編碼的密碼）模擬部署設定。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ROOT, startEnv } from './env.mjs';

const APP = process.env.DEPLOY_DIR ?? ROOT;
const password = 'p@ss:/?#word 1';
let env;
before(async () => {
  env = await startEnv();
  await env.db.query("CREATE USER 'qa_owner'@'%' IDENTIFIED BY ?", [password]);
  await env.db.query("GRANT ALL ON `activity\\_deploy\\_%`.* TO 'qa_owner'@'%'");
}, { timeout: 180000 });
after(async () => { await env?.close(); }, { timeout: 60000 });

function vars(db, extra = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DB_|MYSQL)/.test(k)));
  return { ...base, MYSQL_URL: `mysql://qa_owner:${encodeURIComponent(password)}@127.0.0.1:${env.appEnv.DB_PORT}/${db}`, ...extra };
}
async function migrate(db, demo = false) {
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const child = spawn(process.execPath, [npm, 'run', 'db:migrate', ...(demo ? ['--', '--demo'] : [])], { cwd: APP, env: vars(db) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const [code] = await once(child, 'exit');
  assert.ok(!out.includes(password) && !out.includes(encodeURIComponent(password)), '輸出不得含密碼');
  return { code, out };
}
const create = async (name) => { await env.db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`); return name; };
const snapshot = async (db) => {
  const out = {};
  for (const t of ['rooms', 'registrants', 'bookings']) {
    const [rows] = await env.db.query(`SELECT * FROM ${db}.${t} ORDER BY id`);
    const [[ddl]] = await env.db.query(`SHOW CREATE TABLE ${db}.${t}`);
    out[t] = { rows, ddl: ddl['Create Table'] };
  }
  return out;
};
const sizes = async (db) => Object.values(await snapshot(db)).map((t) => t.rows.length);

test('空庫初始化不帶 --demo：建表、無資料；重跑結構與資料不變', async () => {
  const db = await create('activity_deploy_empty');
  assert.equal((await migrate(db)).code, 0);
  const first = await snapshot(db);
  assert.deepEqual(await sizes(db), [0, 0, 0]);
  assert.match(first.bookings.ddl, /management_code_hash/);
  for (let i = 0; i < 3; i++) assert.equal((await migrate(db)).code, 0);
  assert.deepEqual(await snapshot(db), first);
});

test('--demo 只灌一次；之後重跑含修改過的資料不變', async () => {
  const db = await create('activity_deploy_demo');
  assert.equal((await migrate(db, true)).code, 0);
  assert.deepEqual(await sizes(db), [3, 2, 4]);
  await env.db.query(`UPDATE ${db}.rooms SET capacity=99 WHERE id=1`);
  await env.db.query(`DELETE FROM ${db}.bookings WHERE id=4`);
  const before = await snapshot(db);
  const again = await migrate(db, true);
  assert.equal(again.code, 0); assert.match(again.out, /seed skipped/);
  assert.equal((await migrate(db)).code, 0);
  assert.deepEqual(await snapshot(db), before);
});

for (const [table, insert] of [['rooms', "(name,location,capacity) VALUES ('真','x',1)"], ['registrants', "(name,contact) VALUES ('真','x')"]]) {
  test(`非空庫（只有 ${table} 一筆）加 --demo 不灌示範資料`, async () => {
    const db = await create('activity_deploy_nonempty_' + table);
    assert.equal((await migrate(db)).code, 0);
    await env.db.query(`INSERT INTO ${db}.${table} ${insert}`);
    const before = await snapshot(db);
    const r = await migrate(db, true);
    assert.equal(r.code, 0); assert.match(r.out, /seed skipped/);
    assert.deepEqual(await snapshot(db), before);
  });
}

test('同時 4 個 --demo 遷移：全部成功、只灌一份（5 輪）', { timeout: 120000 }, async () => {
  for (let i = 0; i < 5; i++) {
    const db = await create('activity_deploy_race' + i);
    const rs = await Promise.all(Array.from({ length: 4 }, () => migrate(db, true)));
    assert.deepEqual(rs.map((r) => r.code), [0, 0, 0, 0], rs.map((r) => r.out).join('\n'));
    assert.deepEqual(await sizes(db), [3, 2, 4]);
  }
});

test('部分初始化的庫與連不上的資料庫：失敗結束、不改資料', async () => {
  const db = await create('activity_deploy_partial');
  await env.db.query(`CREATE TABLE ${db}.rooms (id INT)`);
  assert.notEqual((await migrate(db, true)).code, 0);
  assert.equal((await env.db.query(`SHOW TABLES FROM ${db}`))[0].length, 1);
  assert.notEqual((await migrate('activity_deploy_missing')).code, 0);
});

test('以 MYSQL_URL、HOST=0.0.0.0 啟動：healthz、health、示範日課表、登記持久化', { timeout: 60000 }, async () => {
  const db = await create('activity_deploy_web');
  assert.equal((await migrate(db, true)).code, 0);
  let child, base;
  const start = async () => {
    child = spawn(process.execPath, ['server/index.js'], { cwd: APP, env: vars(db, { HOST: '0.0.0.0', PORT: '0', NODE_ENV: 'production', ADMIN_PASSWORD: env.admin }) });
    const [out] = await once(child.stdout, 'data');
    base = 'http://127.0.0.1:' + String(out).match(/port (\d+)/)[1];
  };
  const stop = async () => { const done = once(child, 'exit'); child.kill(); await done; };
  await start();
  try {
    for (const p of ['/healthz', '/api/health']) assert.equal((await fetch(base + p)).status, 200, p);
    for (const p of ['/', '/app.js', '/styles.css', '/visuals/index.js', '/visuals/schedule.js', '/visuals/schedule-model.js', '/visuals/vendor/three.js', '/visuals/vendor/motion-mini.js']) {
      assert.equal((await fetch(base + p)).status, 200, p);
    }
    const day = await (await fetch(base + '/api/availability?date=2030-01-15')).json();
    assert.deepEqual(day.map((r) => r.occupied.map((o) => o.start_at.slice(11))), [['09:00', '10:00'], ['09:00']]);
    const made = await (await fetch(base + '/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: 1, activity_name: '部署包測試', expected_attendees: 2, start_at: '2030-01-16T10:00', end_at: '2030-01-16T11:00', registrant: { name: 'n', contact: 'c' } }) })).json();
    await stop(); await start();
    const read = await (await fetch(base + '/api/bookings/' + made.id, { headers: { 'X-Booking-Code': made.management_code } })).json();
    assert.equal(read.activity_name, '部署包測試');
    assert.equal((await fetch(base + '/api/registrants', { headers: { 'X-Admin-Password': env.admin } })).status, 200);
  } finally { await stop(); }
});
