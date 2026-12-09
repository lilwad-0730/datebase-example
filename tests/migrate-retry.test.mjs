// db:migrate 重試驗收（本機真 MySQL＋TCP 代理模擬休眠／斷線）。
// 執行：MYSQL_HOME=... [MYSQL_CNF=...] node --test tests/migrate-retry.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { ROOT, startEnv } from './env.mjs';

const APP = process.env.DEPLOY_DIR ?? ROOT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let env;
const password = 'retry-secret-9';
before(async () => {
  env = await startEnv();
  await env.db.query("CREATE USER 'qa_owner'@'%' IDENTIFIED BY ?", [password]);
  await env.db.query("GRANT ALL ON `activity\\_retry\\_%`.* TO 'qa_owner'@'%'");
}, { timeout: 180000 });
after(async () => { await env?.close(); }, { timeout: 60000 });

function migrate(db, port, extra = {}, demo = true) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DB_|MYSQL)/.test(k)));
  const started = Date.now();
  const child = spawn(process.execPath, ['server/migrate.js', ...(demo ? ['--demo'] : [])], { cwd: APP,
    env: { ...base, DB_HOST: '127.0.0.1', DB_PORT: String(port), DB_NAME: db, DB_USER: 'qa_owner', DB_PASSWORD: password, ...extra } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const killer = setTimeout(() => child.kill(), 130000);
  return once(child, 'exit').then(([code]) => {
    clearTimeout(killer);
    assert.ok(!out.includes(password), '輸出不得含密碼');
    return { code, out, ms: Date.now() - started, retries: (out.match(/retry \d\/5/g) ?? []).length };
  });
}
const dbPort = () => Number(env.appEnv.DB_PORT);
const create = async (name) => { await env.db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`); return name; };
const sizes = async (db) => {
  const [[r]] = await env.db.query(`SELECT (SELECT COUNT(*) FROM ${db}.rooms) a, (SELECT COUNT(*) FROM ${db}.registrants) b, (SELECT COUNT(*) FROM ${db}.bookings) c`);
  return [r.a, r.b, r.c];
};
const snapshot = async (db) => JSON.stringify(await Promise.all(['rooms', 'registrants', 'bookings'].map(async (t) =>
  [(await env.db.query(`SELECT * FROM ${db}.${t} ORDER BY id`))[0], (await env.db.query(`SHOW CREATE TABLE ${db}.${t}`))[0]])));
const listen = (server, port = 0) => new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port)));
const freePort = async () => { const s = createServer(); const p = await listen(s); await new Promise((r) => s.close(r)); return p; };

/** refuse: 前幾次連線直接切斷；fault: 比對到指令時切斷（before＝不送出，after＝送出後丟掉回覆） */
async function proxy({ refuse = 0, fault } = {}, port = 0) {
  const state = { connections: 0, fired: 0 };
  const sockets = new Set();
  const server = createServer((client) => {
    state.connections++;
    client.on('error', () => {});
    if (refuse > 0) { refuse--; client.destroy(); return; }
    const upstream = createConnection({ host: '127.0.0.1', port: dbPort() });
    upstream.on('error', () => {});
    let dropReply = false;
    const end = () => { client.destroy(); upstream.destroy(); };
    sockets.add(end);
    client.on('close', end); upstream.on('close', end);
    client.on('data', (chunk) => {
      if (fault && !state.fired && fault.match.test(chunk.subarray(4).toString('latin1'))) {
        state.fired++;
        if (fault.mode === 'before') return end();
        dropReply = true;
      }
      upstream.write(chunk);
    });
    upstream.on('data', (chunk) => (dropReply ? setTimeout(end, 100) : client.write(chunk)));
  });
  state.port = await listen(server, port);
  state.close = () => { for (const end of sockets) end(); server.close(); };
  return state;
}

test('不可達埠：重試 5 次後失敗結束，總時間在 120 秒部署前上限內', { timeout: 150000 }, async (t) => {
  const r = await migrate(await create('activity_retry_unreachable'), await freePort());
  t.diagnostic(`${(r.ms / 1000).toFixed(1)} 秒；${r.out.trim().split('\n').join(' | ')}`);
  assert.equal(r.code, 1); assert.equal(r.retries, 5);
  assert.ok(r.ms >= 66000 && r.ms < 100000, String(r.ms));
  assert.match(r.out, /Migration failed: ECONNREFUSED/);
});

test('接受連線但不回應（模擬喚醒中）：每次逾時後重試，120 秒內結束', { timeout: 150000 }, async (t) => {
  const held = new Set();
  const hole = createServer((c) => { held.add(c); c.on('error', () => {}); });
  const port = await listen(hole);
  const r = await migrate(await create('activity_retry_hole'), port);
  for (const c of held) c.destroy(); hole.close();
  t.diagnostic(`${(r.ms / 1000).toFixed(1)} 秒，連線 ${held.size} 次；${r.out.trim().split('\n').at(-1)}`);
  assert.equal(r.code, 1); assert.equal(r.retries, 5); assert.ok(r.ms < 120000, String(r.ms));
});

test('資料庫 12 秒後才可連（空庫）：重試後建表並只灌一次', { timeout: 90000 }, async (t) => {
  const db = await create('activity_retry_late'); const port = await freePort();
  const running = migrate(db, port);
  await sleep(12000);
  const p = await proxy({}, port);
  const r = await running; p.close();
  t.diagnostic(`${(r.ms / 1000).toFixed(1)} 秒，重試 ${r.retries}`);
  assert.equal(r.code, 0, r.out); assert.ok(r.retries >= 1);
  assert.deepEqual(await sizes(db), [3, 2, 4]);
});

test('已存在且改過資料的庫＋前 3 次連線中斷：成功且資料、結構完全不變', { timeout: 90000 }, async () => {
  const db = await create('activity_retry_existing');
  assert.equal((await migrate(db, dbPort())).code, 0);
  await env.db.query(`UPDATE ${db}.rooms SET capacity=77 WHERE id=1`);
  await env.db.query(`DELETE FROM ${db}.bookings WHERE id=2`);
  const before = await snapshot(db);
  const p = await proxy({ refuse: 3 });
  const r = await migrate(db, p.port); p.close();
  assert.equal(r.code, 0, r.out); assert.equal(r.retries, 3); assert.match(r.out, /seed skipped/);
  assert.equal(await snapshot(db), before);
});

for (const [label, match, mode] of [
  ['取得命名鎖時斷線', /GET_LOCK/, 'before'],
  ['建第一張表前斷線', /CREATE TABLE rooms/, 'before'],
  ['灌示範資料到一半斷線', /INSERT INTO bookings/, 'before'],
  ['示範資料 COMMIT 前斷線', /^\x03(\x00\x01)?\s*COMMIT/, 'before'],
  ['示範資料 COMMIT 回覆遺失', /^\x03(\x00\x01)?\s*COMMIT/, 'after'],
]) {
  test(`${label}：重試成功，資料恰一份`, { timeout: 60000 }, async (t) => {
    const db = await create('activity_retry_f' + label.length + Math.random().toString(36).slice(2, 7));
    const p = await proxy({ fault: { match, mode } });
    const r = await migrate(db, p.port); p.close();
    t.diagnostic(r.out.trim().split('\n').join(' | '));
    assert.equal(p.fired, 1, '故障點未觸發');
    assert.equal(r.code, 0, r.out); assert.equal(r.retries, 1);
    assert.deepEqual(await sizes(db), [3, 2, 4]);
    assert.equal((await migrate(db, dbPort())).code, 0);
    assert.deepEqual(await sizes(db), [3, 2, 4]);
  });
}

test('建表到一半斷線：停下並回報失敗，不覆蓋、不灌資料', { timeout: 60000 }, async (t) => {
  const db = await create('activity_retry_partial');
  const p = await proxy({ fault: { match: /CREATE TABLE registrants/, mode: 'before' } });
  const r = await migrate(db, p.port); p.close();
  t.diagnostic(r.out.trim().split('\n').join(' | '));
  assert.equal(r.code, 1);
  assert.deepEqual((await env.db.query(`SHOW TABLES FROM ${db}`))[0].map((x) => Object.values(x)[0]), ['rooms']);
});

for (const [label, db, extra] of [
  ['密碼錯誤', 'activity_retry_auth', { DB_PASSWORD: 'wrong' }],
  ['資料庫不存在', 'activity_retry_missing', {}],
]) {
  test(`${label}：非連線錯誤不重試，立即失敗`, { timeout: 30000 }, async () => {
    const r = await migrate(db, dbPort(), extra);
    assert.equal(r.code, 1); assert.equal(r.retries, 0); assert.ok(r.ms < 10000);
  });
}

test('部分初始化的庫：不重試、不改動', { timeout: 30000 }, async () => {
  const db = await create('activity_retry_halfdone');
  await env.db.query(`CREATE TABLE ${db}.rooms (id INT)`);
  const r = await migrate(db, dbPort());
  assert.equal(r.code, 1); assert.equal(r.retries, 0);
  assert.equal((await env.db.query(`SHOW TABLES FROM ${db}`))[0].length, 1);
});

test('真實資料庫停止 8 秒後恢復：重試成功、資料不變', { timeout: 90000 }, async (t) => {
  const db = await create('activity_retry_restart');
  assert.equal((await migrate(db, dbPort())).code, 0);
  const before = await snapshot(db);
  await env.db.end(); await env.stopDb();
  const running = migrate(db, dbPort());
  await sleep(8000); await env.startDb(); await env.reconnect();
  const r = await running;
  t.diagnostic(`${(r.ms / 1000).toFixed(1)} 秒，重試 ${r.retries}`);
  assert.equal(r.code, 0, r.out); assert.ok(r.retries >= 1);
  assert.equal(await snapshot(db), before);
});
