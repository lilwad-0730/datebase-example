// D1–D11 黑箱驗收（真實 MySQL）。執行：MYSQL_HOME=... node --test tests/acceptance.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { startEnv } from './env.mjs';

let env;
before(async () => { env = await startEnv(); }, { timeout: 180000 });
after(async () => { await env?.close(); }, { timeout: 60000 });

let dayNo = 0;
const nextDay = () => new Date(Date.UTC(2031, 0, 1 + dayNo++)).toISOString().slice(0, 10);
const person = { name: 'QA代號-秘密', contact: 'qa-secret@example.invalid' };
const body = (room, day, from, to, extra = {}) => ({ room_id: room, activity_name: 'QA 活動',
  start_at: `${day}T${from}`, end_at: `${day}T${to}`, expected_attendees: 5, registrant: person, ...extra });
const post = (data, opt = {}) => env.api('/bookings', { method: 'POST', data, ...opt });
const put = (b, data, opt = {}) => env.api('/bookings/' + b.id, { method: 'PUT', data, code: b.management_code, ...opt });
const del = (b, opt = { code: b.management_code }) => env.api('/bookings/' + b.id, { method: 'DELETE', ...opt });
async function made(data) {
  const r = await post(data);
  assert.equal(r.status, 201, r.text);
  return r.body;
}
async function room(extra = {}) {
  const data = { name: 'QA教室' + Math.random().toString(36).slice(2, 8), location: 'QA 1F', capacity: 30, equipment: '投影機、白板', is_active: true, ...extra };
  const r = await env.api('/rooms', { method: 'POST', data, admin: true });
  assert.equal(r.status, 201, r.text);
  return { ...data, id: r.body.id };
}
const sql = async (q, args = []) => (await env.db.query(q, args))[0];
const counts = async () => (await sql('SELECT (SELECT COUNT(*) FROM bookings) b, (SELECT COUNT(*) FROM registrants) r, (SELECT COUNT(*) FROM rooms) m'))[0];
const row = async (id) => (await sql('SELECT * FROM bookings WHERE id=?', [id]))[0];

test('D1 教室新增、查詢、修改、停用', async () => {
  const a = await room();
  const upd = { name: a.name + '改', location: '2F', capacity: 20, equipment: '', is_active: true };
  assert.equal((await env.api('/rooms/' + a.id, { method: 'PUT', data: upd, admin: true })).status, 200);
  const [db] = await sql('SELECT * FROM rooms WHERE id=?', [a.id]);
  assert.deepEqual([db.name, db.location, db.capacity, db.is_active], [upd.name, '2F', 20, 1]);
  assert.equal((await env.api('/rooms/' + a.id)).body.name, upd.name);
  assert.equal((await env.api('/rooms/' + a.id, { method: 'DELETE', admin: true })).status, 204);
  assert.equal((await sql('SELECT is_active FROM rooms WHERE id=?', [a.id]))[0].is_active, 0);
  assert.equal((await post(body(a.id, nextDay(), '10:00', '11:00'))).status, 409);
  assert.ok(!(await env.api('/rooms')).body.some((r) => r.id === a.id));
});

test('D1/R6 停用教室：既有登記保留、只能取消；不可移入', async () => {
  const a = await room(), b = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00'));
  const y = await made(body(b.id, day, '10:00', '11:00'));
  await env.api('/rooms/' + a.id, { method: 'DELETE', admin: true });
  const before = await row(x.id);
  for (const change of [body(a.id, day, '12:00', '13:00'), body(a.id, day, '10:00', '11:00', { activity_name: '改名' }), body(b.id, day, '14:00', '15:00')]) {
    assert.equal((await put(x, change)).status, 409);
  }
  assert.equal((await put(y, body(a.id, day, '15:00', '16:00'))).status, 409);
  assert.deepEqual(await row(x.id), before);
  assert.equal((await del(x)).status, 204);
  assert.equal((await row(x.id)).status, 'cancelled');
});

