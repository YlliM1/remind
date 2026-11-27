import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatHuman, localDayBounds, offsetMinutesAt, parseTimeInput, resolveLocalWallTime,
  toLocalIso, wallTimeToDate,
} from '../src/core/time.js';
import { RemindError } from '../src/core/errors.js';

const TZ = 'Europe/Tirane';
const NOW = new Date('2026-11-27T22:39:00.000Z'); // Fri 23:39 CET

test('strict ISO with offset is accepted and converted to UTC', () => {
  assert.equal(parseTimeInput('2026-11-28T15:00:00+01:00', NOW, TZ).toISOString(), '2026-11-28T14:00:00.000Z');
  assert.equal(parseTimeInput('2026-11-28T15:00+01:00', NOW, TZ).toISOString(), '2026-11-28T14:00:00.000Z');
  assert.equal(parseTimeInput('2026-11-28T14:00:00Z', NOW, TZ).toISOString(), '2026-11-28T14:00:00.000Z');
  assert.equal(parseTimeInput('2026-11-28T09:30:00-05:30', NOW, TZ).toISOString(), '2026-11-28T15:00:00.000Z');
  assert.equal(parseTimeInput('2026-11-28T15:00:00.250+01:00', NOW, TZ).toISOString(), '2026-11-28T14:00:00.250Z');
});

test('invalid inputs are rejected with invalid_input', () => {
  const bad = [
    'tomorrow', 'at 3pm', '15:00', '2026-11-28', '2026-11-28T15:00:00', // no offset
    '2026-11-28 15:00:00+01:00', '2026-02-30T10:00:00+01:00', '2026-13-01T10:00:00Z',
    '2026-11-28T24:00:00Z', '2026-11-28T15:60:00Z', '2026-11-28T15:00:00+15:00',
    '+0m', '+5x', '+1.5h', '-1h', '+', '30m', '+1d2h', '', '+9999999m',
  ];
  for (const b of bad) {
    assert.throws(() => parseTimeInput(b, NOW, TZ), (e: unknown) => e instanceof RemindError && e.code === 'invalid_input', b);
  }
});

test('relative minutes/hours are durations truncated to the whole minute', () => {
  assert.equal(parseTimeInput('+30m', NOW, TZ).getTime() - NOW.getTime(), 30 * 60_000);
  assert.equal(parseTimeInput('+2h', NOW, TZ).getTime() - NOW.getTime(), 2 * 3_600_000);
  assert.equal(parseTimeInput(' +45m ', NOW, TZ).getTime() - NOW.getTime(), 45 * 60_000);
  const withSeconds = new Date('2026-11-27T23:16:25.700Z');
  assert.equal(parseTimeInput('+2m', withSeconds, TZ).toISOString(), '2026-11-27T23:18:00.000Z');
  assert.equal(parseTimeInput('+1h', withSeconds, TZ).toISOString(), '2026-11-28T00:16:00.000Z');
  assert.equal(toLocalIso(parseTimeInput('+1d', withSeconds, TZ), TZ), '2026-11-29T00:16:00+01:00');
});

test('relative days keep local wall-clock time across DST (spring forward)', () => {
  // Sat 2027-03-27 15:00 CET (+01) → Sun 2027-03-28 is the DST switch → +1d = 15:00 CEST (+02)
  const now = new Date('2027-03-27T14:00:00Z');
  const r = parseTimeInput('+1d', now, TZ);
  assert.equal(toLocalIso(r, TZ), '2027-03-28T15:00:00+02:00');
  assert.equal(r.getTime() - now.getTime(), 23 * 3_600_000); // a 23h day
  // +24h stays an exact duration
  assert.equal(toLocalIso(parseTimeInput('+24h', now, TZ), TZ), '2027-03-28T16:00:00+02:00');
});

