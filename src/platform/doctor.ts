import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DB } from '../storage/db.js';
import { getMeta, schemaVersion } from '../storage/db.js';
import { countWhere, EFFECTIVE } from '../storage/repo.js';
import { MAX_NOTIFY_ATTEMPTS } from '../core/tasks.js';
import { formatRelative, toLocalIso } from '../core/time.js';
import { createNotifier } from '../notifier/index.js';
import { whichCommand } from './exec.js';
import { binDir, binPath, currentOS, dataDir, dbPath, libDir } from './paths.js';
import { schedulerForOS } from './scheduler.js';
import { ampInstalled, ampSkillDir, ampSkillFromClaude, claudePluginInstalled, codexPluginInstalled } from './setup.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export async function runDoctor(db: DB, now: Date, opts: { notify: boolean }): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, status: CheckStatus, detail: string) => checks.push({ name, status, detail });

  add('system', 'ok', `${currentOS()} · node ${process.version} (node:sqlite ok)`);

  // Database
  try {
    const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
    const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    add('database', integrity === 'ok' ? 'ok' : 'fail', `${dbPath()} (schema v${schemaVersion(db)}, ${mode}, integrity ${integrity})`);
    const nowIso = now.toISOString();
    const open = countWhere(db, "status = 'open'");
    const overdue = countWhere(db, `status = 'open' AND ${EFFECTIVE} < ?`, nowIso);
    add('tasks', 'ok', `${open} open, ${overdue} overdue`);
    const gaveUp = countWhere(db, "status = 'open' AND notify_state = 'failed' AND notify_attempts >= ?", MAX_NOTIFY_ATTEMPTS);
    const retrying = countWhere(db, "status = 'open' AND notify_state = 'failed' AND notify_attempts < ?", MAX_NOTIFY_ATTEMPTS);
    const sending = countWhere(db, "notify_state = 'sending'");
    if (gaveUp) add('delivery', 'warn', `${gaveUp} reminder(s) gave up after ${MAX_NOTIFY_ATTEMPTS} failed attempts — snooze or reschedule them to retry`);
    else if (retrying || sending) add('delivery', 'warn', `${retrying} retrying, ${sending} in flight`);
    else add('delivery', 'ok', 'no failed or stuck notifications');
  } catch (e) {
    add('database', 'fail', `${dbPath()}: ${(e as Error).message}`);
  }

  // Timer
  const sched = schedulerForOS();
  const st = sched.status();
  add('timer', st.active ? 'ok' : 'fail', st.active ? `${sched.name}: ${st.detail}` : `${sched.name}: ${st.detail} — run: remind setup`);

  const last = getMeta(db, 'last_tick_at');
  if (!last) add('last tick', 'warn', 'never (the timer has not run yet)');
  else {
    const age = now.getTime() - new Date(last).getTime();
    add('last tick', age < 3 * 60_000 ? 'ok' : 'warn', `${toLocalIso(new Date(last))} (${formatRelative(new Date(last), now)})`);
  }

  // Notifier
  const notifier = createNotifier(process.env, { actions: false });
  const avail = await notifier.available();
  add('notifier', avail.ok ? 'ok' : 'fail', avail.detail);
  if (avail.ok && opts.notify) {
    const r = await notifier.send({
      kind: 'single', taskIds: [0], summary: 'remind doctor', body: 'Test notification\nNotifications work.',
      urgency: 'low', actions: [], transient: true,
    });
    add('notify test', r.ok ? 'ok' : 'fail', r.ok ? 'sent — you should see "remind doctor" now' : r.error);
  }

  // Command on PATH
  const resolved = whichCommand(currentOS() === 'win32' ? 'remind.cmd' : 'remind');
  if (!resolved) add('PATH', 'warn', `"remind" is not on PATH; add ${binDir()} (a new terminal may be needed after setup)`);
  else if (path.resolve(resolved).toLowerCase() !== path.resolve(binPath()).toLowerCase()) add('PATH', 'warn', `remind resolves to ${resolved}, expected ${binPath()}`);
  else add('PATH', 'ok', resolved);

  if (fs.existsSync(binPath())) {
    const m = /["']([^"']+node(?:\.exe)?)["']/i.exec(fs.readFileSync(binPath(), 'utf8'));
    if (m && !fs.existsSync(m[1]!)) add('node path', 'fail', `the remind command points at a missing node (${m[1]}) — run: remind setup`);
  }
  if (!fs.existsSync(path.join(libDir(), 'dist', 'src', 'cli', 'main.js'))) {
    add('program', 'fail', `${libDir()} is missing — run: remind setup`);
  }

  // Assistant skills
  const home = os.homedir();
  const claudeSkill = path.join(home, '.claude', 'skills', 'remind', 'SKILL.md');
  if (claudePluginInstalled()) add('claude', 'ok', 'skill provided by the remind plugin');
  else if (fs.existsSync(claudeSkill)) add('claude', 'ok', `skill ${claudeSkill}`);
  else if (fs.existsSync(path.join(home, '.claude'))) add('claude', 'warn', 'no remind skill for Claude Code — run: remind setup');
  if (codexPluginInstalled()) add('codex', 'ok', 'skill provided by the remind plugin');
  else if (fs.existsSync(path.join(home, '.codex'))) {
    const codexSkill = path.join(home, '.codex', 'skills', 'remind', 'SKILL.md');
    add('codex', fs.existsSync(codexSkill) ? 'ok' : 'warn', fs.existsSync(codexSkill) ? `skill ${codexSkill}` : `missing ${codexSkill} — run: remind setup`);
  }
  if (ampInstalled()) {
    const shared = ampSkillFromClaude();
    const ampSkill = path.join(ampSkillDir(), 'SKILL.md');
    if (shared) add('amp', 'ok', `skill from ${shared} (Amp loads Claude Code skills)`);
    else add('amp', fs.existsSync(ampSkill) ? 'ok' : 'warn', fs.existsSync(ampSkill) ? `skill ${ampSkill}` : `missing ${ampSkill} — run: remind setup`);
  }
  return checks;
}