test('D1/R7 容量不得低於未結束（含進行中）有效登記；已結束與已取消不算', async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00', { expected_attendees: 20 }));
  const set = (capacity) => env.api('/rooms/' + a.id, { method: 'PUT', admin: true, data: { name: a.name, location: a.location, capacity, equipment: '', is_active: true } });
  assert.equal((await set(19)).status, 409);
  assert.equal((await set(20)).status, 200);
  await del(x);
  assert.equal((await set(10)).status, 200);
  const ins = (s, e) => sql(`INSERT INTO bookings (room_id,registrant_id,activity_name,start_at,end_at,expected_attendees) VALUES (?,1,'直接植入',${s},${e},8)`, [a.id]);
  await ins("'2020-01-01 01:00:00'", "'2020-01-01 02:00:00'");
  assert.equal((await set(5)).status, 200, '已結束登記不應阻擋');
  await set(10);
  await ins('UTC_TIMESTAMP() - INTERVAL 10 MINUTE', 'UTC_TIMESTAMP() + INTERVAL 20 MINUTE');
  assert.equal((await set(5)).status, 409, '進行中登記應阻擋');
});

test('R6 停用教室 PUT 省略 is_active 時不應被默默重新啟用', async () => {
  const a = await room({ is_active: false });
  await env.api('/rooms/' + a.id, { method: 'PUT', admin: true, data: { name: a.name, location: a.location, capacity: 30 } });
  assert.equal((await sql('SELECT is_active FROM rooms WHERE id=?', [a.id]))[0].is_active, 0);
});

test('R6 省略 is_active：修改保留啟用/停用原狀，新增預設啟用；非布林拒絕', async () => {
  const on = await room();
  const data = { name: 'n', location: 'l', capacity: 30 };
  const state = async (id) => (await sql('SELECT is_active FROM rooms WHERE id=?', [id]))[0].is_active;
  assert.equal((await env.api('/rooms/' + on.id, { method: 'PUT', admin: true, data })).status, 200);
  assert.equal(await state(on.id), 1);
  const created = await env.api('/rooms', { method: 'POST', admin: true, data });
  assert.equal(created.status, 201, created.text);
  assert.equal(await state(created.body.id), 1);
  for (const is_active of [null, 0, 'false']) {
    assert.equal((await env.api('/rooms/' + on.id, { method: 'PUT', admin: true, data: { ...data, is_active } })).status, 400, String(is_active));
  }
  await env.api('/rooms/' + on.id, { method: 'PUT', admin: true, data: { ...data, is_active: false } });
  assert.equal(await state(on.id), 0);
  await env.api('/rooms/' + on.id, { method: 'PUT', admin: true, data: { ...data, is_active: true } });
  assert.equal(await state(on.id), 1);
});

test('R6 停用教室既有登記 API：需管理者密碼；只列未結束有效登記；不含個資與雜湊', async () => {
  const off = await room(), on = await room(), day = nextDay();
  const live = await made(body(off.id, day, '10:00', '11:00'));
  const gone = await made(body(off.id, day, '11:00', '12:00'));
  const other = await made(body(on.id, day, '10:00', '11:00'));
  await del(gone);
  const plant = async (name, s, e) => (await sql(`INSERT INTO bookings (room_id,registrant_id,activity_name,start_at,end_at,expected_attendees) VALUES (?,1,?,${s},${e},1)`, [off.id, name])).insertId;
  const past = await plant('已結束', "'2020-01-01 01:00:00'", "'2020-01-01 02:00:00'");
  const running = await plant('進行中', 'UTC_TIMESTAMP() - INTERVAL 10 MINUTE', 'UTC_TIMESTAMP() + INTERVAL 20 MINUTE');
  await env.api('/rooms/' + off.id, { method: 'DELETE', admin: true });
  const url = '/admin/bookings/inactive-rooms';
  for (const admin of [undefined, 'wrong']) assert.equal((await env.api(url, { admin })).status, 401);
  assert.equal((await env.api(url, { code: live.management_code })).status, 401);
  const r = await env.api(url, { admin: true });
  assert.equal(r.status, 200);
  const mine = r.body.filter((b) => b.room_id === off.id);
  assert.deepEqual(mine.map((b) => b.id).sort(), [live.id, running].sort());
  assert.ok(!r.body.some((b) => [other.id, gone.id, past].includes(b.id)));
  assert.equal(mine.find((b) => b.id === live.id).start_at, `${day}T10:00`);
  assert.doesNotMatch(r.text, /qa-secret|QA代號|hash|contact|registrant|management/);
});

