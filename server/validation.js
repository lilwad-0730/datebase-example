export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function invalid(message) {
  throw new HttpError(400, message);
}

export function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > max) {
    invalid(`${label}須填寫，最多 ${max} 字。`);
  }
  return value.trim();
}

export function optionalText(value, label, max) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || [...value.trim()].length > max) {
    invalid(`${label}最多 ${max} 字。`);
  }
  return value.trim() || null;
}

export function positiveInt(value, label, max = 4294967295) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    invalid(`${label}須為 1 到 ${max} 的整數。`);
  }
  return value;
}

export function id(value) {
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) value = Number(value);
  return positiveInt(value, '編號');
}

export function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('請送出 JSON 物件。');
  return value;
}

export function date(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) invalid('日期格式須為 YYYY-MM-DD（2000–2099）。');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    invalid('日期不存在。');
  }
  return value;
}

export function windowFor(day, from = '08:00', to = '22:00') {
  date(day);
  if (typeof from !== 'string' || typeof to !== 'string' ||
      !/^(0[89]|1[0-9]|2[0-2]):(00|30)$/.test(from) ||
      !/^(0[89]|1[0-9]|2[0-2]):(00|30)$/.test(to) ||
      from >= to || to > '22:00') {
    invalid('請選擇同一天 08:00–22:00 內的時段，開始須早於結束，以 30 分鐘為單位。');
  }
  const utc = (clock) => {
    const iso = new Date(`${day}T${clock}:00+08:00`).toISOString();
    return iso.slice(0, 19).replace('T', ' ');
  };
  return { start: utc(from), end: utc(to) };
}

export function bookingTimes(startAt, endAt) {
  if (typeof startAt !== 'string' || typeof endAt !== 'string' ||
      startAt.length !== 16 || endAt.length !== 16 ||
      startAt[10] !== 'T' || endAt[10] !== 'T' || startAt.slice(0, 10) !== endAt.slice(0, 10)) {
    invalid('請輸入同一天的開始與結束時間。');
  }
  const window = windowFor(startAt.slice(0, 10), startAt.slice(11), endAt.slice(11));
  if (Date.parse(window.start.replace(' ', 'T') + 'Z') <= Date.now()) invalid('開始時間須晚於現在。');
  return window;
}

export function localDateTime(utc) {
  const time = Date.parse(utc.replace(' ', 'T') + 'Z');
  return new Date(time + 8 * 3600000).toISOString().slice(0, 16);
}

export function freeIntervals(bookings, start, end) {
  let cursor = start;
  const free = [];
  for (const booking of bookings) {
    const left = booking.start_at > start ? booking.start_at : start;
    const right = booking.end_at < end ? booking.end_at : end;
    if (left > cursor) free.push({ start_at: cursor, end_at: left });
    if (right > cursor) cursor = right;
  }
  if (cursor < end) free.push({ start_at: cursor, end_at: end });
  return free;
}
