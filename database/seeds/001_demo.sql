-- Run once on an empty demo database after the initial migration.
SET NAMES utf8mb4;
SET SESSION time_zone = '+00:00';
START TRANSACTION;

INSERT INTO rooms (id, name, location, capacity, equipment, is_active)
VALUES
    (1, '示範教室 A', '展示館 2 樓', 24, '投影機、白板', 1),
    (2, '示範教室 B', '展示館 3 樓', 12, '白板、移動桌椅', 1),
    (3, '示範教室 C', '展示館 1 樓', 16, '白板', 0);

INSERT INTO registrants (id, name, contact)
VALUES
    (1, '示範登記者甲', 'registrant-a@example.invalid'),
    (2, '示範登記者乙', 'registrant-b@example.invalid');

-- 2030-01-15 in Asia/Taipei: room A has 09:00–10:00, 10:00–11:00,
-- and a cancelled 11:00–12:00 booking. Room B has 09:00–10:00.
INSERT INTO bookings
    (id, room_id, registrant_id, activity_name, start_at, end_at, expected_attendees, status)
VALUES
    (1, 1, 1, '示範讀書會', '2030-01-15 01:00:00', '2030-01-15 02:00:00', 24, 'confirmed'),
    (2, 1, 2, '示範小組會議', '2030-01-15 02:00:00', '2030-01-15 03:00:00', 8, 'confirmed'),
    (3, 1, 1, '已取消的示範活動', '2030-01-15 03:00:00', '2030-01-15 04:00:00', 10, 'cancelled'),
    (4, 2, 2, '示範工作坊', '2030-01-15 01:00:00', '2030-01-15 02:00:00', 12, 'confirmed');

COMMIT;