test('D2 三表資料、外鍵、不存在的 id', async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00'));
  const [j] = await sql('SELECT b.*, r.name rn, r.contact rc, m.name mn FROM bookings b JOIN registrants r ON r.id=b.registrant_id JOIN rooms m ON m.id=b.room_id WHERE b.id=?', [x.id]);
  assert.deepEqual([j.rn, j.rc, j.mn, j.status], [person.name, person.contact, a.name, 'confirmed']);
  const reg = await env.api('/registrants', { method: 'POST', admin: true, data: person });
  assert.equal(reg.status, 201);
  assert.equal((await post(body(a.id, day, '12:00', '13:00', { registrant_id: reg.body.id }), { admin: true })).status, 201);
  const c = await counts();
  assert.equal((await post(body(999999, day, '14:00', '15:00'))).status, 404);
  assert.equal((await post(body(a.id, day, '14:00', '15:00', { registrant_id: 999999 }), { admin: true })).status, 404);
  assert.equal((await post(body(a.id, day, '14:00', '15:00', { registrant_id: reg.body.id }))).status, 401);
  assert.deepEqual(await counts(), c);
  await assert.rejects(sql("INSERT INTO bookings (room_id,registrant_id,activity_name,start_at,end_at,expected_attendees) VALUES (999999,1,'x','2031-01-01','2031-01-02',1)"), { code: 'ER_NO_REFERENCED_ROW_2' });
});

test('D4 重疊拒絕且筆數不變（含失敗時不留下孤兒登記者）', async () => {
  const a = await room(), day = nextDay();
  await made(body(a.id, day, '10:00', '11:00'));
  const c = await counts();
  for (const [f, t] of [['10:30', '11:30'], ['09:30', '10:30'], ['09:00', '12:00'], ['10:00', '11:00'], ['10:00', '10:30'], ['10:30', '11:00']]) {
    const r = await post(body(a.id, day, f, t));
    assert.equal(r.status, 409, `${f}-${t} ${r.text}`);
    assert.match(r.body.error, /已被登記/);
  }
  assert.deepEqual(await counts(), c);
});

test('D5 相鄰、不同教室同時段、開放時段邊界；可用時段正確', async () => {
  const a = await room(), b = await room(), day = nextDay();
  for (const [f, t] of [['10:00', '11:00'], ['09:00', '10:00'], ['11:00', '12:00'], ['08:00', '08:30'], ['21:30', '22:00']]) await made(body(a.id, day, f, t));
  await made(body(b.id, day, '10:00', '11:00'));
  await made(body(b.id, nextDay(), '08:00', '22:00'));
  const v = (await env.api(`/availability?date=${day}&room_id=${a.id}`)).body[0];
  assert.deepEqual(v.available.map((s) => s.start_at.slice(11) + '-' + s.end_at.slice(11)), ['08:30-09:00', '12:00-21:30']);
  assert.equal(v.occupied.length, 5);
  const w = (await env.api(`/availability?date=${day}&room_id=${a.id}&from=12:00&to=13:00`)).body[0];
  assert.equal(w.occupied.length, 0);
});

test('D6 容量邊界與無效人數', async () => {
  const a = await room(), day = nextDay();
  await made(body(a.id, day, '08:00', '09:00', { expected_attendees: 29 }));
  await made(body(a.id, day, '09:00', '10:00', { expected_attendees: 30 }));
  await made(body(a.id, day, '10:00', '11:00', { expected_attendees: 1 }));
  const c = await counts();
  const over = await post(body(a.id, day, '12:00', '13:00', { expected_attendees: 31 }));
  assert.equal(over.status, 409); assert.match(over.body.error, /容量/);
  for (const n of [0, -1, 1.5, '30', '三', null, true, 4294967296, 1e20, undefined]) {
    const r = await post(body(a.id, day, '12:00', '13:00', { expected_attendees: n }));
    assert.equal(r.status, 400, `${String(n)} → ${r.status} ${r.text}`);
  }
  assert.deepEqual(await counts(), c);
});

