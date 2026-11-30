import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CLI, baseEnv, fakeNotifyCmd, makeGitRepo, readNotifyLog, runCli, runCliAsync, tmpDir } from './helpers.js';

const NEEDS_BASH = process.platform === 'win32' ? 'needs bash' : false;
const FAKE_NOW = '2026-11-28T14:00:00.000Z'; // Sat 15:00 Europe/Tirane

function env(extra: Record<string, string> = {}) {
  const dir = tmpDir();
  return { dir, env: baseEnv(path.join(dir, 'remind.db'), { REMIND_FAKE_NOW: FAKE_NOW, ...extra }) };
}

test('persistence across separate processes', () => {
  const { env: e } = env();
  const a = runCli(['add', 'Persist me', '--at', '+1h', '--context', 'Check it survives.', '--json'], e);
  assert.equal(a.code, 0, a.stderr);
  const id = a.json.task.id;
  const b = runCli(['show', String(id), '--json'], e);
  assert.equal(b.json.task.title, 'Persist me');
  assert.equal(b.json.task.due_local, '2026-11-28T16:00:00+01:00');
  assert.equal(b.json.task.due_at, '2026-11-28T15:00:00.000Z');
  runCli(['done', String(id)], e);
  const c = runCli(['list', '--status', 'done', '--json'], e);
  assert.equal(c.json.count, 1);
  assert.equal(c.json.tasks[0].status, 'done');
});

test('git context is auto-detected from cwd; flags override', () => {
  const { dir, env: e } = env();
  const repo = makeGitRepo(dir);
  const a = runCli(['add', 'In repo', '--json'], e, repo);
  assert.equal(a.json.task.project_name, 'demo-app');
  assert.equal(a.json.task.git_branch, 'feature/x');
  assert.match(a.json.task.git_commit, /^[0-9a-f]{7,}$/);
  assert.equal(a.json.task.repo_path, fs.realpathSync.native(repo));
  const b = runCli(['add', 'Override', '--project', 'other', '--branch', 'main', '--json'], e, repo);
  assert.equal(b.json.task.project_name, 'other');
  assert.equal(b.json.task.git_branch, 'main');
  const c = runCli(['add', 'Outside', '--json'], e, dir);
  assert.equal(c.json.task.project_name, null);
  // --repo filter
  const l = runCli(['list', '--repo', '--json'], e, repo);
  assert.deepEqual(l.json.tasks.map((t: any) => t.title).sort(), ['In repo', 'Override']);
  assert.equal(runCli(['list', '--repo', '--json'], e, dir).code, 2);
});

test('filters: project, status, today, overdue, upcoming, from/to', () => {
  const { env: e } = env();
  const add = (title: string, at: string | null, project = 'alpha') =>
    runCli(['add', title, ...(at ? ['--at', at] : []), '--project', project, '--no-git', '--json'], e).json.task.id;
  // REMIND_FAKE_NOW is 15:00; adding a past time is rejected, so create overdue items via a different clock.
  const earlier = { ...e, REMIND_FAKE_NOW: '2026-11-27T08:00:00.000Z' };
  const overdueYesterday = runCli(['add', 'yesterday', '--at', '2026-11-27T12:00:00+01:00', '--project', 'alpha', '--no-git', '--json'], earlier).json.task.id;
  const overdueToday = runCli(['add', 'this morning', '--at', '2026-11-28T10:00:00+01:00', '--project', 'beta', '--no-git', '--json'], earlier).json.task.id;
  const tonight = add('tonight', '2026-11-28T20:00:00+01:00');
  const tomorrow = add('tomorrow', '2026-11-29T09:00:00+01:00', 'beta');
  const nextWeek = add('next week', '+7d');
  const undated = add('undated', null);
  const done = add('done one', '+1h');
  runCli(['done', String(done)], e);

  const ids = (args: string[]) => runCli(['list', ...args, '--json'], e).json.tasks.map((t: any) => t.id);
  assert.deepEqual(ids([]), [overdueYesterday, overdueToday, tonight, tomorrow, nextWeek, undated]);
  assert.deepEqual(ids(['--project', 'beta']), [overdueToday, tomorrow]);
  assert.deepEqual(ids(['--project', 'BETA']), [overdueToday, tomorrow], 'project match is case-insensitive');
  assert.deepEqual(ids(['--today']), [overdueYesterday, overdueToday, tonight]);
  assert.deepEqual(ids(['--overdue']), [overdueYesterday, overdueToday]);
  assert.deepEqual(ids(['--upcoming']), [tonight, tomorrow, nextWeek]);
  assert.deepEqual(ids(['--from', '2026-11-28T00:00:00+01:00', '--to', '+1d']), [overdueToday, tonight, tomorrow]);
  assert.deepEqual(ids(['--status', 'done']), [done]);
  assert.equal(ids(['--status', 'all']).length, 7);
  assert.deepEqual(ids(['--limit', '2']), [overdueYesterday, overdueToday]);
  assert.equal(runCli(['list', '--overdue', '--upcoming'], e).code, 2);
  assert.equal(runCli(['list', '--status', 'bogus'], e).code, 2);
  // due
  assert.deepEqual(runCli(['due', '--json'], e).json.tasks.map((t: any) => t.id), [overdueYesterday, overdueToday]);
  assert.deepEqual(runCli(['due', '--within', '+6h', '--json'], e).json.tasks.map((t: any) => t.id), [overdueYesterday, overdueToday, tonight]);
  assert.deepEqual(runCli(['due', '--within', '+5h', '--json'], e).json.tasks.map((t: any) => t.id), [overdueYesterday, overdueToday, tonight], 'window end is inclusive');
  const json = runCli(['list', '--overdue', '--json'], e).json;
  assert.equal(json.tasks[0].overdue, true);
});

