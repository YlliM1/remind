import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DB } from '../storage/db.js';
import { getMeta, schemaVersion } from '../storage/db.js';
import { countWhere, EFFECTIVE } from '../storage/repo.js';
import { MAX_NOTIFY_ATTEMPTS } from '../core/tasks.js';
import { formatRelative, toLocalIso } from '../core/time.js';
import { NotifySendNotifier, optionsFromEnv } from '../notifier/notify-send.js';
import { binPath, dbPath, SERVICE_UNIT, TIMER_UNIT } from './paths.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

function systemctl(...args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 5000 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() || (r.stderr ?? '').trim() };
}

function showProps(unit: string, props: string[]): Record<string, string> {
  const r = systemctl('show', unit, ...props.map((p) => `-p${p}`));
  const out: Record<string, string> = {};
  for (const line of r.out.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

export async function runDoctor(db: DB, now: Date, opts: { notify: boolean }): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, status: CheckStatus, detail: string) => checks.push({ name, status, detail });

  // Node / sqlite
  add('node', 'ok', `${process.version} at ${process.execPath} (node:sqlite ok)`);

  // Database
  try {
    const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
    const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    const v = schemaVersion(db);
    add('database', integrity === 'ok' ? 'ok' : 'fail', `${dbPath()} (schema v${v}, ${mode}, integrity ${integrity})`);
    const nowIso = now.toISOString();
    const open = countWhere(db, "status = 'open'");
    const overdue = countWhere(db, `status = 'open' AND ${EFFECTIVE} < ?`, nowIso);
    add('tasks', 'ok', `${open} open, ${overdue} overdue`);
    const gaveUp = countWhere(db, "status = 'open' AND notify_state = 'failed' AND notify_attempts >= ?", MAX_NOTIFY_ATTEMPTS);
    const retrying = countWhere(db, "status = 'open' AND notify_state = 'failed' AND notify_attempts < ?", MAX_NOTIFY_ATTEMPTS);
    const sending = countWhere(db, "notify_state = 'sending'");
    if (gaveUp) add('delivery', 'warn', `${gaveUp} reminder(s) gave up after ${MAX_NOTIFY_ATTEMPTS} failed attempts — see: remind list --status all --json (last_notify_error); reschedule or snooze to re-arm`);
    else if (retrying || sending) add('delivery', 'warn', `${retrying} retrying, ${sending} in flight`);
    else add('delivery', 'ok', 'no failed or stuck notifications');
  } catch (e) {
    add('database', 'fail', `${dbPath()}: ${(e as Error).message}`);
  }

  // systemd timer
  const enabled = systemctl('is-enabled', TIMER_UNIT);
  const active = systemctl('is-active', TIMER_UNIT);
  if (enabled.out === 'enabled' && active.out === 'active') {
    const p = showProps(TIMER_UNIT, ['NextElapseUSecRealtime', 'LastTriggerUSec']);
    add('timer', 'ok', `${TIMER_UNIT} enabled and active; next ${p.NextElapseUSecRealtime || '?'}`);
  } else {
    add('timer', 'fail', `${TIMER_UNIT}: is-enabled=${enabled.out || '?'}, is-active=${active.out || '?'} — run install.sh or: systemctl --user enable --now ${TIMER_UNIT}`);
  }
  const svc = showProps(SERVICE_UNIT, ['Result', 'ExecMainStatus']);
  if (svc.Result && svc.Result !== 'success') {
    add('last run', 'fail', `${SERVICE_UNIT} Result=${svc.Result} ExecMainStatus=${svc.ExecMainStatus} — journalctl --user -u ${SERVICE_UNIT}`);
  }

  // Last tick
  const last = getMeta(db, 'last_tick_at');
  if (!last) add('last tick', 'warn', 'never (the timer has not run a tick yet)');
  else {
    const age = now.getTime() - new Date(last).getTime();
    add('last tick', age < 3 * 60_000 ? 'ok' : 'warn', `${toLocalIso(new Date(last))} (${formatRelative(new Date(last), now)})`);
  }

  // Notifier
  const notifier = new NotifySendNotifier({ ...optionsFromEnv(), actions: false });
  const avail = await notifier.available();
  add('notifier', avail.ok ? 'ok' : 'fail', avail.detail);
  if (avail.ok && opts.notify) {
    const r = await notifier.send({
      kind: 'single', taskIds: [0], summary: 'remind doctor', body: 'Test notification — notifications work.',
      urgency: 'low', actions: [], transient: true,
    });
    add('notify test', r.ok ? 'ok' : 'fail', r.ok ? `delivered (id ${r.id})` : r.error);
  }

  // PATH / binary
  const which = spawnSync('sh', ['-c', 'command -v remind'], { encoding: 'utf8' });
  const resolved = (which.stdout ?? '').trim();
  if (!resolved) add('PATH', 'fail', `remind not on PATH; add ${path.dirname(binPath())} to PATH`);
  else if (resolved !== binPath()) add('PATH', 'warn', `remind resolves to ${resolved}, expected ${binPath()}`);
  else add('PATH', 'ok', resolved);

  if (fs.existsSync(binPath())) {
    const m = /exec "([^"]+)"/.exec(fs.readFileSync(binPath(), 'utf8'));
    if (m && !fs.existsSync(m[1]!)) add('node path', 'fail', `wrapper points at missing node ${m[1]} — re-run install.sh`);
  }

  // Skills
  const home = os.homedir();
  const claudeSkill = path.join(home, '.claude', 'skills', 'remind', 'SKILL.md');
  add('claude skill', fs.existsSync(claudeSkill) ? 'ok' : 'warn', fs.existsSync(claudeSkill) ? claudeSkill : `missing ${claudeSkill}`);
  if (fs.existsSync(path.join(home, '.codex'))) {
    const codexSkill = path.join(home, '.codex', 'skills', 'remind', 'SKILL.md');
    add('codex skill', fs.existsSync(codexSkill) ? 'ok' : 'warn', fs.existsSync(codexSkill) ? codexSkill : `missing ${codexSkill}`);
  }
  return checks;
}
