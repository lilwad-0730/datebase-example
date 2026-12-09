const byId = (id) => document.getElementById(id);
const searchForm = byId('search-form');
const bookingForm = byId('booking-form');
const lookupForm = byId('lookup-form');
const editForm = byId('edit-form');
const roomForm = byId('room-form');
const roomsGrid = byId('rooms');
const adminSelect = byId('admin-rooms');
let publicRooms = [];
let roomsLoaded = false;
let adminRooms = [];
let adminPassword = '';
let selectedBooking;
let receipt;
let searchVersion = 0;
const previews = new Set();

const visuals = import('./visuals/index.js').then(({ initVisuals }) => initVisuals()).catch(() => null);
function animate(method, ...args) {
  void visuals.then((module) => module?.[method](...args)).catch(() => {});
}

function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (css) el.className = css;
  return el;
}

function button(text, onClick) {
  const el = node('button', text, 'secondary');
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}

async function api(path, { method = 'GET', data, headers } = {}) {
  const requestHeaders = new Headers(headers);
  if (data !== undefined) requestHeaders.set('Content-Type', 'application/json');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const bookingWrite = method === 'POST' && path === '/bookings';
  const checkBeforeRetry = '請先查詢該教室與時段，確認是否已登記，再決定是否重送。';
  const unavailable = [502, 503, 504];
  const send = () => fetch('/api' + path, {
    method, headers: requestHeaders, body: data === undefined ? undefined : JSON.stringify(data),
    signal: controller.signal
  });
  let response;
  let result;
  try {
    response = await send();
    if (method === 'GET') {
      for (const retryDelay of [500, 1200]) {
        if (!unavailable.includes(response.status)) break;
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
        response = await send();
      }
    }
    if (response.status === 204) return;
    result = await response.json().catch((error) => {
      if (error?.name === 'SyntaxError') return null;
      throw error;
    });
  } catch {
    const message = controller.signal.aborted ? '連線逾時，伺服器未及時回覆。' : '連線中斷。';
    if (bookingWrite) throw new Error(message + checkBeforeRetry);
    throw new Error(message + '請確認網路並重新查詢結果。');
  } finally {
    clearTimeout(timeout);
  }
  if (unavailable.includes(response.status)) {
    const message = '服務暫時無法回覆，可能仍在喚醒。';
    throw new Error(message + (bookingWrite ? checkBeforeRetry : '請稍後再試。'));
  }
  if (!response.ok || result === null) throw new Error(result?.error || '伺服器暫時無法處理，請稍後再試。');
  return result;
}

function show(target, text = '', error = false) {
  target.textContent = text;
  target.classList.toggle('error', error);
  if (text) animate('feedback', target, error ? 'error' : 'success');
}

function reportWakeAfterDelay(target) {
  // 已有成功或錯誤訊息時不覆蓋，避免慢速連線時把結果蓋掉。
  return setTimeout(() => {
    if (!target.textContent) show(target, '正在連線，服務可能正在喚醒…');
  }, 650);
}

function wire(form, action) {
  const status = form.querySelector('.message');
  let pending = false;
  const run = async (handler = action) => {
    if (pending) return;
    pending = true;
    const buttons = form.querySelectorAll('button');
    buttons.forEach((el) => { el.disabled = true; });
    show(status);
    const wakeNotice = reportWakeAfterDelay(status);
    try {
      await handler(Object.fromEntries(new FormData(form)), status);
    } catch (error) {
      show(status, error.message, true);
    } finally {
      clearTimeout(wakeNotice);
      if (status.textContent === '正在連線，服務可能正在喚醒…') show(status);
      pending = false;
      buttons.forEach((el) => { el.disabled = false; });
    }
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run();
  });
  return run;
}

