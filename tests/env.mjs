// 隔離驗收環境：自建 MySQL 資料目錄（僅 127.0.0.1）＋以假資料啟動 server/index.js。
// 需要環境變數 MYSQL_HOME（含 bin/mysqld.exe 的 MySQL 8.0.16+ 目錄）。
// 選用 MYSQL_CNF（相對專案根或絕對路徑），例如 database/mysql-low-memory.cnf。
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const mysql = createRequire(path.join(ROOT, 'package.json'))('mysql2/promise');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export async function startEnv() {
  const home = process.env.MYSQL_HOME;
  if (!home) throw new Error('請設定 MYSQL_HOME');
  const bin = (name) => path.join(home, 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
  const work = mkdtempSync(path.join(tmpdir(), 'activity-room-qa-'));
  const data = path.join(work, 'data');
  const cnf = process.env.MYSQL_CNF;
  const base = [cnf ? `--defaults-file=${path.resolve(ROOT, cnf)}` : '--no-defaults', `--basedir=${home}`, `--datadir=${data}`];
  const init = spawnSync(bin('mysqld'), [...base, '--initialize-insecure'], { encoding: 'utf8' });
  if (init.status !== 0) throw new Error('mysqld 初始化失敗 ' + init.stderr);
  const dbPort = await freePort();
  const env = { db: null, work };
  let mysqld, web;
  const exited = (child) => child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve() : new Promise((r) => child.once('exit', r));
  const root = () => mysql.createConnection({ host: '127.0.0.1', port: dbPort, user: 'root', multipleStatements: true });

  env.startDb = async () => {
    mysqld = spawn(bin('mysqld'), [...base, `--port=${dbPort}`, '--bind-address=127.0.0.1', '--mysqlx=OFF', '--console'], { stdio: 'ignore' });
    for (let i = 0; i < 120; i++) {
      try { await (await root()).end(); return; } catch { await sleep(500); }
    }
    throw new Error('MySQL 未啟動');
  };
  env.stopDb = async () => {
    const c = await root();
    await c.query('SHUTDOWN').catch(() => {});
    c.destroy();
    await exited(mysqld);
  };
  await env.startDb();

  const password = randomBytes(12).toString('hex');
  const setup = await root();
  await setup.query(`CREATE DATABASE activity_room_test_qa CHARACTER SET utf8mb4;
    CREATE USER 'qa_app'@'%' IDENTIFIED BY '${password}';
    GRANT SELECT, INSERT, UPDATE, DELETE ON activity_room_test_qa.* TO 'qa_app'@'%';
    USE activity_room_test_qa;`);
  for (const file of ['database/migrations/001_initial.sql', 'server/management-code.sql', 'database/seeds/001_demo.sql']) {
    await setup.query(readFileSync(path.join(ROOT, file), 'utf8'));
  }
  await setup.end();
  const connectSql = async () => {
    env.db = await mysql.createConnection({ host: '127.0.0.1', port: dbPort, user: 'root',
      database: 'activity_room_test_qa', dateStrings: true, timezone: 'Z' });
  };
  await connectSql();
  env.reconnect = connectSql;
  env.admin = randomBytes(16).toString('hex');
  env.appEnv = { DB_HOST: '127.0.0.1', DB_PORT: String(dbPort), DB_NAME: 'activity_room_test_qa',
    DB_USER: 'qa_app', DB_PASSWORD: password, ADMIN_PASSWORD: env.admin, HOST: '127.0.0.1' };

  const webPort = await freePort();
  env.base = `http://127.0.0.1:${webPort}`;
  env.serverLog = '';
  env.startWeb = async () => {
    web = spawn(process.execPath, ['server/index.js'], { cwd: ROOT,
      env: { ...process.env, ...env.appEnv, PORT: String(webPort) } });
    web.stdout.on('data', (d) => { env.serverLog += d; });
    web.stderr.on('data', (d) => { env.serverLog += d; });
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(env.base + '/api/health')).ok) return; } catch { /* 尚未啟動 */ }
      await sleep(250);
    }
    throw new Error('網站未啟動 ' + env.serverLog);
  };
  env.stopWeb = async () => { web.kill(); await exited(web); };
  await env.startWeb();

  env.close = async () => {
    await env.stopWeb().catch(() => {});
    await env.db?.end().catch(() => {});
    await env.stopDb().catch(() => mysqld.kill());
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  };

  env.api = async (url, { method = 'GET', data, raw, headers = {}, admin, code, type } = {}) => {
    const h = { ...headers };
    if (admin) h['X-Admin-Password'] = admin === true ? env.admin : admin;
    if (code !== undefined) h['X-Booking-Code'] = code;
    const body = raw ?? (data === undefined ? undefined : JSON.stringify(data));
    if (body !== undefined) h['Content-Type'] = type ?? 'application/json';
    const response = await fetch(env.base + '/api' + url, { method, headers: h, body, signal: AbortSignal.timeout(20000) });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
    return { status: response.status, body: json, text };
  };
  return env;
}
