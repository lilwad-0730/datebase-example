import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { pool, query } from './db.js';

test('same-origin booking and admin API on MySQL', { timeout: 30000 }, async () => {
  assert.match(process.env.DB_NAME ?? '', /^activity_room_test(?:_[a-z0-9]+)*$/,
    'Set DB_NAME to a disposable database named activity_room_test or activity_room_test_<suffix>.');
  const adminHeaders = { 'X-Admin-Password': randomBytes(24).toString('hex') };
  const servers = new Set();
  const startServer = async () => {
    const child = spawn(process.execPath, ['server/index.js'], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ADMIN_PASSWORD: adminHeaders['X-Admin-Password'] }
    });
    servers.add(child);
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    const [output] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => { throw new Error(`Server exited: ${code} ${stderr}`); })
    ]);
    const port = String(output).match(/port (\d+)/)?.[1];
    assert.ok(Number(port), String(output));
    return { child, base: 'http://127.0.0.1:' + port };
  };
  const stop = async (child) => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    servers.delete(child);
  };
  let server;
  async function request(path, { method = 'GET', data, headers, status = 200 } = {}) {
    const response = await fetch(server.base + '/api' + path, {
      method, body: data === undefined ? undefined : JSON.stringify(data),
      headers: { ...headers, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      signal: AbortSignal.timeout(8000)
    });
    const result = response.status === 204 ? null : await response.json();
    if (status !== 'any') assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(result)}`);
    return { status: response.status, result };
  }
  const roomData = { name: '實測 ' + randomBytes(4).toString('hex'), location: '示範 2F',
    capacity: 30, equipment: '投影機', is_active: true };
  const registrant = { name: '測試甲', contact: 'qa@example.invalid' };
  const day = '2099-01-15';
  const slot = (room, from, to, extra = {}) => ({
    room_id: room, activity_name: '測試活動', expected_attendees: 30, registrant,
    start_at: day + 'T' + from, end_at: day + 'T' + to, ...extra
  });
  const owner = (result) => ({ 'X-Booking-Code': result.management_code });
  const book = (data, status = 201, headers) => request('/bookings', { method: 'POST', data, status, headers });
  const createRoom = async (data) => (await request('/rooms', {
    method: 'POST', data, headers: adminHeaders, status: 201
  })).result.id;
  const cancel = (booking, headers = owner(booking)) => request('/bookings/' + booking.id, {
    method: 'DELETE', headers, status: 204
  });

  try {
    server = await startServer();
    assert.equal((await request('/health')).result.status, 'ok');
    assert.match(await (await fetch(server.base)).text(), /活動教室使用登記/);
    await request('/rooms', { method: 'POST', data: roomData, status: 401 });
    await request('/registrants', { status: 401 });
    await request('/rooms?all=1', { status: 401 });
    const a = await createRoom(roomData);
    const b = await createRoom({ ...roomData, name: roomData.name + ' B' });
    assert.equal((await request('/rooms/' + a)).result.capacity, 30);
    const empty = (await request(`/availability?date=${day}&room_id=${a}`)).result[0];
    assert.equal(empty.available.length, 1);

    const first = (await book(slot(a, '10:00', '11:00'))).result;
    assert.match(first.management_code, /^[0-9a-f]{32}$/);
    await book(slot(a, '10:30', '11:30'), 409);
    await book(slot(a, '09:00', '12:00'), 409);
    await book(slot(a, '10:00', '11:00'), 409);
    await book(slot(a, '12:00', '13:00', { expected_attendees: 31 }), 409);
    await book(slot(a, '12:00', '13:00', { expected_attendees: 0 }), 400);
    await book(slot(a, '12:00', '11:00'), 400);
    await book(slot(a, '12:01', '13:00'), 400);
    await book(slot(a, '07:30', '08:30'), 400);
    await book(slot(a, '12:00', '13:00', { end_at: '2099-01-16T08:00' }), 400);
    await book(slot(4294967295, '12:00', '13:00'), 404);
    await book(slot(a, '12:00', '13:00', { registrant_id: 4294967295 }), 401);
    await book(slot(a, '12:00', '13:00', { registrant_id: 4294967295 }), 404, adminHeaders);
    const [records] = await query(pool, 'SELECT COUNT(*) AS total FROM bookings WHERE room_id = ?', [a]);
    assert.equal(records.total, 1);
    const before = (await book(slot(a, '09:00', '10:00'))).result;
    const after = (await book(slot(a, '11:00', '12:00'))).result;
    await book(slot(b, '10:00', '11:00'));

    const view = (await request(`/availability?date=${day}&room_id=${a}&from=09%3A30&to=13%3A00`)).result[0];
    assert.equal(view.occupied.length, 3);
    assert.equal(view.available[0].start_at, day + 'T12:00');
    assert.ok(view.occupied.every((record) => Object.keys(record).length === 3));
    await request('/bookings/' + first.id, { status: 401 });
    await request('/bookings/' + first.id, { headers: { 'X-Booking-Code': 'wrong' }, status: 401 });
    await request('/bookings/' + first.id, { method: 'PUT', headers: owner(first),
      data: slot(a, '09:30', '10:30'), status: 409 });
    await request('/bookings/' + first.id, { method: 'PUT', headers: owner(first),
      data: slot(a, '10:00', '11:00', { activity_name: '已修改' }) });
    assert.equal((await request('/bookings/' + first.id, { headers: owner(first) })).result.activity_name, '已修改');
    await request('/rooms/' + a, { method: 'PUT', headers: adminHeaders,
      data: { ...roomData, capacity: 29 }, status: 409 });
    await cancel(before);
    await cancel(before);
    await book(slot(a, '09:00', '10:00'));
    await request('/bookings/' + before.id, { method: 'PUT', headers: owner(before),
      data: slot(a, '12:00', '13:00'), status: 409 });

    for (let i = 0; i < 5; i++) {
      const dayForRace = '2099-01-' + (16 + i);
      const data = slot(a, '16:00', '17:00', {
        start_at: dayForRace + 'T16:00', end_at: dayForRace + 'T17:00'
      });
      const results = await Promise.all(Array.from({ length: 10 }, () => book(data, 'any')));
      assert.deepEqual(results.map(({ status }) => status).sort(), [201, ...Array(9).fill(409)]);
      const [row] = await query(pool, `SELECT COUNT(*) AS total FROM bookings
        WHERE room_id = ? AND start_at = ? AND status = 'confirmed'`, [a, dayForRace + ' 08:00:00']);
      assert.equal(row.total, 1);
    }
    const moved = await Promise.all([first, after].map((booking) =>
      request('/bookings/' + booking.id, { method: 'PUT', headers: owner(booking),
        data: slot(b, '15:00', '16:00'), status: 'any' })));
    assert.deepEqual(moved.map(({ status }) => status).sort(), [200, 409]);
    const winning = moved[0].status === 200 ? first : after;

    const [stored] = await query(pool, `
      SELECT b.start_at, b.activity_name, b.management_code_hash, r.contact
      FROM bookings b JOIN registrants r ON r.id = b.registrant_id WHERE b.id = ?`, [winning.id]);
    assert.equal(stored.start_at, day + ' 07:00:00');
    assert.match(stored.management_code_hash, /^[0-9a-f]{64}$/);
    assert.ok(!stored.management_code_hash.includes(winning.management_code));
    assert.equal(stored.contact, registrant.contact);

    await stop(server.child);
    server = await startServer();
    const persisted = (await request('/bookings/' + winning.id, { headers: owner(winning) })).result;
    assert.equal(persisted.start_at, day + 'T15:00');
    assert.equal(persisted.room_id, b);
    assert.ok(!Object.hasOwn(persisted, 'management_code_hash'));
    const reg = (await request('/registrants', { method: 'POST', headers: adminHeaders, data: registrant, status: 201 })).result;
    assert.ok((await request('/registrants', { headers: adminHeaders })).result.some((item) => item.id === reg.id));

    await request('/rooms/' + b, { method: 'DELETE', headers: adminHeaders, status: 204 });
    await request('/rooms/' + b, { status: 404 });
    assert.ok((await request('/rooms?all=1', { headers: adminHeaders })).result.some((item) => item.id === b && !item.is_active));
    await book(slot(b, '17:00', '18:00'), 409);
    await request('/bookings/' + winning.id, { method: 'PUT', headers: owner(winning),
      data: slot(a, '17:00', '18:00'), status: 409 });
    await cancel(winning, adminHeaders);
    assert.equal((await request('/bookings/' + winning.id, { headers: owner(winning) })).result.status, 'cancelled');
  } finally {
    await Promise.all([...servers].map(stop));
    await pool.end();
  }
});