test('D7 修改：排除自身、重疊/超額/小教室拒絕且原資料不變、相鄰成功', async () => {
  const a = await room(), small = await room({ capacity: 4 }), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00'));
  await made(body(a.id, day, '13:00', '14:00'));
  assert.equal((await put(x, body(a.id, day, '10:00', '11:00', { activity_name: '只改名' }))).status, 200);
  assert.equal((await row(x.id)).activity_name, '只改名');
  assert.equal((await put(x, body(a.id, day, '10:30', '11:30'))).status, 200, '與自身重疊應可');
  const before = await row(x.id);
  for (const [change, status] of [
    [body(a.id, day, '12:30', '13:30'), 409], [body(a.id, day, '10:30', '11:30', { expected_attendees: 31 }), 409],
    [body(small.id, day, '10:30', '11:30'), 409], [body(999999, day, '10:30', '11:30'), 404],
    [body(a.id, '2020-01-01', '10:00', '11:00'), 400], [body(a.id, day, '10:15', '11:00'), 400]]) {
    const r = await put(x, change); assert.equal(r.status, status, r.text);
  }
  assert.deepEqual(await row(x.id), before);
  assert.equal((await put(x, body(a.id, day, '12:00', '13:00'))).status, 200);
  assert.equal((await put(x, body(a.id, day, '14:00', '15:00'))).status, 200);
});

test('D8 取消後可重訂、不可復原、可用時段正確', async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00'));
  assert.equal((await del(x)).status, 204);
  assert.equal((await del(x)).status, 204);
  assert.equal((await env.api(`/availability?date=${day}&room_id=${a.id}`)).body[0].occupied.length, 0);
  assert.equal((await env.api(`/bookings?date=${day}&room_id=${a.id}`)).body.length, 0);
  await made(body(a.id, day, '10:00', '11:00'));
  assert.equal((await put(x, body(a.id, day, '15:00', '16:00', { status: 'confirmed' }))).status, 409);
  assert.equal((await row(x.id)).status, 'cancelled');
});

const tally = (rs) => rs.map((r) => r.status).sort().join(',');
const one = (ok, n) => [ok, ...Array(n - 1).fill(409)].sort().join(',');
const confirmed = async (roomId, day) => (await sql("SELECT COUNT(*) n FROM bookings WHERE room_id=? AND status='confirmed' AND DATE(start_at)=?", [roomId, day]))[0].n;

test('D9 同時 10 請求 ×5 輪（每輪新空教室）', { timeout: 60000 }, async () => {
  for (let i = 0; i < 5; i++) {
    const a = await room(), day = nextDay();
    const rs = await Promise.all(Array.from({ length: 10 }, () => post(body(a.id, day, '10:00', '11:00'))));
    assert.equal(tally(rs), one(201, 10), `round ${i}`);
    assert.equal(await confirmed(a.id, day), 1);
  }
});

test('D9 交錯重疊並發 20 請求 ×5 輪：結果不得互相重疊', { timeout: 60000 }, async () => {
  const slots = [['09:00', '10:30'], ['10:00', '11:00'], ['10:30', '12:00'], ['09:30', '10:00']];
  for (let i = 0; i < 5; i++) {
    const a = await room(), day = nextDay();
    const rs = await Promise.all(Array.from({ length: 20 }, (_, k) => post(body(a.id, day, ...slots[(k + i) % 4]))));
    assert.ok(rs.every((r) => [201, 409].includes(r.status)), tally(rs));
    const [{ n }] = await sql("SELECT COUNT(*) n FROM bookings x JOIN bookings y ON x.room_id=y.room_id AND x.id<y.id AND x.start_at<y.end_at AND x.end_at>y.start_at WHERE x.room_id=? AND x.status='confirmed' AND y.status='confirmed'", [a.id]);
    assert.equal(n, 0);
  }
});

test('D9 並發改到同一空時段、雙向換教室、取消與修改競爭', { timeout: 60000 }, async () => {
  for (let i = 0; i < 5; i++) {
    const a = await room(), b = await room(), day = nextDay();
    const many = [];
    for (const h of ['08', '09', '10', '11', '12']) many.push(await made(body(a.id, day, h + ':00', h + ':30')));
    assert.equal(tally(await Promise.all(many.map((x) => put(x, body(b.id, day, '15:00', '16:00'))))), one(200, 5));
    assert.equal(await confirmed(b.id, day), 1);
    const p = await made(body(a.id, day, '18:00', '19:00')), q = await made(body(b.id, day, '19:00', '20:00'));
    const swap = await Promise.all([put(p, body(b.id, day, '20:00', '21:00')), put(q, body(a.id, day, '20:00', '21:00'))]);
    assert.equal(tally(swap), '200,200');
    const c = await made(body(a.id, day, '21:00', '21:30'));
    const [d, u] = await Promise.all([del(c), put(c, body(b.id, day, '21:00', '22:00'))]);
    assert.equal(d.status, 204, d.text); assert.ok([200, 409].includes(u.status), u.text);
    assert.equal((await row(c.id)).status, 'cancelled');
  }
});