test('exit codes and error JSON shape', () => {
  const { env: e } = env();
  let r = runCli(['add', 'x', '--at', 'tomorrow 3pm', '--json'], e);
  assert.equal(r.code, 2);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error.code, 'invalid_input');
  r = runCli(['show', '42', '--json'], e);
  assert.equal(r.code, 3);
  assert.equal(r.json.error.code, 'not_found');
  const id = runCli(['add', 'x', '--json'], e).json.task.id;
  runCli(['done', String(id)], e);
  r = runCli(['done', String(id), '--json'], e);
  assert.equal(r.code, 4);
  assert.equal(r.json.errors[0].code, 'invalid_state');
  assert.equal(runCli(['frobnicate'], e).code, 2);
  assert.equal(runCli(['add', '--json'], e).code, 2);
  assert.equal(runCli(['add', 'x', '--bogus-flag'], e).code, 2);
  assert.equal(runCli(['add', 'past', '--at', '2026-11-28T10:00:00+01:00'], e).code, 2);
  assert.equal(runCli(['snooze', String(id), '+1h'], e).code, 4, 'cannot snooze a done task');
  // secrets / code blocks rejected
  assert.equal(runCli(['add', 'leak', '--context', 'use ghp_abcdefghijklmnopqrstuvwxyz0123456789'], e).code, 2);
  assert.equal(runCli(['add', 'code', '--context', 'see ```js\nfoo()\n```'], e).code, 2);
});

