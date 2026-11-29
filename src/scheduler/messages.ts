import type { TaskRow } from '../storage/repo.js';
import type { Notification } from '../notifier/types.js';
import { effectiveAt } from '../core/tasks.js';
import { formatHuman, hhmm, localDayBounds } from '../core/time.js';
import { DEFAULT_SNOOZE_PRESETS, presetLabel } from '../core/config.js';

const CONTEXT_PREVIEW = 250;
const GROUP_LINES = 6;

/**
 * Shorten to at most n characters without cutting a word: prefer ending at a sentence
 * boundary, otherwise at a word boundary, and mark the cut with "…".
 */
export function truncate(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  if (flat.length <= n) return flat;
  const room = flat.slice(0, n - 1);
  const sentenceEnd = Math.max(room.lastIndexOf(". "), room.lastIndexOf("! "), room.lastIndexOf("? "));
  if (sentenceEnd >= n * 0.5) return flat.slice(0, sentenceEnd + 1) + " …";
  const space = room.lastIndexOf(" ");
  return (space > 0 ? room.slice(0, space) : room).replace(/[,;:\s]+$/, "") + "…";
}

function whenLabel(at: Date, now: Date, tz: string): string {
  const { start } = localDayBounds(now, tz);
  return at >= start ? hhmm(at, tz) : formatHuman(at, now, tz);
}

export function singleNotification(
  t: TaskRow, now: Date, tz: string, missed: boolean, presets: string[] = DEFAULT_SNOOZE_PRESETS,
): Notification {
  const at = new Date(effectiveAt(t)!);
  const lines: string[] = [];
  lines.push(missed ? `Missed – was due ${whenLabel(at, now, tz)}` : `Due ${formatHuman(at, now, tz)}`);
  const where = [t.project_name, t.git_branch].filter(Boolean).join(' · ');
  if (where) lines.push(where);
  if (t.context_summary) lines.push(truncate(t.context_summary, CONTEXT_PREVIEW));
  return {
    kind: 'single',
    taskIds: [t.id],
    summary: t.title,
    body: lines.join('\n'),
    urgency: missed ? 'critical' : 'normal',
    actions: [
      // Resume reopens the conversation (or repo) the reminder came from; useless without either.
      ...(t.session_id || t.repo_path ? [{ id: 'resume', label: 'Resume' }] : []),
      { id: 'done', label: 'Done' },
      ...presets.map((p) => ({ id: `snooze:${p}`, label: presetLabel(p) })),
    ],
  };
}

/**
 * What the notification for this task will look like when it fires on time.
 * Built by the same code the tick uses, so the preview cannot drift from reality.
 * Returns null for tasks that will not notify (no due time, or not open).
 */
export function previewNotification(
  t: TaskRow, tz: string, presets: string[] = DEFAULT_SNOOZE_PRESETS,
): Notification | null {
  const eff = effectiveAt(t);
  if (!eff || t.status !== 'open') return null;
  return singleNotification(t, new Date(eff), tz, false, presets);
}

export function groupNotification(
  tasks: TaskRow[], now: Date, tz: string, presets: string[] = DEFAULT_SNOOZE_PRESETS,
): Notification {
  const lines = tasks.slice(0, GROUP_LINES).map((t) => {
    const at = new Date(effectiveAt(t)!);
    return `• ${truncate(t.title, 60)} (was due ${whenLabel(at, now, tz)})`;
  });
  if (tasks.length > GROUP_LINES) lines.push(`+${tasks.length - GROUP_LINES} more — remind list --overdue`);
  return {
    kind: 'group',
    taskIds: tasks.map((t) => t.id),
    summary: `${tasks.length} missed reminders`,
    body: lines.join('\n'),
    urgency: 'critical',
    actions: presets.map((p) => ({ id: `snooze:${p}`, label: `${presetLabel(p)} (all)` })),
  };
}
