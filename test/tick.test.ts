import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tick } from '../src/scheduler/tick.js';
import { previewNotification, truncate } from '../src/scheduler/messages.js';
import { FakeNotifier } from '../src/notifier/fake.js';
import { addTask, completeTask, rescheduleTask, snoozeTask, cancelTask, requireTask } from '../src/core/tasks.js';
import { tmpDb } from './helpers.js';
import type { DB } from '../src/storage/db.js';

const TZ = 'Europe/Tirane';
const T0 = new Date('2026-11-28T14:00:00.000Z'); // Sat 15:00 local
const min = (n: number) => new Date(T0.getTime() + n * 60_000);

class Clock {
  t: Date;
  constructor(t: Date) { this.t = t; }
  now = () => this.t;
  set(d: Date) { this.t = d; }
}

function setup() {
  const { db } = tmpDb();
  const notifier = new FakeNotifier();
  const clock = new Clock(T0);
  const run = () => tick({ db, notifier, now: clock.now, tz: TZ });
  return { db, notifier, clock, run };
}

const add = (db: DB, title: string, due: Date | null, now = new Date(T0.getTime() - 3600_000)) =>
  addTask(db, { title, due, context: 'ctx', project: 'demo', branch: 'main' }, now).id;

test('fires due tasks once, not future ones, not undated', async () => {
  const { db, notifier, clock, run } = setup();
  const due = add(db, 'due now', T0);
  const future = add(db, 'later', min(10));
  add(db, 'undated', null);

  let r = await run();
  assert.deepEqual(r.sent, [due]);
  assert.equal(notifier.sent.length, 1);
  assert.equal(notifier.sent[0]!.summary, 'due now');
  assert.equal(notifier.sent[0]!.urgency, 'normal');
  assert.match(notifier.sent[0]!.body, /Due today 15:00/);
  assert.match(notifier.sent[0]!.body, /demo · main/);
  assert.doesNotMatch(notifier.sent[0]!.body, /#\d/, "no task id in the notification");
  assert.equal(requireTask(db, due).notify_state, 'sent');

  // Following ticks: no repeats.
  for (let i = 1; i <= 5; i++) { clock.set(min(i)); r = await run(); assert.equal(r.sent.length, 0); }
  assert.equal(notifier.sent.length, 1);

  clock.set(min(10));
  r = await run();
  assert.deepEqual(r.sent, [future]);
});

test('done and cancelled tasks never fire', async () => {
  const { db, notifier, run } = setup();
  const a = add(db, 'a', min(-1));
  const b = add(db, 'b', min(-1));
  completeTask(db, a, T0);
  cancelTask(db, b, T0);
  const r = await run();
  assert.equal(r.claimed, 0);
  assert.equal(notifier.sent.length, 0);
});

test('snooze defers and re-arms; reschedule re-arms for the new time', async () => {
  const { db, notifier, clock, run } = setup();
  const id = add(db, 'snoozy', T0);
  await run();
  assert.equal(notifier.sent.length, 1);

  snoozeTask(db, id, min(30), T0);
  assert.equal(requireTask(db, id).notify_state, 'pending');
  clock.set(min(29));
  await run();
  assert.equal(notifier.sent.length, 1, 'not before snoozed_until');
  clock.set(min(30));
  await run();
  assert.equal(notifier.sent.length, 2, 'fires at snoozed_until');

  rescheduleTask(db, id, min(120), min(30));
  const t = requireTask(db, id);
  assert.equal(t.snoozed_until, null);
  assert.equal(t.notify_state, 'pending');
  clock.set(min(119)); await run();
  assert.equal(notifier.sent.length, 2);
  clock.set(min(120)); await run();
  assert.equal(notifier.sent.length, 3);
});

test('snoozed into the future suppresses a past due_at', async () => {
  const { db, notifier, run } = setup();
  const id = add(db, 'x', min(-60));
  snoozeTask(db, id, min(5), T0);
  await run();
  assert.equal(notifier.sent.length, 0);
});

test('failure → retry → eventual delivery, attempts counted, error stored', async () => {
  const { db, notifier, clock, run } = setup();
  const id = add(db, 'flaky', T0);
  notifier.failNext = 2;
  let r = await run();
  assert.deepEqual(r.failed.map((f) => f.id), [id]);
  let t = requireTask(db, id);
  assert.equal(t.notify_state, 'failed');
  assert.equal(t.notify_attempts, 1);
  assert.equal(t.last_notify_error, 'fake failure');

  clock.set(min(1)); await run();
  assert.equal(requireTask(db, id).notify_attempts, 2);
  clock.set(min(2)); r = await run();
  assert.deepEqual(r.sent, [id]);
  t = requireTask(db, id);
  assert.equal(t.notify_state, 'sent');
  assert.equal(t.last_notify_error, null);
  assert.equal(notifier.sent.length, 1);
  clock.set(min(3)); await run();
  assert.equal(notifier.sent.length, 1, 'no duplicate after success');
});

test('gives up after 5 failed attempts; snooze re-arms', async () => {
  const { db, notifier, clock, run } = setup();
  const id = add(db, 'doomed', T0);
  notifier.failNext = 100;
  for (let i = 0; i < 8; i++) { clock.set(min(i)); await run(); }
  assert.equal(notifier.attempts, 5);
  assert.equal(requireTask(db, id).notify_attempts, 5);
  notifier.failNext = 0;
  snoozeTask(db, id, min(9), min(8));
  clock.set(min(9)); await run();
  assert.equal(notifier.sent.length, 1);
});

test("rows stuck in 'sending' > 5 min are recovered and delivered", async () => {
  const { db, notifier, clock, run } = setup();
  const id = add(db, 'stuck', T0);
  db.prepare("UPDATE tasks SET notify_state='sending', notify_claim_token='dead', notify_claimed_at=? WHERE id=?")
    .run(min(0).toISOString(), id);
  clock.set(min(4)); let r = await run();
  assert.equal(r.recovered, 0, 'not yet 5 minutes');
  assert.equal(notifier.sent.length, 0);
  clock.set(min(6)); r = await run();
  assert.equal(r.recovered, 1);
  assert.deepEqual(r.sent, [id]);
  assert.equal(requireTask(db, id).notify_state, 'sent');
});

test('no session: nothing claimed or marked, delivered on a later tick', async () => {
  const { db, notifier, clock, run } = setup();
  const id = add(db, 'boot', T0);
  notifier.isAvailable = false;
  const r = await run();
  assert.equal(r.status, 'no-session');
  assert.equal(requireTask(db, id).notify_state, 'pending');
  assert.equal(requireTask(db, id).notify_attempts, 0);
  notifier.isAvailable = true;
  clock.set(min(1));
  assert.deepEqual((await run()).sent, [id]);
});

test('more than 3 missed → ONE grouped critical notification', async () => {
  const { db, notifier, clock, run } = setup();
  const ids = [add(db, 'm1', min(-60)), add(db, 'm2', min(-30)), add(db, 'm3', min(-20)), add(db, 'm4', min(-10))];
  const current = add(db, 'current', min(-1));
  clock.set(T0);
  const r = await run();
  assert.equal(r.grouped, true);
  assert.equal(notifier.sent.length, 2);
  const g = notifier.sent.find((n) => n.kind === 'group')!;
  assert.equal(g.summary, '4 missed reminders');
  assert.equal(g.urgency, 'critical');
  assert.deepEqual(g.taskIds, ids);
  assert.match(g.body, /m1 \(was due 14:00\)/);
  const c = notifier.sent.find((n) => n.kind === 'single')!;
  assert.deepEqual(c.taskIds, [current]);
  assert.equal(c.urgency, 'normal');
  for (const id of [...ids, current]) assert.equal(requireTask(db, id).notify_state, 'sent');
});

test('3 or fewer missed → individual "Missed – was due" notifications', async () => {
  const { db, notifier, run } = setup();
  add(db, 'm1', min(-60));
  add(db, 'm2', min(-15));
  add(db, 'm3', min(-6));
  const r = await run();
  assert.equal(r.grouped, false);
  assert.equal(notifier.sent.length, 3);
  for (const n of notifier.sent) {
    assert.equal(n.urgency, 'critical');
    assert.match(n.body, /^Missed – was due \d\d:\d\d/);
  }
  assert.match(notifier.sent[0]!.body, /^Missed – was due 14:00/);
});

test('due 4 minutes ago is not "missed"', async () => {
  const { db, notifier, run } = setup();
  add(db, 'slightly late', min(-4));
  await run();
  assert.equal(notifier.sent[0]!.urgency, 'normal');
});

test('grouped failure marks all members failed, and the group retries', async () => {
  const { db, notifier, clock, run } = setup();
  const ids = [1, 2, 3, 4].map((i) => add(db, `m${i}`, min(-30 - i)));
  notifier.failNext = 1;
  await run();
  for (const id of ids) assert.equal(requireTask(db, id).notify_state, 'failed');
  clock.set(min(1));
  const r = await run();
  assert.equal(r.grouped, true);
  assert.deepEqual([...r.sent].sort(), [...ids].sort());
});

test('concurrent ticks in one process: lock + claim prevent duplicates', async () => {
  const { db, notifier, clock } = setup();
  for (let i = 0; i < 3; i++) add(db, `c${i}`, T0);
  notifier.delayMs = 30;
  const results = await Promise.all([1, 2, 3].map(() => tick({ db, notifier, now: clock.now, tz: TZ })));
  assert.equal(notifier.sent.length, 3);
  assert.equal(results.filter((r) => r.status === 'locked').length, 2);
});

test('a snooze during sending is not overwritten by markSent', async () => {
  const { db, clock } = setup();
  const id = add(db, 'race', T0);
  const slow = new FakeNotifier();
  slow.send = async (n) => {
    snoozeTask(db, id, min(60), T0); // user snoozes while notification is in flight
    slow.sent.push(n);
    return { ok: true, id: '1' };
  };
  await tick({ db, notifier: slow, now: clock.now, tz: TZ });
  const t = requireTask(db, id);
  assert.equal(t.notify_state, 'pending', 'snooze wins');
  assert.equal(t.snoozed_until, min(60).toISOString());
});

test('preview is identical to the notification actually sent on time', async () => {
  const { db, notifier, run } = setup();
  const id = add(db, 'previewed', T0);
  const expected = previewNotification(requireTask(db, id), TZ);
  await run();
  const { expireMs: _shownFor, ...sent } = notifier.sent[0]!; // display time isn't part of what it looks like
  assert.deepEqual(sent, expected);
  assert.equal(previewNotification(requireTask(db, add(db, 'undated', null)), TZ), null);
});

test('long context is cut at a sentence or word boundary, never mid-word', () => {
  // word boundary
  const words = 'First sentence is here. ' + 'word '.repeat(80);
  assert.equal(truncate(words, 250), 'First sentence is here. ' + 'word '.repeat(45).trim() + '…');
  // sentence boundary when it keeps at least half the room
  const sentences = 'A'.repeat(150) + '. ' + 'B'.repeat(150);
  assert.equal(truncate(sentences, 250), 'A'.repeat(150) + '. …');
  // a single huge word is hard-cut
  assert.equal(truncate('x'.repeat(300), 250), 'x'.repeat(249) + '…');
  assert.equal(truncate('fits', 250), 'fits');
});

test('notifications stay on screen for the display time; missed ones until dismissed', async () => {
  const { db, notifier, run } = setup();
  add(db, 'on time', T0);
  add(db, 'missed', min(-30));
  await run();
  const onTime = notifier.sent.find((n) => n.summary === 'on time')!;
  const missed = notifier.sent.find((n) => n.summary === 'missed')!;
  assert.equal(onTime.expireMs, 20_000, 'default 20 s');
  assert.equal(missed.urgency, 'critical');
  assert.equal(missed.expireMs, undefined, 'critical: no timeout');
});
