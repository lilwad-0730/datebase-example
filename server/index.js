import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { pool, query, transaction } from './db.js';
import {
  HttpError, bookingTimes, freeIntervals, id, invalid, localDateTime, object,
  optionalText, positiveInt, requiredText, windowFor
} from './validation.js';

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
const api = express.Router();
app.use('/api', api);
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (['POST', 'PUT'].includes(req.method) && !req.is('application/json')) {
    throw new HttpError(415, '請使用 application/json。');
  }
  next();
});
api.use(express.json({ limit: '16kb' }));

const roomFields = 'id, name, location, capacity, equipment, is_active';
const bookingFields = 'id, room_id, registrant_id, activity_name, start_at, end_at, expected_attendees, status';

function missing(label) {
  throw new HttpError(404, `找不到${label}。`);
}

function conflict(message) {
  throw new HttpError(409, message);
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function equal(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAdmin(req) {
  const password = process.env.ADMIN_PASSWORD;
  return Boolean(password && equal(hash(req.get('X-Admin-Password') ?? ''), hash(password)));
}

function adminOnly(req, res, next) {
  if (!process.env.ADMIN_PASSWORD) throw new HttpError(503, '尚未設定管理者密碼。');
  if (!isAdmin(req)) throw new HttpError(401, '管理者密碼錯誤或未填寫。');
  next();
}

function authorizeBooking(req, booking, allowAdmin = false) {
  if (allowAdmin && isAdmin(req)) return;
  const code = req.get('X-Booking-Code') ?? '';
  if (!booking.management_code_hash || !equal(hash(code), booking.management_code_hash)) {
    throw new HttpError(401, '管理碼錯誤或未填寫。');
  }
}

function roomInput(body) {
  const data = object(body);
  const active = data.is_active;
  if (active !== undefined && typeof active !== 'boolean') invalid('啟用狀態須為布林值。');
  return [
    requiredText(data.name, '教室名稱', 120), requiredText(data.location, '位置', 255),
    positiveInt(data.capacity, '容量'), optionalText(data.equipment, '設備', 1000) ?? '', active === undefined ? null : Number(active)
  ];
}

function registrantInput(body) {
  const data = object(body);
  return [requiredText(data.name, '登記者姓名或展示代號', 120), requiredText(data.contact, '聯絡資料', 255)];
}

async function createRegistrant(connection, data) {
  const result = await query(connection, 'INSERT INTO registrants (name, contact) VALUES (?, ?)', registrantInput(data));
  return result.insertId;
}

function bookingInput(body) {
  const data = object(body);
  return {
    room: id(data.room_id),
    activity: requiredText(data.activity_name, '活動名稱', 150),
    people: positiveInt(data.expected_attendees, '預計人數'),
    ...bookingTimes(data.start_at, data.end_at)
  };
}

function displayBooking(booking) {
  return { ...booking, start_at: localDateTime(booking.start_at), end_at: localDateTime(booking.end_at) };
}

async function lockRooms(connection, ids) {
  const rooms = new Map();
  for (const roomId of [...new Set(ids)].sort((a, b) => a - b)) {
    const [room] = await query(connection, `SELECT ${roomFields} FROM rooms WHERE id = ? FOR UPDATE`, [roomId]);
    if (!room) missing('教室');
    rooms.set(roomId, room);
  }
  return rooms;
}

async function checkBooking(connection, room, booking, ownId = 0) {
  if (!room.is_active) conflict('這間教室已停用。');
  if (booking.people > room.capacity) conflict(`預計人數超過教室容量（${room.capacity} 人）。`);
  const [overlap] = await query(connection, `
    SELECT id FROM bookings
    WHERE room_id = ? AND status = 'confirmed' AND start_at < ? AND end_at > ? AND id <> ?
    LIMIT 1`, [room.id, booking.end, booking.start, ownId]);
  if (overlap) conflict('這個時段已被登記，請換一個時段。');
  if (Date.parse(booking.start.replace(' ', 'T') + 'Z') <= Date.now()) {
    invalid('開始時間須晚於現在。');
  }
}

async function getBooking(connection, bookingId, lock = false) {
  const [row] = await query(connection, `
    SELECT ${bookingFields}, management_code_hash FROM bookings WHERE id = ?${lock ? ' FOR UPDATE' : ''}
  `, [bookingId]);
  if (!row) missing('登記');
  const { management_code_hash, ...booking } = row;
  return { management_code_hash, booking };
}

async function withLockedBooking(req, bookingId, targetRoom, allowAdmin, update) {
  const retry = Symbol('room changed');
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await transaction(async (connection) => {
      const initial = await getBooking(connection, bookingId);
      authorizeBooking(req, initial, allowAdmin);
      const ids = targetRoom === null ? [initial.booking.room_id] : [initial.booking.room_id, targetRoom];
      const rooms = await lockRooms(connection, ids);
      const current = await getBooking(connection, bookingId, true);
      if (current.booking.room_id !== initial.booking.room_id) return retry;
      await update(connection, current.booking, rooms);
    });
    if (result !== retry) return;
  }
  conflict('這筆登記剛被移至其他教室，請重新查詢後再試。');
}

api.get('/health', async (req, res) => {
  await query(pool, 'SELECT management_code_hash FROM bookings LIMIT 1');
  res.json({ status: 'ok' });
});

api.get('/rooms', async (req, res) => {
  const all = req.query.all === '1';
  if (all && !isAdmin(req)) throw new HttpError(401, '管理者密碼錯誤或未填寫。');
  res.json(await query(pool, `SELECT ${roomFields} FROM rooms ${all ? '' : 'WHERE is_active = 1'} ORDER BY name, id`));
});

api.get('/rooms/:id', async (req, res) => {
  const [room] = await query(pool, `SELECT ${roomFields} FROM rooms WHERE id = ?`, [id(req.params.id)]);
  if (!room || (!room.is_active && !isAdmin(req))) missing('教室');
  res.json(room);
});

api.post('/rooms', adminOnly, async (req, res) => {
  const result = await query(pool, 'INSERT INTO rooms (name, location, capacity, equipment, is_active) VALUES (?, ?, ?, ?, COALESCE(?, 1))', roomInput(req.body));
  res.status(201).json({ id: result.insertId });
});

api.put('/rooms/:id', adminOnly, async (req, res) => {
  const roomId = id(req.params.id);
  const values = roomInput(req.body);
  await transaction(async (connection) => {
    const rooms = await lockRooms(connection, [roomId]);
    if (values[2] < rooms.get(roomId).capacity) {
      const [oversize] = await query(connection, `
        SELECT id FROM bookings WHERE room_id = ? AND status = 'confirmed'
          AND end_at > UTC_TIMESTAMP() AND expected_attendees > ? LIMIT 1`, [roomId, values[2]]);
      if (oversize) conflict('尚未結束的登記已超過新容量，請先處理該筆登記。');
    }
    await query(connection, 'UPDATE rooms SET name = ?, location = ?, capacity = ?, equipment = ?, is_active = COALESCE(?, is_active) WHERE id = ?', [...values, roomId]);
  });
  res.json({ id: roomId });
});

api.delete('/rooms/:id', adminOnly, async (req, res) => {
  const roomId = id(req.params.id);
  await transaction(async (connection) => {
    await lockRooms(connection, [roomId]);
    await query(connection, 'UPDATE rooms SET is_active = 0 WHERE id = ?', [roomId]);
  });
  res.sendStatus(204);
});

api.get('/admin/bookings/inactive-rooms', adminOnly, async (req, res) => {
  const rows = await query(pool, `
    SELECT b.id, b.room_id, r.name AS room_name, b.activity_name, b.start_at, b.end_at
    FROM rooms r JOIN bookings b ON b.room_id = r.id
    WHERE r.is_active = 0 AND b.status = 'confirmed' AND b.end_at > UTC_TIMESTAMP()
    ORDER BY b.start_at, b.id`);
  res.json(rows.map(displayBooking));
});

api.get('/registrants', adminOnly, async (req, res) => {
  res.json(await query(pool, 'SELECT id, name, contact FROM registrants ORDER BY id DESC'));
});

api.post('/registrants', adminOnly, async (req, res) => {
  res.status(201).json({ id: await createRegistrant(pool, req.body) });
});

api.get('/availability', async (req, res) => {
  const { start, end } = windowFor(req.query.date, req.query.from, req.query.to);
  const roomId = req.query.room_id === undefined ? null : id(req.query.room_id);
  const rows = await query(pool, `
    SELECT r.id, r.name, r.location, r.capacity, r.equipment, r.is_active,
      b.activity_name, b.start_at, b.end_at
    FROM rooms r LEFT JOIN bookings b ON b.room_id = r.id AND b.status = 'confirmed'
      AND b.start_at < ? AND b.end_at > ?
    WHERE r.is_active = 1${roomId === null ? '' : ' AND r.id = ?'}
    ORDER BY r.name, r.id, b.start_at, b.id`, roomId === null ? [end, start] : [end, start, roomId]);
  const rooms = new Map();
  for (const { activity_name, start_at, end_at, ...room } of rows) {
    if (!rooms.has(room.id)) rooms.set(room.id, { ...room, occupied: [] });
    if (start_at) rooms.get(room.id).occupied.push({ activity_name, start_at, end_at });
  }
  res.json([...rooms.values()].map(({ occupied, ...room }) => ({
    ...room,
    available: freeIntervals(occupied, start, end).map(displayBooking),
    occupied: occupied.map(displayBooking)
  })));
});

api.get('/bookings', async (req, res) => {
  const { start, end } = windowFor(req.query.date, req.query.from, req.query.to);
  const roomId = req.query.room_id === undefined ? null : id(req.query.room_id);
  const rows = await query(pool, `
    SELECT b.room_id, b.activity_name, b.start_at, b.end_at FROM bookings b
    JOIN rooms r ON r.id = b.room_id AND r.is_active = 1
    WHERE b.status = 'confirmed' AND b.start_at < ? AND b.end_at > ?${roomId === null ? '' : ' AND b.room_id = ?'}
    ORDER BY b.start_at, b.id`, roomId === null ? [end, start] : [end, start, roomId]);
  res.json(rows.map(displayBooking));
});

api.post('/bookings', async (req, res) => {
  const input = bookingInput(req.body);
  const code = randomBytes(16).toString('hex');
  const bookingId = await transaction(async (connection) => {
    const rooms = await lockRooms(connection, [input.room]);
    await checkBooking(connection, rooms.get(input.room), input);
    let registrantId;
    if (req.body.registrant_id !== undefined) {
      if (!isAdmin(req)) throw new HttpError(401, '使用既有登記者須提供管理者密碼。');
      registrantId = id(req.body.registrant_id);
      const [registrant] = await query(connection, 'SELECT id FROM registrants WHERE id = ?', [registrantId]);
      if (!registrant) missing('登記者');
    } else {
      registrantId = await createRegistrant(connection, req.body.registrant);
    }
    const result = await query(connection, `
      INSERT INTO bookings (room_id, registrant_id, activity_name, start_at, end_at, expected_attendees, management_code_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [input.room, registrantId, input.activity, input.start, input.end, input.people, hash(code)]);
    return result.insertId;
  });
  res.status(201).json({ id: bookingId, management_code: code });
});

api.get('/bookings/:id', async (req, res) => {
  const row = await getBooking(pool, id(req.params.id));
  authorizeBooking(req, row, true);
  res.json(displayBooking(row.booking));
});

api.put('/bookings/:id', async (req, res) => {
  const bookingId = id(req.params.id);
  const input = bookingInput(req.body);
  await withLockedBooking(req, bookingId, input.room, false, async (connection, current, rooms) => {
    if (current.status !== 'confirmed') conflict('這筆登記已取消。');
    if (!rooms.get(current.room_id).is_active) conflict('原教室已停用，這筆登記只能取消。');
    await checkBooking(connection, rooms.get(input.room), input, bookingId);
    await query(connection, `
      UPDATE bookings SET room_id = ?, activity_name = ?, start_at = ?, end_at = ?, expected_attendees = ?
      WHERE id = ?`, [input.room, input.activity, input.start, input.end, input.people, bookingId]);
  });
  res.json({ id: bookingId });
});

api.delete('/bookings/:id', async (req, res) => {
  const bookingId = id(req.params.id);
  await withLockedBooking(req, bookingId, null, true, async (connection, current) => {
    if (current.status === 'cancelled') return;
    await query(connection, "UPDATE bookings SET status = 'cancelled' WHERE id = ?", [bookingId]);
  });
  res.sendStatus(204);
});

api.use((req, res) => res.status(404).json({ error: '找不到這個 API。' }));
app.use(express.static(fileURLToPath(new URL('../web/', import.meta.url)), { dotfiles: 'deny', index: 'index.html' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON 格式不正確。' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: '資料太大。' });
  if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(err.code)) {
    return res.status(409).json({ error: '同時有人正在修改資料，請重試。' });
  }
  console.error('Request failed:', err.code ?? err.name);
  res.status(503).json({ error: '暫時無法讀寫資料，請稍後再試。' });
});

const port = Number(process.env.PORT ?? 3000);
const listener = app.listen(port, process.env.HOST ?? '127.0.0.1', () => {
  console.log(`Activity room booking listening on port ${listener.address().port}`);
});
