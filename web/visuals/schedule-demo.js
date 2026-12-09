import { initVisuals } from './index.js';

const sample = (roomId, date) => {
  const slots = roomId === 1
    ? [['09:00', '10:30', '示例：社團會議'], ['13:00', '15:00', '示例：讀書會']]
    : [['10:00', '12:00', '示例：工作坊'], ['18:00', '20:00', '示例：排練']];
  return slots.map(([from, to, activity_name]) => ({ start_at: `${date}T${from}`, end_at: `${date}T${to}`, activity_name }));
};

initVisuals().mountSchedule(document.getElementById('schedule'), {
  date: '2026-11-27',
  load: async (date) => [
    { id: 1, name: '示例教室 A', occupied: sample(1, date) },
    { id: 2, name: '示例教室 B', occupied: sample(2, date) },
  ],
  onSelect(room, slot) {
    document.getElementById('picked').textContent = `示例：已選 ${room.name} ${slot.start_at.replace('T', ' ')}–${slot.end_at.slice(11)}`;
  },
});