test('D9 停用教室與建立並發：停用完成後不可再新增', async () => {
  const a = await room(), day = nextDay();
  const slots = ['08', '09', '10', '11', '12', '13'];
  const rs = await Promise.all([...slots.map((h) => post(body(a.id, day, h + ':00', h + ':30'))), env.api('/rooms/' + a.id, { method: 'DELETE', admin: true })]);
  assert.ok(rs.every((r) => [201, 204, 409].includes(r.status)), tally(rs));
  assert.equal((await post(body(a.id, day, '15:00', '16:00'))).status, 409);
});

test('D10 時間、欄位、格式不合法一律拒絕且不寫入', async () => {
  const a = await room(), day = nextDay();
  const c = await counts();
  const times = [['2020-01-01T10:00', '2020-01-01T11:00'], [`${day}T21:30`, '2032-01-01T08:00'], [`${day}T07:30`, `${day}T08:30`],
    [`${day}T21:30`, `${day}T22:30`], [`${day}T10:15`, `${day}T11:00`], [`${day}T10:00`, `${day}T10:45`], [`${day}T11:00`, `${day}T10:00`],
    [`${day}T10:00`, `${day}T10:00`], ['2031-02-30T10:00', '2031-02-30T11:00'], [`${day}T10:00:00`, `${day}T11:00:00`],
    [`${day}T10:00Z`, `${day}T11:00Z`], [`${day} 10:00`, `${day} 11:00`], ['abc', 'def'], [null, null], [1, 2], [`${day}T24:00`, `${day}T24:30`]];
  for (const [s, e] of times) {
    const r = await post({ ...body(a.id, day, '10:00', '11:00'), start_at: s, end_at: e });
    assert.equal(r.status, 400, `${s}~${e} → ${r.status} ${r.text}`);
  }
  for (const patch of [{ room_id: undefined }, { room_id: '1 OR 1=1' }, { room_id: -1 }, { activity_name: '' }, { activity_name: '   ' }, { activity_name: 'a'.repeat(151) },
    { activity_name: 5 }, { registrant: undefined }, { registrant: { name: 'x' } }, { registrant: { contact: 'x' } }, { registrant: { name: 'a'.repeat(121), contact: 'x' } }]) {
    const r = await post({ ...body(a.id, day, '10:00', '11:00'), ...patch });
    assert.equal(r.status, 400, `${JSON.stringify(patch).slice(0, 80)} → ${r.status} ${r.text}`);
  }
  for (const [opt, status] of [[{ raw: '{bad' }, 400], [{ raw: '[]' }, 400], [{ raw: 'null' }, 400], [{ raw: 'x=1', type: 'text/plain' }, 415], [{ raw: JSON.stringify({ a: 'x'.repeat(20000) }) }, 413]]) {
    const r = await env.api('/bookings', { method: 'POST', ...opt });
    assert.equal(r.status, status, r.text);
  }
  for (const q of ['', '?date=x', '?date=2031-02-30', `?date=${day}&from=07:00`, `?date=${day}&from=11:00&to=10:00`, `?date=${day}&room_id=abc`, `?date=${day}&date=${day}`]) {
    assert.equal((await env.api('/availability' + q)).status, 400, q);
  }
  for (const patch of [{ capacity: 0 }, { capacity: '30' }, { name: '' }, { is_active: 'false' }, { location: '' }]) {
    const r = await env.api('/rooms', { method: 'POST', admin: true, data: { name: 'n', location: 'l', capacity: 1, ...patch } });
    assert.equal(r.status, 400, JSON.stringify(patch) + r.text);
  }
  assert.deepEqual(await counts(), c);
});

test('D10 SQL 注入與 HTML 字串原樣儲存、資料表完好；4 位元組中文與 emoji', async () => {
  const a = await room(), day = nextDay();
  const evil = `'; DROP TABLE bookings; -- <img src=x onerror=alert(1)> 𠮷😀`;
  const x = await made(body(a.id, day, '10:00', '11:00', { activity_name: evil }));
  assert.equal((await row(x.id)).activity_name, evil);
  assert.ok((await counts()).b > 0);
  const long = '😀'.repeat(150);
  const y = await made(body(a.id, day, '11:00', '12:00', { activity_name: long }));
  assert.equal((await row(y.id)).activity_name, long);
});