test('relative days keep local wall-clock time across DST (fall back)', () => {
  const now = new Date('2027-10-30T13:00:00Z'); // Sat 15:00 CEST
  const r = parseTimeInput('+1d', now, TZ);
  assert.equal(toLocalIso(r, TZ), '2027-10-31T15:00:00+01:00');
  assert.equal(r.getTime() - now.getTime(), 25 * 3_600_000);
  assert.equal(toLocalIso(parseTimeInput('+1w', now, TZ), TZ), '2027-11-06T15:00:00+01:00');
});

test('offsets are correct on both sides of DST transitions', () => {
  assert.equal(offsetMinutesAt(new Date('2027-03-28T00:59:59Z'), TZ), 60);
  assert.equal(offsetMinutesAt(new Date('2027-03-28T01:00:00Z'), TZ), 120);
  assert.equal(offsetMinutesAt(new Date('2027-10-31T00:59:59Z'), TZ), 120);
  assert.equal(offsetMinutesAt(new Date('2027-10-31T01:00:00Z'), TZ), 60);
});

test('wall time in a DST gap shifts forward; in an overlap picks the earlier instant', () => {
  const gap = wallTimeToDate({ year: 2027, month: 3, day: 28, hour: 2, minute: 30, second: 0 }, TZ);
  assert.equal(toLocalIso(gap, TZ), '2027-03-28T03:30:00+02:00');
  const overlap = wallTimeToDate({ year: 2027, month: 10, day: 31, hour: 2, minute: 30, second: 0 }, TZ);
  assert.equal(toLocalIso(overlap, TZ), '2027-10-31T02:30:00+02:00');
  assert.equal(overlap.toISOString(), '2027-10-31T00:30:00.000Z');
});

test('resolveLocalWallTime attaches the DST-correct offset', () => {
  assert.equal(resolveLocalWallTime('2026-11-30T09:00', TZ).local_iso, '2026-11-30T09:00:00+01:00');
  assert.equal(resolveLocalWallTime('2027-04-05T09:00', TZ).local_iso, '2027-04-05T09:00:00+02:00');
  const g = resolveLocalWallTime('2027-03-28T02:30', TZ);
  assert.equal(g.adjusted_for_dst_gap, true);
  assert.throws(() => resolveLocalWallTime('2027-04-05T09:00+02:00', TZ));
  assert.throws(() => resolveLocalWallTime('2027-02-30T09:00', TZ));
});

test('local day bounds handle 23h and 25h days', () => {
  const spring = localDayBounds(new Date('2027-03-28T10:00:00Z'), TZ);
  assert.equal(spring.end.getTime() - spring.start.getTime(), 23 * 3_600_000);
  const fall = localDayBounds(new Date('2027-10-31T10:00:00Z'), TZ);
  assert.equal(fall.end.getTime() - fall.start.getTime(), 25 * 3_600_000);
  const normal = localDayBounds(NOW, TZ);
  assert.equal(toLocalIso(normal.start, TZ), '2026-11-27T00:00:00+01:00');
  assert.equal(toLocalIso(normal.end, TZ), '2026-11-28T00:00:00+01:00');
});

test('human formatting is local and relative to today', () => {
  assert.equal(formatHuman(new Date('2026-11-27T22:50:00Z'), NOW, TZ), 'today 23:50');
  assert.equal(formatHuman(new Date('2026-11-28T08:00:00Z'), NOW, TZ), 'tomorrow 09:00');
  assert.equal(formatHuman(new Date('2026-11-30T08:00:00Z'), NOW, TZ), 'Mon 30 Nov 09:00');
  assert.equal(formatHuman(new Date('2027-01-04T08:00:00Z'), NOW, TZ), 'Mon 4 Jan 2027 09:00');
});

test('other zones work too (America/New_York, Asia/Kolkata)', () => {
  const ny = parseTimeInput('+1d', new Date('2027-03-13T17:00:00Z'), 'America/New_York'); // Sat 12:00 EST
  assert.equal(toLocalIso(ny, 'America/New_York'), '2027-03-14T12:00:00-04:00');
  assert.equal(toLocalIso(new Date('2026-11-27T22:39:00Z'), 'Asia/Kolkata'), '2026-11-28T04:09:00+05:30');
});