test('add/snooze/reschedule echo the resolved local time', () => {
  const { env: e } = env();
  const a = runCli(['add', 'Echo', '--at', '+2h'], e);
  assert.match(a.stdout, /Added #1 "Echo" — due today 17:00 \(in 2h\) — 2026-11-28T17:00:00\+01:00/);
  const s = runCli(['snooze', '1', '+30m'], e);
  assert.match(s.stdout, /until today 15:30 .*2026-11-28T15:30:00\+01:00/);
  const r = runCli(['reschedule', '#1', '2026-11-30T09:00:00+01:00'], e);
  assert.match(r.stdout, /due Mon 30 Nov 09:00 .*2026-11-30T09:00:00\+01:00/);
  const j = runCli(['reschedule', '1', 'none', '--json'], e);
  assert.equal(j.json.tasks[0].due_at, null);
  assert.equal(j.json.tasks[0].notify_state, 'none');
});

test('now --json has a stable shape and --local resolves DST', () => {
  const { env: e } = env();
  const n = runCli(['now', '--json'], e).json;
  assert.deepEqual(Object.keys(n).sort(), ['date_local', 'now_local', 'now_utc', 'offset_minutes', 'ok', 'time_local', 'timezone', 'tomorrow_local_date', 'utc_offset', 'weekday'].sort());
  assert.equal(n.now_local, '2026-11-28T15:00:00+01:00');
  assert.equal(n.weekday, 'Saturday');
  assert.equal(n.timezone, 'Europe/Tirane');
  const l = runCli(['now', '--json', '--local', '2027-06-01T09:00'], e).json;
  assert.equal(l.resolved.local_iso, '2027-06-01T09:00:00+02:00');
});

test('concurrent tick processes never double-send (with and without the lease lock)', { skip: NEEDS_BASH }, async () => {
  for (const unsafe of [false, true]) {
    const { dir, env: e } = env();
    const { cmd, log } = fakeNotifyCmd(dir, { sleepMs: 200 });
    const earlier = { ...e, REMIND_FAKE_NOW: '2026-11-28T13:58:00.000Z' };
    for (let i = 0; i < 5; i++) runCli(['add', `task ${i}`, '--at', '+1m', '--no-git'], earlier);
    const tickEnv = { ...e, REMIND_NOTIFY_CMD: cmd, ...(unsafe ? { REMIND_UNSAFE_NO_LOCK: '1' } : {}) };
    const codes = await Promise.all(Array.from({ length: 6 }, () => runCliAsync(['tick', '--quiet'], tickEnv)));
    assert.deepEqual(codes, [0, 0, 0, 0, 0, 0]);
    const calls = readNotifyLog(log);
    const summaries = calls.map((args) => args.at(-2));
    assert.equal(calls.length, 5, `exactly 5 notifications (unsafeNoLock=${unsafe})`);
    assert.equal(new Set(summaries).size, 5);
    const states = runCli(['list', '--status', 'all', '--json'], e).json.tasks.map((t: any) => t.notify_state);
    assert.deepEqual(states, ['sent', 'sent', 'sent', 'sent', 'sent']);
  }
});

test('notify command failure → retry on later ticks → delivered once', { skip: NEEDS_BASH }, () => {
  const { dir, env: e } = env();
  const { cmd, log } = fakeNotifyCmd(dir, { failTimes: 2 });
  runCli(['add', 'retry me', '--at', '+1m', '--no-git'], { ...e, REMIND_FAKE_NOW: '2026-11-28T13:58:00.000Z' });
  const te = { ...e, REMIND_NOTIFY_CMD: cmd };
  runCli(['tick', '--quiet'], te);
  let t = runCli(['show', '1', '--json'], e).json.task;
  assert.equal(t.notify_state, 'failed');
  assert.match(t.last_notify_error, /simulated failure 1/);
  runCli(['tick', '--quiet'], te);
  runCli(['tick', '--quiet'], te);
  t = runCli(['show', '1', '--json'], e).json.task;
  assert.equal(t.notify_state, 'sent');
  assert.equal(t.notify_attempts, 2);
  runCli(['tick', '--quiet'], te);
  assert.equal(readNotifyLog(log).length, 1);
  const args = readNotifyLog(log)[0]!;
  assert.deepEqual(args.slice(0, 5), ['-a', 'remind', '-u', 'normal', '-p']);
  assert.equal(args.at(-2), 'retry me');
});

test('notify-send body escapes markup', { skip: NEEDS_BASH }, () => {
  const { dir, env: e } = env();
  const { cmd, log } = fakeNotifyCmd(dir);
  runCli(['add', 'Fix <Foo> & bar', '--at', '+1m', '--no-git'], { ...e, REMIND_FAKE_NOW: '2026-11-28T13:58:00.000Z' });
  runCli(['tick', '--quiet'], { ...e, REMIND_NOTIFY_CMD: cmd });
  assert.equal(readNotifyLog(log)[0]!.at(-2), 'Fix &lt;Foo&gt; &amp; bar');
});

test('add shows a notification preview by default; show --preview reproduces it', () => {
  const { env: e } = env({ REMIND_PLATFORM: 'linux' }); // Linux shows buttons
  const a = runCli(['add', 'Fix login redirect', '--at', '+2h', '--context', 'Users land on /home after login.', '--no-git', '--json'], e).json;
  assert.equal(a.preview.will_notify, true);
  assert.deepEqual(a.preview.buttons, ['Done', 'Snooze 1h', 'Tomorrow 9:00']);
  assert.match(a.preview.text, /│ Fix login redirect +│/);
  assert.match(a.preview.text, /│ Due today 17:00 +│/);
  assert.match(a.preview.text, /\[ Done \] \[ Snooze 1h \] \[ Tomorrow 9:00 \]/);
  assert.match(runCli(['add', 'Fix login redirect', '--at', '+2h', '--no-git'], e).stdout, /┌─+┐/);
  assert.equal(runCli(['show', String(a.task.id), '--preview'], e).stdout.trim(), a.preview.text);
  const u = runCli(['add', 'Undated', '--no-git', '--json'], e).json;
  assert.equal(u.preview.will_notify, false);
  assert.match(u.preview.text, /no notification will be sent/);
});

test('config snooze: custom presets change buttons, validate, and reset', () => {
  const { env: e } = env({ REMIND_PLATFORM: 'linux' }); // Linux shows buttons
  assert.deepEqual(runCli(['config', '--json'], e).json.snooze, ['1h', 'tomorrow']);
  const c = runCli(['config', 'snooze', '10m,+3h', '2d', '--json'], e).json;
  assert.deepEqual(c.snooze, ['10m', '3h', '2d']);
  assert.deepEqual(c.buttons, ['Snooze 10m', 'Snooze 3h', 'Snooze 2d']);
  const a = runCli(['add', 'x', '--at', '+1h', '--no-git', '--json'], e).json;
  assert.deepEqual(a.preview.buttons, ['Done', 'Snooze 10m', 'Snooze 3h', 'Snooze 2d']);
  for (const bad of ['5x', '0m', 'later', '1m,2m,3m,4m,5m']) {
    assert.equal(runCli(['config', 'snooze', bad], e).code, 2, bad);
  }
  assert.equal(runCli(['config', 'colour', 'red'], e).code, 2);
  assert.deepEqual(runCli(['config', 'snooze', 'default', '--json'], e).json.snooze, ['1h', 'tomorrow']);
});

test('snooze --preset resolves intervals and "tomorrow" (09:00 local)', () => {
  const { env: e } = env();
  runCli(['add', 'a', '--at', '+1h', '--no-git'], e);
  runCli(['add', 'b', '--at', '+1h', '--no-git'], e);
  let r = runCli(['snooze', '1', '2', '--preset', 'tomorrow', '--json'], e).json;
  assert.deepEqual(r.tasks.map((t: any) => t.snoozed_until_local), ['2026-11-29T09:00:00+01:00', '2026-11-29T09:00:00+01:00']);
  r = runCli(['snooze', '1', '--preset', '15m', '--json'], e).json;
  assert.equal(r.tasks[0].snoozed_until_local, '2026-11-28T15:15:00+01:00');
  assert.equal(runCli(['snooze', '1', '--preset', 'soon'], e).code, 2);
});

test('notification button waiter: preset click snoozes; garbage is ignored', { skip: NEEDS_BASH }, () => {
  const { dir, env: e } = env();
  runCli(['add', 'Fix <login> & redirect', '--at', '+1h', '--no-git'], e);
  // Fake notify-send: logs the last two args (summary, body) of each call, prints an id,
  // then the clicked action (like notify-send -A does).
  const fake = path.join(dir, 'fake-click');
  const log = path.join(dir, 'popups.log');
  fs.writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s | %s\\n' "\${@: -2:1}" "\${@: -1}" >> "${log}"\necho 42\necho "\$FAKE_CLICK"\n`, { mode: 0o755 });
  const waiter = path.resolve(CLI, '../../../../libexec/remind-notify-waiter.sh');
  const run = (click: string) => spawnSync('bash', [waiter, path.join(dir, 'out'), '1', process.execPath, CLI, '--', fake, 'x', 'y'],
    { env: { ...e, FAKE_CLICK: click }, encoding: 'utf8' });
  run('snooze:$(touch pwned)');
  assert.equal(fs.existsSync(path.join(dir, 'pwned')), false);
  assert.equal(runCli(['show', '1', '--json'], e).json.task.snoozed_until, null);
  run('snooze:3h');
  assert.equal(runCli(['show', '1', '--json'], e).json.task.snoozed_until_local, '2026-11-28T18:00:00+01:00');
  run('done');
  assert.equal(runCli(['show', '1', '--json'], e).json.task.status, 'done');
  // Confirmation pop-ups name the task (markup-escaped), not just its id.
  const popups = fs.readFileSync(log, 'utf8');
  assert.match(popups, /^Snoozed until today 18:00 \| Fix &lt;login&gt; &amp; redirect$/m);
  assert.match(popups, /^Marked done \| Fix &lt;login&gt; &amp; redirect$/m);
  assert.doesNotMatch(popups, /\| #1$/m);
});

test('tasks can be addressed by title words instead of ids', () => {
  const { env: e } = env();
  const add = (t: string) => runCli(['add', t, '--at', '+1h', '--no-git', '--json'], e).json.task.id;
  const login = add('Fix login redirect bug');
  const page = add('Update login page copy');
  const footer = add('Check invoice PDF footer');

  // unique match, case-insensitive, words in any order, quoted or not
  assert.equal(runCli(['show', 'FOOTER', '--json'], e).json.task.id, footer);
  assert.equal(runCli(['show', 'redirect', 'login', '--json'], e).json.task.id, login);
  let r = runCli(['snooze', 'login redirect', '+2h', '--json'], e);
  assert.equal(r.code, 0);
  assert.equal(r.json.tasks[0].id, login);
  r = runCli(['reschedule', 'pdf', 'footer', '+1d', '--json'], e);
  assert.equal(r.json.tasks[0].id, footer);

  // ambiguous: exit 6, nothing changed, candidates listed
  r = runCli(['done', 'login', '--json'], e);
  assert.equal(r.code, 6);
  assert.equal(r.json.error.code, 'ambiguous');
  assert.deepEqual(r.json.error.matches.map((m: any) => m.id).sort(), [login, page].sort());
  assert.equal(runCli(['list', '--status', 'done', '--json'], e).json.count, 0);
  const msg = runCli(["done", "login"], e).stderr;
  assert.match(msg, /"login" matches 2 tasks: .*use the id or more words/);
  assert.match(msg, /#\d+ Fix login redirect bug/);
  assert.match(msg, /#\d+ Update login page copy/);

  // no match: exit 3
  assert.equal(runCli(['done', 'nonexistent', 'words'], e).code, 3);

  // scopes: done only sees open tasks; reopen only sees closed ones
  assert.equal(runCli(['done', 'login page', '--json'], e).json.tasks[0].id, page);
  assert.equal(runCli(['done', 'login', '--json'], e).json.tasks[0].id, login, 'only one open "login" task left');
  assert.equal(runCli(['reopen', 'login page', '--json'], e).json.tasks[0].id, page);

  // exact title wins over partial matches
  add('Deploy');
  add('Deploy staging');
  assert.equal(runCli(['show', 'deploy', '--json'], e).json.task.title, 'Deploy');

  // numbers still mean ids
  assert.equal(runCli(['show', `#${footer}`, '--json'], e).json.task.id, footer);
});

test('preview of a closed task says it will not notify', () => {
  const { env: e } = env();
  const id = runCli(['add', 'closing', '--at', '+1h', '--no-git', '--json'], e).json.task.id;
  runCli(['done', String(id)], e);
  assert.equal(runCli(['show', String(id), '--preview'], e).stdout.trim(), '(this task is done — no notification will be sent)');
});

test('display setting: notify-send gets -t in ms; validated; resettable', { skip: NEEDS_BASH }, () => {
  const { dir, env: e } = env();
  const { cmd, log } = fakeNotifyCmd(dir);
  assert.equal(runCli(['config', '--json'], e).json.display_seconds, 20);
  assert.equal(runCli(['config', 'display', '15s', '--json'], e).json.display_seconds, 15);
  for (const bad of ['2', '500s', 'long', '-5']) assert.equal(runCli(['config', 'display', bad], e).code, 2, bad);
  runCli(['add', 'shown longer', '--at', '+1m', '--no-git'], { ...e, REMIND_FAKE_NOW: '2026-11-28T13:58:00.000Z' });
  runCli(['tick', '--quiet'], { ...e, REMIND_NOTIFY_CMD: cmd });
  const args = readNotifyLog(log)[0]!;
  assert.equal(args[args.indexOf('-t') + 1], '15000');
  assert.equal(runCli(['config', 'display', 'default', '--json'], e).json.display_seconds, 20);
});
