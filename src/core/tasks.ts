import type { DB } from '../storage/db.js';
import { tx } from '../storage/db.js';
import {
  deleteTask, getTask, insertTask, listTasks, updateTask,
  type ListQuery, type Status, type TaskRow,
} from '../storage/repo.js';
import { invalidState, notFound, usage } from './errors.js';
import { cleanContext, cleanFileRefs, cleanName, cleanTitle } from './sanitize.js';
import { localDayBounds, localTimeZone, toLocalIso } from './time.js';

export const MAX_NOTIFY_ATTEMPTS = 5;

/** Stable JSON shape for a task. Adding fields is fine; renaming/removing is a breaking change. */
export interface TaskView {
  id: number;
  title: string;
  context_summary: string | null;
  project_name: string | null;
  repo_path: string | null;
  git_branch: string | null;
  git_commit: string | null;
  file_refs: string[];
  status: Status;
  due_at: string | null;
  due_local: string | null;
  snoozed_until: string | null;
  snoozed_until_local: string | null;
  effective_at: string | null;
  effective_local: string | null;
  overdue: boolean;
  notify_state: TaskRow['notify_state'];
  notify_attempts: number;
  last_notify_error: string | null;
  notify_gave_up: boolean;
  last_notified_at: string | null;
  assistant: "claude" | "codex" | "amp" | null;
  session_id: string | null;
  multiplexer: string | null;
  multiplexer_ref: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export function effectiveAt(t: Pick<TaskRow, 'due_at' | 'snoozed_until'>): string | null {
  return t.snoozed_until ?? t.due_at;
}

export function toView(t: TaskRow, now: Date, tz: string = localTimeZone()): TaskView {
  const eff = effectiveAt(t);
  const loc = (s: string | null) => (s ? toLocalIso(new Date(s), tz) : null);
  let refs: string[] = [];
  try { refs = JSON.parse(t.file_refs) as string[]; } catch { refs = []; }
  return {
    id: t.id,
    title: t.title,
    context_summary: t.context_summary,
    project_name: t.project_name,
    repo_path: t.repo_path,
    git_branch: t.git_branch,
    git_commit: t.git_commit,
    file_refs: refs,
    status: t.status,
    due_at: t.due_at,
    due_local: loc(t.due_at),
    snoozed_until: t.snoozed_until,
    snoozed_until_local: loc(t.snoozed_until),
    effective_at: eff,
    effective_local: loc(eff),
    overdue: t.status === 'open' && eff !== null && eff < now.toISOString(),
    notify_state: t.notify_state,
    notify_attempts: t.notify_attempts,
    last_notify_error: t.last_notify_error,
    notify_gave_up: t.notify_state === 'failed' && t.notify_attempts >= MAX_NOTIFY_ATTEMPTS,
    last_notified_at: t.last_notified_at,
    assistant: t.assistant ?? null,
    session_id: t.session_id ?? null,
    multiplexer: t.multiplexer ?? null,
    multiplexer_ref: t.multiplexer_ref ?? null,
    created_at: t.created_at,
    updated_at: t.updated_at,
    completed_at: t.completed_at,
  };
}

export interface AddInput {
  title: string;
  context?: string | null;
  fileRefs?: string[];
  due?: Date | null;
  project?: string | null;
  repoPath?: string | null;
  branch?: string | null;
  commit?: string | null;
  assistant?: "claude" | "codex" | "amp" | null;
  sessionId?: string | null;
  multiplexer?: string | null;
  multiplexerRef?: string | null;
}

export function addTask(db: DB, input: AddInput, now: Date): TaskRow {
  return insertTask(
    db,
    {
      title: cleanTitle(input.title),
      context_summary: cleanContext(input.context),
      project_name: cleanName('project', input.project ?? undefined),
      repo_path: input.repoPath ?? null,
      git_branch: cleanName('branch', input.branch ?? undefined),
      git_commit: cleanName('commit', input.commit ?? undefined),
      file_refs: cleanFileRefs(input.fileRefs ?? []),
      due_at: input.due ? input.due.toISOString() : null,
      assistant: input.sessionId ? (input.assistant ?? null) : null,
      session_id: input.assistant ? (input.sessionId ?? null) : null,
      multiplexer: input.multiplexer ?? null,
      multiplexer_ref: input.multiplexer ? (input.multiplexerRef ?? null) : null,
    },
    now.toISOString(),
  );
}

export function requireTask(db: DB, id: number): TaskRow {
  const t = getTask(db, id);
  if (!t) throw notFound(`task #${id} not found`);
  return t;
}

/** Fresh notification cycle: used by snooze, reschedule, reopen. */
const RESET_NOTIFY = {
  notify_state: 'pending' as const,
  notify_attempts: 0,
  last_notify_error: null,
  notify_claim_token: null,
  notify_claimed_at: null,
};

export function completeTask(db: DB, id: number, now: Date): TaskRow {
  return tx(db, () => {
    const t = requireTask(db, id);
    if (t.status === 'done') throw invalidState(`task #${id} is already done`);
    return updateTask(db, id, { status: 'done', completed_at: now.toISOString() }, now.toISOString());
  });
}

export function cancelTask(db: DB, id: number, now: Date): TaskRow {
  return tx(db, () => {
    const t = requireTask(db, id);
    if (t.status === 'cancelled') throw invalidState(`task #${id} is already cancelled`);
    return updateTask(db, id, { status: 'cancelled', completed_at: now.toISOString() }, now.toISOString());
  });
}

export function reopenTask(db: DB, id: number, now: Date): TaskRow {
  return tx(db, () => {
    const t = requireTask(db, id);
    if (t.status === 'open') throw invalidState(`task #${id} is already open`);
    const eff = effectiveAt(t);
    // Re-arm only if the reminder is still in the future; otherwise don't fire a stale alert.
    const rearm = eff !== null && eff > now.toISOString() ? RESET_NOTIFY : {};
    return updateTask(db, id, { status: 'open', completed_at: null, ...rearm }, now.toISOString());
  });
}

export function rescheduleTask(db: DB, id: number, when: Date | null, now: Date): TaskRow {
  return tx(db, () => {
    const t = requireTask(db, id);
    if (t.status !== 'open') throw invalidState(`task #${id} is ${t.status}; reopen it first`);
    if (when === null) {
      return updateTask(db, id, { due_at: null, snoozed_until: null, ...RESET_NOTIFY, notify_state: 'none' }, now.toISOString());
    }
    return updateTask(db, id, { due_at: when.toISOString(), snoozed_until: null, ...RESET_NOTIFY }, now.toISOString());
  });
}

export function snoozeTask(db: DB, id: number, until: Date, now: Date): TaskRow {
  if (until.getTime() <= now.getTime()) throw usage('snooze time must be in the future');
  return tx(db, () => {
    const t = requireTask(db, id);
    if (t.status !== 'open') throw invalidState(`task #${id} is ${t.status}; only open tasks can be snoozed`);
    return updateTask(db, id, { snoozed_until: until.toISOString(), ...RESET_NOTIFY }, now.toISOString());
  });
}

export function removeTask(db: DB, id: number): TaskRow {
  return tx(db, () => {
    const t = requireTask(db, id);
    deleteTask(db, id);
    return t;
  });
}

export interface ListOptions {
  status?: Status | 'all';
  project?: string;
  repoPath?: string;
  today?: boolean;
  overdue?: boolean;
  upcoming?: boolean;
  from?: Date;
  to?: Date;
  limit?: number;
}

export function queryTasks(db: DB, o: ListOptions, now: Date, tz: string = localTimeZone()): TaskRow[] {
  const status = o.status ?? 'open';
  const q: ListQuery = {
    statuses: status === 'all' ? [] : [status],
    ...(o.project ? { project: o.project } : {}),
    ...(o.repoPath ? { repoPath: o.repoPath } : {}),
    ...(o.limit ? { limit: o.limit } : {}),
  };
  const nowIso = now.toISOString();
  const lower: string[] = [];
  const upper: string[] = [];
  if (o.from) lower.push(o.from.toISOString());
  if (o.to) upper.push(o.to.toISOString());
  if (o.today) {
    const { start, end } = localDayBounds(now, tz);
    upper.push(end.toISOString());
    // For open tasks "today" includes anything already overdue; otherwise strictly today.
    if (status !== 'open') lower.push(start.toISOString());
  }
  if (o.overdue) upper.push(nowIso);
  if (o.upcoming) lower.push(nowIso);
  if (o.overdue && o.upcoming) throw usage('--overdue and --upcoming are mutually exclusive');
  if (lower.length) q.fromIso = lower.sort().at(-1)!;
  if (upper.length) q.toIso = upper.sort()[0]!;
  return listTasks(db, q);
}

/**
 * Find tasks whose title contains every word of `query` (case-insensitive).
 * An exact (case-insensitive) title match wins over partial matches.
 */
export function findByTitle(db: DB, query: string, statuses: Status[]): TaskRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rows = listTasks(db, { statuses }).filter((t) => {
    const title = t.title.toLowerCase();
    return words.every((w) => title.includes(w));
  });
  const q = words.join(' ');
  const exact = rows.filter((t) => t.title.toLowerCase().replace(/\s+/g, ' ') === q);
  return exact.length ? exact : rows;
}
