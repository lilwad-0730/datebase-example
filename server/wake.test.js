import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { startEnv } from '../tests/env.mjs';

test('cold database acquisition retries before one booking write and releases idle sockets', { timeout: 60000 }, async () => {
  const env = await startEnv();
  const clients = new Set();
  let attempts = 0;
  const proxy = createServer((client) => {
    attempts++;
    if (attempts <= 2) {
      client.destroy();
      return;
    }
    clients.add(client);
    const upstream = createConnection({ host: env.appEnv.DB_HOST, port: Number(env.appEnv.DB_PORT) });
    client.pipe(upstream).pipe(client);
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => { clients.delete(client); upstream.destroy(); });
    upstream.on('close', () => client.destroy());
  });
  let app;
  try {
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    app = spawn(process.execPath, ['server/index.js'], {
      env: { ...process.env, ...env.appEnv, DB_PORT: String(proxy.address().port), PORT: '0' }
    });
    const [out] = await once(app.stdout, 'data');
    const port = String(out).match(/port (\d+)/)?.[1];
    assert.ok(Number(port), String(out));
    const base = 'http://127.0.0.1:' + port;
    assert.equal((await fetch(base + '/healthz')).status, 200);
    assert.equal(attempts, 0);
    const response = await fetch(base + '/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room_id: 1, activity_name: 'cold acquisition scenario', expected_attendees: 2,
        start_at: '2099-02-01T10:00', end_at: '2099-02-01T11:00',
        registrant: { name: 'wake test', contact: 'wake@example.invalid' }
      }),
      signal: AbortSignal.timeout(15000)
    });
    assert.equal(response.status, 201, await response.text());
    assert.equal(attempts, 3);
    const [[booking]] = await env.db.query("SELECT COUNT(*) AS total FROM bookings WHERE activity_name = 'cold acquisition scenario'");
    assert.equal(booking.total, 1);
    assert.equal(clients.size, 1);
    for (let i = 0; i < 19 && clients.size > 0; i++) await delay(1000);
    assert.equal(clients.size, 0);
    assert.equal(attempts, 3, 'idle connections never reconnect on their own');
    assert.equal((await fetch(base + '/api/rooms')).status, 200);
    assert.equal(attempts, 4);
  } finally {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    for (const client of clients) client.destroy();
    if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
    await env.close();
  }
});
