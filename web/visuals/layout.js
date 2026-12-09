// 教室示意的資料整理與配置（純函式）。僅為概念示意，不代表實際尺寸或位置。
export const MAX_SEATS = 60;

export function normalizeRoom(room) {
  const r = room && typeof room === 'object' ? room : {};
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const rawEq = Array.isArray(r.equipment) ? r.equipment : text(r.equipment).split(/[,，、;；\n]/);
  const capacity = Math.floor(Number(r.capacity));
  return {
    name: text(r.name) || '未命名教室',
    location: text(r.location),
    capacity: Number.isFinite(capacity) && capacity > 0 ? capacity : 0,
    equipment: rawEq.map(text).filter(Boolean),
  };
}

export function seatLayout(capacity, max = MAX_SEATS) {
  const count = Math.min(Math.max(0, Math.floor(capacity) || 0), max);
  if (!count) return { count: 0, columns: 0, rows: 0, seats: [] };
  const columns = Math.ceil(Math.sqrt(count * 1.4));
  const rows = Math.ceil(count / columns);
  // 座位座標正規化到 x:[-1,1]、z:[-1,1]（-z 為前方）
  const seats = Array.from({ length: count }, (_, i) => ({
    x: columns === 1 ? 0 : ((i % columns) / (columns - 1)) * 2 - 1,
    z: rows === 1 ? 0 : (Math.floor(i / columns) / (rows - 1)) * 2 - 1,
  }));
  return { count, columns, rows, seats };
}

export function equipmentFlags(equipment) {
  const has = (re) => equipment.some((e) => re.test(e));
  return {
    screen: has(/投影|螢幕|屏幕|電視|projector|screen|\btv\b/i),
    whiteboard: has(/白板|黑板|whiteboard|blackboard/i),
  };
}
