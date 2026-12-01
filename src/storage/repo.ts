import type { DB } from './db.js';

export type Status = 'open' | 'done' | 'cancelled';
export type NotifyState = 'none' | 'pending' | 'sending' | 'sent' | 'failed';

export interface TaskRow {
  id: number;
  title: string;
  context_summary: string | null;
  project_name: string | null;
  repo_path: string | null;
  git_branch: string | null;
  git_commit: string | null;
  file_refs: string;
  due_at: string | null;
  status: Status;
  notify_state: NotifyState;
  notify_attempts: number;
  last_notify_error: string | null;
  notify_claim_token: string | null;
  notify_claimed_at: string | null;
  last_notified_at: string | null;
  snoozed_until: string | null;
  assistant: "claude" | "codex" | "amp" | null;
  session_id: string | null;
  multiplexer: string | null;
  multiplexer_ref: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface NewTask {
  title: string;
  context_summary: string | null;
  project_name: string | null;
  repo_path: string | null;
  git_branch: string | null;
  git_commit: string | null;
  file_refs: string[];
  due_at: string | null;
  assistant?: "claude" | "codex" | "amp" | null;
  session_id?: string | null;
  multiplexer?: string | null;
  multiplexer_ref?: string | null;
}

export const EFFECTIVE = 'coalesce(snoozed_until, due_at)';

export function insertTask(db: DB, t: NewTask, nowIso: string): TaskRow {
  return db
    .prepare(
      `INSERT INTO tasks (title, context_summary, project_name, repo_path, git_branch, git_commit,
                          file_refs, due_at, status, notify_state, assistant, session_id, multiplexer, multiplexer_ref,
                          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .get(
      t.title,
      t.context_summary,
      t.project_name,
      t.repo_path,
      t.git_branch,
      t.git_commit,
      JSON.stringify(t.file_refs),
      t.due_at,
      t.due_at ? "pending" : "none",
      t.assistant ?? null,
      t.session_id ?? null,
      t.multiplexer ?? null,
      t.multiplexer_ref ?? null,
      nowIso,
      nowIso,
    ) as unknown as TaskRow;
}

export function getTask(db: DB, id: number): TaskRow | undefined {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
}

/** Update arbitrary columns (names come from code, never from user input). */
export function updateTask(db: DB, id: number, fields: Partial<TaskRow>, nowIso: string): TaskRow {
  const keys = Object.keys(fields) as (keyof TaskRow)[];
  const sets = [...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ');
  const values = keys.map((k) => fields[k] as string | number | null);
  return db.prepare(`UPDATE tasks SET ${sets} WHERE id = ? RETURNING *`).get(...values, nowIso, id) as unknown as TaskRow;
}

export function deleteTask(db: DB, id: number): void {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
}

export interface ListQuery {
  statuses: Status[]; // empty = all
  project?: string;
  repoPath?: string;
  fromIso?: string; // effective >= from
  toIso?: string; // effective < to
  requireDue?: boolean;
  limit?: number;
}

export function listTasks(db: DB, q: ListQuery): TaskRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.statuses.length) {
    where.push(`status IN (${q.statuses.map(() => '?').join(',')})`);
    args.push(...q.statuses);
  }
  if (q.project) { where.push('project_name = ? COLLATE NOCASE'); args.push(q.project); }
  if (q.repoPath) { where.push('repo_path = ?'); args.push(q.repoPath); }
  if (q.requireDue || q.fromIso || q.toIso) where.push(`${EFFECTIVE} IS NOT NULL`);
  if (q.fromIso) { where.push(`${EFFECTIVE} >= ?`); args.push(q.fromIso); }
  if (q.toIso) { where.push(`${EFFECTIVE} < ?`); args.push(q.toIso); }
  const sql =
    `SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
    `ORDER BY ${EFFECTIVE} IS NULL, ${EFFECTIVE}, id ` +
    (q.limit ? `LIMIT ${Math.max(1, Math.floor(q.limit))}` : '');
  return db.prepare(sql).all(...args) as unknown as TaskRow[];
}

export function countWhere(db: DB, where: string, ...args: (string | number)[]): number {
  const r = db.prepare(`SELECT count(*) AS n FROM tasks WHERE ${where}`).get(...args) as { n: number };
  return r.n;
}
