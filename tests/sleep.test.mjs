// 休眠相容回歸：連線重試不得重複寫入、閒置釋放、低記憶體設定併發。
// 執行：MYSQL_HOME=... MYSQL_CNF=database/mysql-low-memory.cnf node --test tests/sleep.test.mjs
// 以本機 TCP 代理在指定時點切斷或吞掉 MySQL 封包（模擬，不是 Railway 實測）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, beforeEach, test } from 'node:test';
import { ROOT, startEnv } from './env.mjs';

let env, proxy, app, base;
const net = { refuse: 0, attempts: 0, fault: null, sent: [], pairs: new Set(), bytes: 0 };

before(async () => {
  env = await startEnv();
  proxy = createServer((client) => {
    net.attempts++;
    client.on('error', () => {});
    if (net.refuse > 0) { net.refuse--; client.destroy(); return; }
    const upstream = createConnection({ host: '127.0.0.1', port: Number(env.appEnv.DB_PORT) });
    const pair = { client, upstream, hole: false, dropReply: false };
    net.pairs.add(pair);
    const end = () => { net.pairs.delete(pair); client.destroy(); upstream.destroy(); };
    upstream.on('error', () => {});
    client.on('close', end); upstream.on('close', end);
    client.on('data', (chunk) => {
      net.bytes += chunk.length;
      if (pair.hole) return;
      const text = chunk.subarray(4).toString('latin1');
      net.sent.push(text);
      if (net.fault && net.fault.match.test(text)) {
        const { mode } = net.fault;
        if (--net.fault.times <= 0) net.fault = null;
        if (mode === 'before') return end();
        pair.dropReply = true;
      }
      upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      if (pair.hole) return;
      if (pair.dropReply) return end(); // 資料庫已處理，回覆在途中遺失
      client.write(chunk);
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
}, { timeout: 180000 });

async function startApp() {
  app = spawn(process.execPath, ['server/index.js'], { cwd: ROOT,
    env: { ...process.env, ...env.appEnv, DB_PORT: String(proxy.address().port), PORT: '0' } });
  app.stderr.on('data', () => {});
  const [out] = await once(app.stdout, 'data');
  base = 'http://127.0.0.1:' + String(out).match(/port (\d+)/)[1];
}
async function stopApp() {
  if (!app || app.exitCode !== null || app.signalCode !== null) return;
  const done = once(app, 'exit'); app.kill(); await done;
}
beforeEach(async () => { await stopApp(); Object.assign(net, { refuse: 0, fault: null }); await startApp(); net.attempts = 0; net.sent = []; });
after(async () => {
  await stopApp();
  for (const p of net.pairs) { p.client.destroy(); p.upstream.destroy(); }
  proxy?.close(); await env?.close();
}, { timeout: 60000 });

async function api(path, { method = 'GET', data, headers = {}, ms = 15000 } = {}) {
  const r = await fetch(base + '/api' + path, { method, signal: AbortSignal.timeout(ms),
    headers: { ...headers, ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data && JSON.stringify(data) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
const admin = () => ({ 'X-Admin-Password': env.admin });
let n = 0;
const slot = (extra = {}) => {
  const day = new Date(Date.UTC(2040, 0, 1 + n++)).toISOString().slice(0, 10);
  return { room_id: 1, activity_name: 'sleep-' + n, expected_attendees: 2, start_at: day + 'T10:00', end_at: day + 'T11:00',
    registrant: { name: 'sleep-' + n, contact: 'sleep@example.invalid' }, ...extra };
};
const book = (data, opt) => api('/bookings', { method: 'POST', data, ...opt });
const rows = async (data) => (await env.db.query(
  'SELECT (SELECT COUNT(*) FROM bookings WHERE activity_name=?) b, (SELECT COUNT(*) FROM registrants WHERE name=?) r',
  [data.activity_name, data.registrant.name]))[0][0];
// COM_QUERY 在指令字元與 SQL 之間可能帶 query attributes 位元組
const COMMIT = /^\x03[\x00\x01]*COMMIT$/;
const commits = () => net.sent.filter((s) => COMMIT.test(s)).length;
const appConnections = async () => (await env.db.query("SELECT COUNT(*) n FROM information_schema.processlist WHERE user='qa_app'"))[0][0].n;

test('低記憶體設定確實生效', async (t) => {
  const names = ['innodb_buffer_pool_size', 'innodb_redo_log_capacity', 'max_connections', 'performance_schema', 'log_bin', 'temptable_max_ram'];
  const [v] = await env.db.query('SHOW VARIABLES WHERE Variable_name IN (?)', [names]);
  const m = Object.fromEntries(v.map((x) => [x.Variable_name, x.Value]));
  t.diagnostic(JSON.stringify(m));
  assert.deepEqual([m.innodb_buffer_pool_size, m.max_connections, m.performance_schema, m.log_bin], [String(64 * 2 ** 20), '16', 'OFF', 'OFF']);
});

test('冷啟動：前 2 次連線失敗，登記成功且只寫 1 筆', async () => {
  const data = slot(); net.refuse = 2;
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
  assert.deepEqual([net.attempts, commits()], [3, 1]);
});

test('冷啟動超過重試次數：503、零寫入；之後重送只寫 1 筆', async () => {
  const data = slot(); net.refuse = 3;
  assert.equal((await book(data)).status, 503);
  assert.deepEqual(await rows(data), { b: 0, r: 0 });
  assert.equal(net.attempts, 3);
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
});

test('取得連線的初始化指令中斷 2 次：重試後只寫 1 筆', async () => {
  const data = slot(); net.fault = { match: /SET SESSION time_zone/, mode: 'before', times: 2 };
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
  assert.equal(commits(), 1);
});

for (const [label, match, mode, expected] of [
  ['交易開始時斷線', /START TRANSACTION|^\x03BEGIN/, 'before', 0],
  ['寫登記者後回覆遺失', /INSERT INTO registrants/, 'after', 0],
  ['寫登記時斷線', /INSERT INTO bookings/, 'before', 0],
  ['COMMIT 送達前斷線', COMMIT, 'before', 0],
  ['COMMIT 已執行但回覆遺失', COMMIT, 'after', 1],
]) {
  test(`${label}：不自動重做交易，資料 ${expected} 筆`, async () => {
    const data = slot(); net.fault = { match, mode, times: 1 };
    const r = await book(data);
    assert.equal(net.fault, null, '故障點未觸發');
    assert.equal(r.status, 503, JSON.stringify(r.body));
    await delay(1500);
    assert.deepEqual(await rows(data), { b: expected, r: expected });
    assert.equal(net.sent.filter((s) => /START TRANSACTION|^\x03BEGIN/.test(s)).length, 1);
    assert.ok(commits() <= 1);
    // 使用者手動重送：不得產生第二筆
    const again = await book(data);
    assert.equal(again.status, expected ? 409 : 201);
    assert.deepEqual(await rows(data), { b: 1, r: 1 });
  });
}

test('修改、取消的 COMMIT 回覆遺失：不重做，狀態正確', async () => {
  const data = slot(); const made = (await book(data)).body;
  const code = { 'X-Booking-Code': made.management_code };
  net.sent = []; net.fault = { match: COMMIT, mode: 'after', times: 1 };
  assert.equal((await api('/bookings/' + made.id, { method: 'PUT', headers: code, data: { ...data, activity_name: data.activity_name, expected_attendees: 3 } })).status, 503);
  assert.equal(commits(), 1);
  assert.equal((await api('/bookings/' + made.id, { headers: code })).body.expected_attendees, 3);
  net.sent = []; net.fault = { match: COMMIT, mode: 'after', times: 1 };
  assert.equal((await api('/bookings/' + made.id, { method: 'DELETE', headers: code })).status, 503);
  assert.equal(commits(), 1);
  assert.equal((await api('/bookings/' + made.id, { headers: code })).body.status, 'cancelled');
});

for (const [table, path, extra] of [['registrants', '/registrants', { contact: 'x' }], ['rooms', '/rooms', { location: 'x', capacity: 3 }]]) {
  test(`非交易寫入 ${path} 回覆遺失：不重試，只有 1 筆`, async () => {
    const name = 'once-' + table;
    net.fault = { match: new RegExp(`INSERT INTO ${table}`), mode: 'after', times: 1 };
    // mysql2 先送 prepare 再送 execute；改在 execute 階段丟回覆
    net.fault = { match: /^\x17/, mode: 'after', times: 1 };
    const r = await api(path, { method: 'POST', headers: admin(), data: { name, ...extra } });
    assert.equal(r.status, 503);
    await delay(1500);
    assert.equal((await env.db.query(`SELECT COUNT(*) n FROM ${table} WHERE name=?`, [name]))[0][0].n, 1);
    assert.equal(net.sent.filter((s) => s.startsWith('\x17')).length, 1);
  });
}

test('冷啟動時同時 10 筆搶同時段（前 4 次連線失敗）×5 輪：不超過 1 筆', async (t) => {
  for (let i = 0; i < 5; i++) {
    await stopApp(); await startApp();
    const data = slot(); net.refuse = 4;
    const rs = await Promise.all(Array.from({ length: 10 }, () => book(data)));
    const codes = rs.map((r) => r.status);
    t.diagnostic(`第 ${i + 1} 輪：${codes.sort().join(',')}`);
    assert.ok(codes.every((c) => [201, 409, 503].includes(c)));
    assert.equal(codes.filter((c) => c === 201).length, 1);
    assert.deepEqual(await rows(data), { b: 1, r: 1 });
  }
});

test('低記憶體併發：10 請求 ×30 輪，每輪恰 1 筆；單輪 60 請求亦同', { timeout: 120000 }, async () => {
  for (const size of [...Array(30).fill(10), 60]) {
    const data = slot();
    const rs = await Promise.all(Array.from({ length: size }, () => book(data)));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, ...Array(size - 1).fill(409)]);
    assert.deepEqual(await rows(data), { b: 1, r: 1 });
  }
});

test('超過佇列上限（150 同時請求）：仍最多 1 筆成功、之後可用', async (t) => {
  const data = slot();
  const rs = await Promise.all(Array.from({ length: 150 }, () => book(data)));
  const count = {}; for (const r of rs) count[r.status] = (count[r.status] ?? 0) + 1;
  t.diagnostic(JSON.stringify(count));
  assert.equal(count[201], 1);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
  assert.equal((await api('/health')).status, 200);
});

test('閒置後連線全數釋放且無背景流量；/healthz 不連資料庫；喚醒後可寫入', { timeout: 60000 }, async () => {
  await delay(500);
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.equal(net.attempts, 0);
  await Promise.all(Array.from({ length: 20 }, () => api('/rooms')));
  assert.ok(await appConnections() <= 4);
  await delay(20000);
  assert.equal(await appConnections(), 0);
  const [attempts, bytes] = [net.attempts, net.bytes];
  await delay(10000);
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.deepEqual([net.attempts, net.bytes], [attempts, bytes]);
  const data = slot();
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
});

test('資料庫端中止閒置連線後，下一次登記直接成功且只有 1 筆', async () => {
  await Promise.all(Array.from({ length: 6 }, () => api('/rooms')));
  const [list] = await env.db.query("SELECT id FROM information_schema.processlist WHERE user='qa_app'");
  assert.ok(list.length);
  for (const { id } of list) await env.db.query('KILL ?', [id]);
  await delay(300);
  const data = slot();
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
});

test('資料庫重啟（網站不重啟）後第一筆登記成功且只有 1 筆', { timeout: 90000 }, async () => {
  await Promise.all(Array.from({ length: 6 }, () => api('/rooms')));
  await env.db.end(); await env.stopDb(); await env.startDb(); await env.reconnect();
  const data = slot();
  assert.equal((await book(data)).status, 201);
  assert.deepEqual(await rows(data), { b: 1, r: 1 });
});

test('閒置連線無聲失效（封包被丟棄）：下一次請求 15 秒內有回應', { timeout: 150000 }, async (t) => {
  await Promise.all(Array.from({ length: 6 }, () => api('/rooms')));
  assert.ok(net.pairs.size);
  for (const p of net.pairs) p.hole = true;
  const data = slot();
  const results = [];
  for (let i = 0; i < 3; i++) {
    const started = Date.now();
    const r = await book(data).catch((e) => ({ status: e.name }));
    results.push(`${r.status}@${Date.now() - started}ms`);
    if (typeof r.status === 'number') break;
  }
  t.diagnostic(results.join('、') + `；資料 ${(await rows(data)).b} 筆`);
  assert.ok((await rows(data)).b <= 1);
  // 再讓閒置連線失效一次，觀察卡住的請求是否耗盡連線池
  const probe = async (path) => (await api(path, { ms: 15000 }).catch((e) => ({ status: e.name }))).status;
  await Promise.all(Array.from({ length: 6 }, () => probe('/rooms')));
  for (const p of net.pairs) p.hole = true;
  const second = await Promise.all([probe('/rooms'), probe('/rooms')]);
  await delay(20000);
  const later = [await probe('/health'), await probe('/health')];
  t.diagnostic(`第二次失效：${second.join(',')}；20 秒後 /health：${later.join(',')}`);
  assert.match(results[0], /^\d/, results.join('、'));
});