function localClock() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
}
const clockValues = Array.from({ length: 29 }, (_, i) =>
  String(8 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'));
for (const element of document.querySelectorAll('[data-times]')) {
  const isStart = element.dataset.times === 'start';
  const values = isStart ? clockValues.slice(0, -1) : clockValues.slice(1);
  element.replaceChildren(...values.map((value) => new Option(value, value)));
  element.value = isStart ? '08:00' : '22:00';
}

for (const form of [searchForm, bookingForm, editForm]) {
  form.elements.date.max = '2099-12-31';
  form.elements.date.min = form === searchForm ? '2000-01-01' : localClock().slice(0, 10);
  form.elements.date.value = localClock().slice(0, 10);
}

function roomOptions(select, rooms, placeholder, wanted = select.value) {
  select.replaceChildren(new Option(placeholder, ''), ...rooms.map((room) =>
    new Option(room.name + (room.is_active ? '' : '（已停用）'), room.id)));
  select.value = rooms.some((room) => String(room.id) === String(wanted)) ? wanted : '';
}

async function loadRooms() {
  publicRooms = await api('/rooms');
  roomsLoaded = true;
  roomOptions(searchForm.elements.room_id, publicRooms, '全部教室');
  roomOptions(bookingForm.elements.room_id, publicRooms, '選擇教室');
  refreshEditRooms();
}

function refreshEditRooms() {
  const select = editForm.elements.room_id;
  const wanted = select.value || selectedBooking?.room_id;
  roomOptions(select, publicRooms, '選擇教室', wanted);
  if (selectedBooking && !publicRooms.some((room) => room.id === selectedBooking.room_id)) {
    select.add(new Option('已停用的教室', selectedBooking.room_id));
    select.value = selectedBooking.room_id;
  }
}

function startBooking(room, interval) {
  if (synchronizeDate(interval.start_at.slice(0, 10))) void search();
  bookingForm.elements.room_id.value = room.id;
  bookingForm.elements.from.value = interval.start_at.slice(11);
  bookingForm.elements.to.value = clockValues[clockValues.indexOf(interval.start_at.slice(11)) + 1];
  location.hash = 'booking';
  byId('booking-title').focus();
}

function timeList(room, ranges, occupied) {
  const list = node('ul', undefined, 'rows');
  if (!ranges.length) return node('p', occupied ? '沒有占用紀錄。' : '沒有可用時段。', 'meta');
  for (const interval of ranges) {
    const li = node('li');
    li.append(node('strong', interval.start_at.slice(11) + '–' + interval.end_at.slice(11)));
    if (occupied) li.append(node('span', interval.activity_name));
    else {
      const firstFuture = clockValues.find((time) => interval.start_at.slice(0, 10) + 'T' + time > localClock() &&
        time >= interval.start_at.slice(11) && time < interval.end_at.slice(11));
      if (firstFuture) {
        li.append(button('選用時段', () => startBooking(room, {
          ...interval, start_at: interval.start_at.slice(0, 11) + firstFuture
        })));
      }
    }
    list.append(li);
  }
  return list;
}

function preview(room) {
  const details = node('details');
  const container = node('div');
  const fallback = node('p', '教室配置示意目前無法顯示。位置、容量與設備可在上方查看。', 'meta');
  container.append(fallback);
  details.append(node('summary', '教室配置示意'), container);
  let view;
  details.addEventListener('toggle', async () => {
    if (!details.open) {
      view?.destroy();
      previews.delete(view);
      view = undefined;
      container.replaceChildren(fallback);
      return;
    }
    const module = await visuals;
    if (!module || !details.open || !details.isConnected || view) return;
    view = module.mountRoomPreview(container, room);
    previews.add(view);
  });
  return details;
}

function renderRooms(rooms, date) {
  for (const view of previews) view.destroy();
  previews.clear();
  roomsGrid.replaceChildren(...rooms.map((room) => {
    const article = node('article', undefined, 'room');
    const occupied = node('details');
    occupied.append(node('summary', `已占用時段（${room.occupied.length} 筆）`), timeList(room, room.occupied, true));
    article.append(
      node('h3', room.name),
      node('p', `查詢日期：${date}`, 'meta room-date'),
      node('p', `${room.location}｜容量 ${room.capacity} 人`, 'meta'),
      node('p', `設備 ${room.equipment || '未提供'}`, 'meta'),
      node('h4', '可用時段'), timeList(room, room.available, false), occupied, preview(room)
    );
    return article;
  }));
  animate('enter', roomsGrid.children);
}

async function search() {
  const version = ++searchVersion;
  const submit = searchForm.querySelector('button');
  const status = byId('search-message');
  const params = new URLSearchParams(new FormData(searchForm));
  if (!params.get('room_id')) params.delete('room_id');
  submit.disabled = true;
  show(status, '查詢中…');
  const wakeNotice = setTimeout(() => {
    if (version === searchVersion) show(status, '正在連線，服務可能正在喚醒…');
  }, 650);
  try {
    if (!roomsLoaded) await loadRooms();
    const rooms = await api('/availability?' + params);
    if (version !== searchVersion) return;
    renderRooms(rooms, params.get('date'));
    show(status, rooms.length ? `找到 ${rooms.length} 間教室。` : '找不到啟用中的教室。');
  } catch (error) {
    if (version !== searchVersion) return;
    renderRooms([]);
    show(status, error.message, true);
  } finally {
    clearTimeout(wakeNotice);
    if (version === searchVersion) submit.disabled = false;
  }
}

let schedule = null;
let selectedDate = searchForm.elements.date.value;

function synchronizeDate(date, fromSchedule = false) {
  if (!date || date < searchForm.elements.date.min || date > searchForm.elements.date.max) return false;
  const changed = date !== selectedDate;
  selectedDate = date;
  searchForm.elements.date.value = date;
  bookingForm.elements.date.value = date;
  if (changed && !fromSchedule) schedule?.setDate(date);
  return changed;
}

function refreshViews() {
  void search();
  schedule?.refresh();
}

async function mountSchedule() {
  const container = byId('schedule');
  const module = await visuals;
  if (!container || !module) return;
  const view = module.mountSchedule(container, {
    load: (date) => api('/availability?date=' + encodeURIComponent(date) + '&from=08:00&to=22:00'),
    date: searchForm.elements.date.value,
    onDateChange: (date) => {
      if (synchronizeDate(date, true)) void search();
    },
    onSelect: (room, interval) => startBooking(room, interval),
  });
  schedule = view;
  container.hidden = !view;
}

function bookingPayload(form) {
  return {
    room_id: Number(form.room_id),
    activity_name: form.activity_name,
    expected_attendees: Number(form.expected_attendees),
    start_at: form.date + 'T' + form.from,
    end_at: form.date + 'T' + form.to
  };
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  synchronizeDate(searchForm.elements.date.value);
  void search();
});

for (const form of [searchForm, bookingForm]) {
  form.elements.date.addEventListener('change', () => {
    if (synchronizeDate(form.elements.date.value)) void search();
  });
}

wire(bookingForm, async (data, status) => {
  receipt = await api('/bookings', {
    method: 'POST', data: { ...bookingPayload(data), registrant: { name: data.name, contact: data.contact } }
  });
  byId('receipt-id').textContent = receipt.id;
  byId('receipt-code').textContent = receipt.management_code;
  bookingForm.elements.activity_name.value = '';
  show(status, '登記已儲存。');
  const confirmation = byId('receipt');
  confirmation.hidden = false;
  confirmation.focus();
  refreshViews();
});

function showBooking(booking, status) {
  selectedBooking = booking;
  editForm.hidden = true;
  if (booking.status === 'cancelled') {
    show(status, '這筆登記已取消。');
    return;
  }
  const fields = editForm.elements;
  refreshEditRooms();
  fields.room_id.value = booking.room_id;
  fields.date.value = booking.start_at.slice(0, 10);
  fields.from.value = booking.start_at.slice(11);
  fields.to.value = booking.end_at.slice(11);
  fields.activity_name.value = booking.activity_name;
  fields.expected_attendees.value = booking.expected_attendees;
  show(editForm.querySelector('.message'));
  editForm.hidden = false;
  byId('edit-title').focus();
}

let bookingCode = '';
let lookupVersion = 0;
lookupForm.addEventListener('input', () => {
  editForm.hidden = true;
  lookupVersion++;
});
wire(lookupForm, async (data, status) => {
  const version = ++lookupVersion;
  editForm.hidden = true;
  const booking = await api('/bookings/' + encodeURIComponent(data.id), {
    headers: { 'X-Booking-Code': data.code.trim() }
  });
  if (version !== lookupVersion) return;
  bookingCode = data.code.trim();
  showBooking(booking, status);
});

byId('use-receipt').addEventListener('click', () => {
  lookupForm.elements.id.value = receipt.id;
  lookupForm.elements.code.value = receipt.management_code;
  location.hash = 'manage';
  lookupForm.requestSubmit();
});

const runEdit = wire(editForm, async (data, status) => {
  const booking = selectedBooking;
  const payload = bookingPayload(data);
  await api('/bookings/' + booking.id, {
    method: 'PUT', headers: { 'X-Booking-Code': bookingCode }, data: payload
  });
  if (selectedBooking === booking) {
    selectedBooking = { ...booking, ...payload };
    show(status, '修改已儲存。');
  }
  refreshViews();
});

byId('cancel-booking').addEventListener('click', () => {
  if (!window.confirm('確定取消這筆登記？取消後會釋出時段。')) return;
  void runEdit(async () => {
    const booking = selectedBooking;
    await api('/bookings/' + booking.id, { method: 'DELETE', headers: { 'X-Booking-Code': bookingCode } });
    if (selectedBooking === booking) {
      showBooking({ ...booking, status: 'cancelled' }, lookupForm.querySelector('.message'));
      lookupForm.elements.id.focus();
    }
    refreshViews();
  });
});

function admin(path, options = {}, password = adminPassword) {
  return api(path, { ...options, headers: { 'X-Admin-Password': password } });
}

function renderAdminRooms(rooms, wanted = adminSelect.value) {
  adminRooms = rooms;
  roomOptions(adminSelect, rooms, '新增教室', wanted);
  fillRoomForm();
}

function fillRoomForm() {
  const room = adminRooms.find((item) => String(item.id) === adminSelect.value);
  for (const key of ['name', 'location', 'capacity', 'equipment']) {
    roomForm.elements.namedItem(key).value = room?.[key] ?? '';
  }
  roomForm.elements.is_active.checked = room ? Boolean(room.is_active) : true;
  show(roomForm.querySelector('.message'));
}

function renderRegistrants(rows) {
  const list = byId('admin-registrants');
  list.replaceChildren(...rows.map((row) => node('li', `#${row.id} ${row.name}｜${row.contact}`)));
  if (!rows.length) list.append(node('li', '沒有登記者資料。'));
}

const inactiveBookingsPath = '/admin/bookings/inactive-rooms';

function renderInactiveBookings(bookings) {
  const list = byId('inactive-bookings');
  list.replaceChildren(...bookings.map((booking) => {
    const item = node('li');
    const when = booking.start_at.replace('T', ' ') + '–' + booking.end_at.slice(11);
    item.append(node('span', `#${booking.id} ${booking.room_name}｜${booking.activity_name}｜${when}`),
      button('填入取消表單', () => {
        const field = byId('admin-cancel').elements.id;
        field.value = booking.id;
        field.focus();
      }));
    return item;
  }));
  if (!bookings.length) list.append(node('li', '目前沒有尚未結束的有效登記。'));
}

wire(byId('admin-login'), async (data, status) => {
  byId('admin-content').hidden = true;
  adminPassword = '';
  const [rooms, registrants, inactiveBookings] = await Promise.all([
    admin('/rooms?all=1', {}, data.password), admin('/registrants', {}, data.password),
    admin(inactiveBookingsPath, {}, data.password)
  ]);
  adminPassword = data.password;
  byId('admin-login').elements.password.value = '';
  renderAdminRooms(rooms);
  renderRegistrants(registrants);
  renderInactiveBookings(inactiveBookings);
  byId('admin-content').hidden = false;
  show(status, '管理已開啟。');
});

adminSelect.addEventListener('change', fillRoomForm);

wire(roomForm, async (data, status) => {
  const roomId = adminSelect.value;
  if (roomId && !data.is_active && adminRooms.find((room) => String(room.id) === roomId)?.is_active &&
      !window.confirm('確定停用教室？既有登記會保留，新登記將停止。')) return;
  const result = await admin('/rooms' + (roomId ? '/' + roomId : ''), {
    method: roomId ? 'PUT' : 'POST',
    data: { name: data.name, location: data.location, capacity: Number(data.capacity),
      equipment: data.equipment, is_active: Boolean(data.is_active) }
  });
  show(status, '教室已儲存。');
  try {
    const [rooms, inactiveBookings] = await Promise.all([admin('/rooms?all=1'), admin(inactiveBookingsPath)]);
    renderAdminRooms(rooms, result.id);
    renderInactiveBookings(inactiveBookings);
    show(status, '教室已儲存。');
    await loadRooms();
    refreshViews();
  } catch (error) {
    show(status, '教室已儲存，但重新查詢失敗。' + error.message, true);
  }
});

wire(byId('registrant-form'), async (data, status) => {
  await admin('/registrants', { method: 'POST', data });
  byId('registrant-form').reset();
  show(status, '登記者已建立。');
  try {
    renderRegistrants(await admin('/registrants'));
  } catch (error) {
    show(status, '登記者已建立，但重新查詢失敗。' + error.message, true);
  }
});

wire(byId('admin-cancel'), async (data, status) => {
  if (!window.confirm('確定代為取消這筆登記？')) return;
  await admin('/bookings/' + encodeURIComponent(data.id), { method: 'DELETE' });
  show(status, '登記已取消。');
  refreshViews();
  try {
    renderInactiveBookings(await admin(inactiveBookingsPath));
  } catch (error) {
    show(status, '登記已取消，但重新查詢停用教室登記失敗。' + error.message, true);
  }
});

void search();
void mountSchedule();
