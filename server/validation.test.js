import assert from 'node:assert/strict';
import test from 'node:test';
import { bookingTimes, freeIntervals, localDateTime, windowFor } from './validation.js';

test('validates Taipei calendar and half hour opening times', () => {
  assert.deepEqual(windowFor('2028-02-29', '08:30', '22:00'), {
    start: '2028-02-29 00:30:00', end: '2028-02-29 14:00:00'
  });
  assert.equal(localDateTime('2028-02-29 00:30:00'), '2028-02-29T08:30');
  for (const args of [['2027-02-29'], ['2028-02-29', '08:01'], ['2028-02-29', '22:00', '22:30']]) {
    assert.throws(() => windowFor(...args), { status: 400 });
  }
  assert.throws(() => bookingTimes('2099-01-01T21:30', '2099-01-02T08:30'), { status: 400 });
  assert.throws(() => bookingTimes('2000-01-01T10:00', '2000-01-01T11:00'), { status: 400 });
});

test('clips busy ranges and joins adjacent bookings when finding gaps', () => {
  const bookings = [
    { start_at: '08:00', end_at: '09:30' },
    { start_at: '09:30', end_at: '10:00' },
    { start_at: '11:00', end_at: '13:00' }
  ];
  assert.deepEqual(freeIntervals(bookings, '09:00', '12:00'), [{ start_at: '10:00', end_at: '11:00' }]);
});
