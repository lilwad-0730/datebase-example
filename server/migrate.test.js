import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { startEnv, ROOT } from '../tests/env.mjs';

test('migration can initialize, rerun, seed once, and upgrade the old schema', { timeout: 180000 }, async () => {
  const env = await startEnv();
  const name = 'activity_room_test_migration';
  const run = (demo = false) => spawnSync(process.execPath, ['server/migrate.js', ...(demo ? ['--demo'] : [])], {
    cwd: ROOT, encoding: 'utf8', timeout: 45000,
    env: { ...process.env, ...env.appEnv, DB_USER: 'root', DB_PASSWORD: '', DB_NAME: name },
  });
  const ok = (demo) => {
    const result = run(demo);
    assert.equal(result.status, 0, result.stderr);
  };
  const counts = async () => (await env.db.query(`SELECT
    (SELECT COUNT(*) FROM ${name}.rooms) AS rooms,
    (SELECT COUNT(*) FROM ${name}.registrants) AS registrants,
    (SELECT COUNT(*) FROM ${name}.bookings) AS bookings`))[0][0];
  try {
    await env.db.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`);
    ok(false); ok(false);
    assert.deepEqual(await counts(), { rooms: 0, registrants: 0, bookings: 0 });
    ok(true); ok(true);
    assert.deepEqual(await counts(), { rooms: 3, registrants: 2, bookings: 4 });
    await env.db.query(`ALTER TABLE ${name}.bookings DROP COLUMN management_code_hash`);
    ok(false); ok(false);
    assert.equal((await env.db.query(`SHOW COLUMNS FROM ${name}.bookings LIKE 'management_code_hash'`))[0].length, 1);
    assert.deepEqual(await counts(), { rooms: 3, registrants: 2, bookings: 4 });
    await env.db.query(`CREATE DATABASE activity_room_test_partial`);
    await env.db.query('CREATE TABLE activity_room_test_partial.rooms (id INT)');
    const result = spawnSync(process.execPath, ['server/migrate.js'], {
      cwd: ROOT, encoding: 'utf8', timeout: 45000,
      env: { ...process.env, ...env.appEnv, DB_USER: 'root', DB_PASSWORD: '', DB_NAME: 'activity_room_test_partial' },
    });
    assert.equal(result.status, 1, 'partial initialization must stop rather than overwrite tables');
    assert.equal((await env.db.query('SHOW TABLES FROM activity_room_test_partial'))[0].length, 1);
  } finally { await env.close(); }
});