test('D10 UTC 儲存、台灣時間顯示', async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '08:00', '22:00'));
  const db = await row(x.id);
  assert.deepEqual([db.start_at, db.end_at], [`${day} 00:00:00`, `${day} 14:00:00`]);
  assert.equal((await env.api('/bookings/' + x.id, { code: x.management_code })).body.start_at, `${day}T08:00`);
});

test('D11 憑證、公開回應不外洩、僅存雜湊', async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00')), y = await made(body(a.id, day, '11:00', '12:00'));
  const before = await row(x.id);
  assert.equal(before.management_code_hash, createHash('sha256').update(x.management_code).digest('hex'));
  assert.ok(!JSON.stringify(before).includes(x.management_code));
  for (const code of [undefined, '', 'wrong', y.management_code, before.management_code_hash]) {
    for (const r of [await env.api('/bookings/' + x.id, { code }), await put(x, body(a.id, day, '14:00', '15:00'), { code }), await del(x, { code })]) {
      assert.equal(r.status, 401, `${code} ${r.status}`);
    }
  }
  assert.equal((await put(x, body(a.id, day, '14:00', '15:00'), { code: undefined, admin: true })).status, 401, '管理者不能代改，只能代取消');
  for (const admin of [undefined, 'wrong']) {
    for (const [u, o] of [['/registrants'], ['/registrants', { method: 'POST', data: person }], ['/rooms?all=1'], ['/rooms', { method: 'POST', data: a }],
      ['/rooms/' + a.id, { method: 'PUT', data: a }], ['/rooms/' + a.id, { method: 'DELETE' }]]) {
      assert.equal((await env.api(u, { ...o, admin })).status, 401, u);
    }
  }
  assert.deepEqual(await row(x.id), before);
  for (const u of ['/rooms', '/rooms/' + a.id, `/availability?date=${day}`, `/bookings?date=${day}`]) {
    const r = await env.api(u);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /QA代號|qa-secret|management_code|contact|registrant/, u);
  }
  assert.doesNotMatch((await env.api('/bookings/' + x.id, { code: x.management_code })).text, /hash|qa-secret|QA代號/);
  assert.equal((await del(x, { admin: true })).status, 204);
});

test('D11 靜態路徑不可讀到後端、設定檔', async () => {
  for (const p of ['/.env', '/server/db.js', '/%2e%2e/server/db.js', '/..%2fserver%2fdb.js', '/..%5cserver%5cdb.js', '/package.json', '/database/migrations/001_initial.sql']) {
    const r = await fetch(env.base + p);
    const t = await r.text();
    assert.ok(r.status >= 400 && !/mysql2|CREATE TABLE|DB_PASSWORD/.test(t), `${p} ${r.status}`);
  }
});

test('D3 重啟網站與 MySQL 後資料仍在；資料庫中斷回錯誤、不假成功、可恢復', { timeout: 120000 }, async () => {
  const a = await room(), day = nextDay();
  const x = await made(body(a.id, day, '10:00', '11:00'));
  const before = await row(x.id);
  await env.db.end();
  await env.stopDb();
  for (const r of [await post(body(a.id, day, '12:00', '13:00')), await env.api(`/availability?date=${day}`), await put(x, body(a.id, day, '14:00', '15:00')), await del(x), await env.api('/health')]) {
    assert.equal(r.status, 503, r.text);
    assert.doesNotMatch(r.text, /ECONN|127\.0\.0\.1|qa_app|SELECT|stack/);
  }
  await env.startDb(); await env.reconnect();
  assert.equal((await env.api('/health')).status, 200, '不重啟網站即恢復');
  await env.stopWeb(); await env.startWeb();
  assert.deepEqual(await row(x.id), before);
  assert.equal((await env.api('/bookings/' + x.id, { code: x.management_code })).body.start_at, `${day}T10:00`);
  assert.equal((await sql('SELECT COUNT(*) n FROM bookings WHERE room_id=?', [a.id]))[0].n, 1);
});

test('伺服器日誌不含聯絡資料或密碼', () => {
  assert.doesNotMatch(env.serverLog, /qa-secret|QA代號/);
  assert.ok(!env.serverLog.includes(env.admin) && !env.serverLog.includes(env.appEnv.DB_PASSWORD));
});
