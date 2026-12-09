import { initVisuals } from './index.js';

const visuals = initVisuals();
const $ = (id) => document.getElementById(id);
visuals.mountRoomPreview($('room'), { name: '示例教室 A', location: '示例大樓 3 樓', capacity: 30, equipment: ['投影機', '白板'] });
$('enter').addEventListener('click', () => visuals.enter($('room')));
$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  const n = Number($('people').value);
  const ok = Number.isInteger(n) && n >= 1 && n <= 30;
  $('message').textContent = ok ? '示例：儲存成功。' : '示例：人數需介於 1 到 30。';
  visuals.feedback($('message'), ok ? 'success' : 'error');
});
