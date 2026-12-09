// 課表格式的資料整理（純函式）。時間皆為 API 回傳的台灣時間字串 YYYY-MM-DDTHH:MM。
const pad = (n) => String(n).padStart(2, '0');
const clock = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** 08:00–22:00，每格 30 分鐘。 */
export const SLOTS = Array.from({ length: 28 }, (_, i) => ({
  from: clock(480 + i * 30),
  to: clock(510 + i * 30),
}));

export const MIN_DATE = '2000-01-01';
export const MAX_DATE = '2099-12-31';

export const taipeiNow = (ms = Date.now()) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16);

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value)
    && value >= MIN_DATE && value <= MAX_DATE;
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

/** 該日期所在週的週一到週日（超出可查詢範圍的日期略去）。 */
export function weekDates(date) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter(isDate);
}

export function dateLabel(date) {
  const weekday = '日一二三四五六'[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${weekday}）`;
}

/** 教室名稱以 A 或 B 結尾（如「示範教室 A」），依 A、B 排序，每個代號取一間。 */
export function pickRooms(rooms, letters = ['A', 'B']) {
  const list = Array.isArray(rooms) ? rooms : [];
  return letters.map((letter) => {
    const pattern = new RegExp(`教室\\s*${letter}\\s*$`, 'i');
    return list.find((room) => pattern.test(String(room?.name ?? '').normalize('NFKC')));
  }).filter(Boolean);
}

/**
 * 回傳一欄的儲存格。occupied 不是陣列（沒拿到資料）時整欄為 unknown，絕不當成空檔。
 * 連續占用同一筆登記合併為一格（span）；被合併的列為 null。
 */
export function columnCells(date, occupied, now) {
  if (!Array.isArray(occupied)) return SLOTS.map((slot) => ({ type: 'unknown', span: 1, ...slot }));
  const cells = [];
  let previous = null;
  for (const slot of SLOTS) {
    const start = `${date}T${slot.from}`;
    const end = `${date}T${slot.to}`;
    const booking = occupied.find((b) => start < b.end_at && end > b.start_at);
    if (booking && previous?.booking === booking) {
      previous.cell.span++;
      previous.cell.to = slot.to;
      cells.push(null);
      continue;
    }
    const cell = booking
      ? { type: 'busy', span: 1, ...slot, name: String(booking.activity_name ?? '') }
      : { type: start > now ? 'free' : 'past', span: 1, ...slot };
    previous = booking ? { booking, cell } : null;
    cells.push(cell);
  }
  return cells;
}

/**
 * 回傳 Map(日期 -> 教室陣列)，失敗的日期沒有鍵。
 * 第一天先單獨請求（讓休眠中的服務只被喚醒一次），之後其餘並行。
 */
export async function loadDays(dates, load, stillWanted = () => true) {
  const one = async (date) => {
    try {
      const rooms = await load(date);
      return Array.isArray(rooms) ? [date, rooms] : null;
    } catch { return null; }
  };
  if (!dates.length) return new Map();
  const first = await one(dates[0]);
  const rest = stillWanted() ? await Promise.all(dates.slice(1).map(one)) : [];
  return new Map([first, ...rest].filter(Boolean));
}
