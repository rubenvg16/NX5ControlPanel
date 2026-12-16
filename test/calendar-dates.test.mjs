import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarDays, googleUrl, occurrences, shiftPeriod, localInput } from '../public/calendar-dates.js';

process.env.TZ = 'Europe/Madrid';

test('Monday-first weeks cross the year and months cover complete weeks including leap day', () => {
  assert.deepEqual(calendarDays('2025-01-05', 'week'), [
    '2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02', '2025-01-03', '2025-01-04', '2025-01-05',
  ]);
  const feb = calendarDays('2024-02-14', 'month');
  assert.equal(feb.length, 35);
  assert.deepEqual([feb[0], feb[31], feb.at(-1)], ['2024-01-29', '2024-02-29', '2024-03-03']);
  assert.equal(calendarDays('2025-03-31', 'month').length, 42);
  assert.equal(shiftPeriod('2025-01-31', 'month', 1), '2025-02-01');
  assert.equal(shiftPeriod('2025-01-01', 'month', -1), '2024-12-01');
  assert.equal(shiftPeriod('2025-03-25', 'week', 1), '2025-04-01');
});

test('weekly overnight events retain both local clocks across DST and include the final start day', () => {
  const series = occurrences('2025-03-23T23:30', '2025-03-24T01:00', '2025-03-30');
  assert.deepEqual(series, [
    { start: '2025-03-23T22:30:00.000Z', end: '2025-03-24T00:00:00.000Z' },
    { start: '2025-03-30T21:30:00.000Z', end: '2025-03-30T23:00:00.000Z' },
  ]);
  assert.equal(localInput(new Date(series[1].end)), '2025-03-31T01:00');
  const autumn = occurrences('2025-10-19T20:00', '2025-10-19T21:00', '2025-11-01');
  assert.equal(autumn.length, 2);
  assert.equal(autumn[1].start, '2025-10-26T19:00:00.000Z');
});

test('single event, invalid ranges, missing local hours and weekly limit', () => {
  const start = '2025-01-01T10:00';
  const end = '2025-01-01T11:00';
  assert.deepEqual(occurrences(start, end), [{ start: '2025-01-01T09:00:00.000Z', end: '2025-01-01T10:00:00.000Z' }]);
  assert.throws(() => occurrences(start, start), /posterior/);
  assert.throws(() => occurrences(start, end, '2024-12-31'), /anterior/);
  assert.throws(() => occurrences('2025-03-23T02:30', '2025-03-23T04:00', '2025-03-30'), /hora local/);
  assert.equal(occurrences(start, end, '2029-12-19').length, 260);
  assert.throws(() => occurrences(start, end, '2029-12-26'), /260/);
});

test('daily series includes the last local day, keeps clocks across DST and shares the 260 limit', () => {
  const daily = (start, end, until) => occurrences(start, end, until, 'daily');
  assert.deepEqual(daily('2025-03-29T19:00', '2025-03-29T20:00', '2025-03-30'), [
    { start: '2025-03-29T18:00:00.000Z', end: '2025-03-29T19:00:00.000Z' },
    { start: '2025-03-30T17:00:00.000Z', end: '2025-03-30T18:00:00.000Z' },
  ]);
  assert.throws(() => daily('2025-03-29T02:30', '2025-03-29T04:00', '2025-03-30'), /hora local/);
  const series = until => daily('2025-01-01T10:00', '2025-01-01T11:00', until);
  assert.equal(series('2025-09-17').length, 260);
  assert.throws(() => series('2025-09-18'), /260/);
});

test('Google template encodes only the chosen occurrence, with UTC end and no invitations', () => {
  const [, second] = occurrences('2025-12-24T23:30', '2025-12-25T02:00', '2025-12-31');
  const title = 'Revisión & scrim #2 + táctica';
  const url = new URL(googleUrl({ ...second, title, participants: ['test@example.org'] }));
  assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    action: 'TEMPLATE', text: title, dates: '20251231T223000Z/20260101T010000Z',
  });
});
