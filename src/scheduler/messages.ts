import type { TaskRow } from '../storage/repo.js';
import type { Notification } from '../notifier/types.js';
import { effectiveAt } from '../core/tasks.js';
import { formatHuman, hhmm, localDayBounds } from '../core/time.js';

const CONTEXT_PREVIEW = 140;
const GROUP_LINES = 6;

function truncate(s: string, n: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= n ? flat : flat.slice(0, n - 1).trimEnd() + '…';
}

function whenLabel(at: Date, now: Date, tz: string): string {
  const { start } = localDayBounds(now, tz);
  return at >= start ? hhmm(at, tz) : formatHuman(at, now, tz);
}

export function singleNotification(t: TaskRow, now: Date, tz: string, missed: boolean): Notification {
  const at = new Date(effectiveAt(t)!);
  const lines: string[] = [];
  lines.push(missed ? `Missed – was due ${whenLabel(at, now, tz)}` : `Due ${formatHuman(at, now, tz)}`);
  const where = [t.project_name, t.git_branch].filter(Boolean).join(' · ');
  if (where) lines.push(where);
  if (t.context_summary) lines.push(truncate(t.context_summary, CONTEXT_PREVIEW));
  lines.push(`#${t.id}`);
  return {
    kind: 'single',
    taskIds: [t.id],
    summary: t.title,
    body: lines.join('\n'),
    urgency: missed ? 'critical' : 'normal',
    actions: [
      { id: 'done', label: 'Done' },
      { id: 'snooze', label: 'Snooze 1h' },
    ],
  };
}

export function groupNotification(tasks: TaskRow[], now: Date, tz: string): Notification {
  const lines = tasks.slice(0, GROUP_LINES).map((t) => {
    const at = new Date(effectiveAt(t)!);
    return `• ${truncate(t.title, 60)} (was due ${whenLabel(at, now, tz)}) #${t.id}`;
  });
  if (tasks.length > GROUP_LINES) lines.push(`+${tasks.length - GROUP_LINES} more — remind list --overdue`);
  return {
    kind: 'group',
    taskIds: tasks.map((t) => t.id),
    summary: `${tasks.length} missed reminders`,
    body: lines.join('\n'),
    urgency: 'critical',
    actions: [{ id: 'snooze', label: 'Snooze all 1h' }],
  };
}
