import type { TaskView } from '../core/tasks.js';
import { formatHuman, formatRelative } from '../core/time.js';
import type { Check } from '../platform/doctor.js';
import type { Notification } from '../notifier/types.js';

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string, s: string) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = (s: string) => c('2', s);
export const red = (s: string) => c('31', s);
export const yellow = (s: string) => c('33', s);
export const green = (s: string) => c('32', s);
export const bold = (s: string) => c('1', s);

export function where(t: Pick<TaskView, 'project_name' | 'git_branch'>): string {
  if (!t.project_name && !t.git_branch) return '';
  return [t.project_name, t.git_branch].filter(Boolean).join('@');
}

export function whenText(t: TaskView, now: Date, tz: string): string {
  if (!t.effective_at) return 'no due date';
  const d = new Date(t.effective_at);
  return `${formatHuman(d, now, tz)} (${formatRelative(d, now)})`;
}

function marker(t: TaskView): string {
  if (t.status === 'done') return green('✓');
  if (t.status === 'cancelled') return dim('×');
  if (t.notify_gave_up) return red('⚠');
  if (t.overdue) return red('!');
  if (t.snoozed_until) return yellow('z');
  return ' ';
}

export function taskLine(t: TaskView, now: Date, tz: string): string {
  const id = `#${t.id}`.padStart(5);
  const when = (t.effective_at ? formatHuman(new Date(t.effective_at), now, tz) : '—').padEnd(22);
  const w = where(t);
  return `${marker(t)} ${dim(id)}  ${t.overdue ? red(when) : when}${t.title}${w ? dim(`  [${w}]`) : ''}`;
}

export function taskDetail(t: TaskView, now: Date, tz: string): string {
  const lines: string[] = [];
  lines.push(`${bold(`#${t.id} ${t.title}`)}  [${t.status}${t.overdue ? ', overdue' : ''}]`);
  const row = (k: string, v: string | null | undefined) => { if (v) lines.push(`${(k + ':').padEnd(10)}${v}`); };
  row('Due', t.due_at ? `${formatHuman(new Date(t.due_at), now, tz)} (${formatRelative(new Date(t.due_at), now)}) — ${t.due_local}` : 'none');
  row('Snoozed', t.snoozed_until ? `until ${formatHuman(new Date(t.snoozed_until), now, tz)} — ${t.snoozed_until_local}` : null);
  const proj = [t.project_name, t.git_branch && `branch ${t.git_branch}`, t.git_commit && `@ ${t.git_commit}`].filter(Boolean).join(' · ');
  row('Project', proj || null);
  row('Repo', t.repo_path);
  row('Files', t.file_refs.length ? t.file_refs.join(', ') : null);
  row('Notify', `${t.notify_state}${t.notify_attempts ? ` (attempts ${t.notify_attempts})` : ''}${t.notify_gave_up ? ' — gave up' : ''}`);
  row('Error', t.last_notify_error);
  row('Created', t.created_at);
  row('Completed', t.completed_at);
  if (t.context_summary) lines.push('', t.context_summary);
  return lines.join('\n');
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > width) { out.push(line); line = ''; }
      line = line ? `${line} ${word}` : word.length > width ? word.slice(0, width - 1) + '…' : word;
    }
    out.push(line);
  }
  return out;
}

/** Plain-text drawing of a notification card (no colors, safe to paste in chat). */
export function renderPreview(n: Notification | null, width = 52): string {
  if (!n) return '(saved without a time — no notification will be sent)';
  const lines = [...wrap(n.summary, width), ...wrap(n.body, width)];
  const buttons = n.actions.map((a) => `[ ${a.label} ]`).join(' ');
  const inner = Math.max(width, ...lines.map((l) => l.length), buttons.length);
  const row = (s: string) => `│ ${s.padEnd(inner)} │`;
  return [
    `┌${'─'.repeat(inner + 2)}┐`,
    ...lines.map(row),
    ...(buttons ? [row(buttons.padStart(inner))] : []),
    `└${'─'.repeat(inner + 2)}┘`,
  ].join('\n');
}

export function checkLine(ch: Check): string {
  const icon = ch.status === 'ok' ? green('✓') : ch.status === 'warn' ? yellow('!') : red('✗');
  return `${icon} ${ch.name.padEnd(13)}${ch.detail}`;
}
