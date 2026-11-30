export const EFFECTIVE = 'coalesce(snoozed_until, due_at)';
export function insertTask(db, t, nowIso) {
    return db
        .prepare(`INSERT INTO tasks (title, context_summary, project_name, repo_path, git_branch, git_commit,
                          file_refs, due_at, status, notify_state, assistant, session_id, multiplexer, multiplexer_ref,
                          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
        .get(t.title, t.context_summary, t.project_name, t.repo_path, t.git_branch, t.git_commit, JSON.stringify(t.file_refs), t.due_at, t.due_at ? "pending" : "none", t.assistant ?? null, t.session_id ?? null, t.multiplexer ?? null, t.multiplexer_ref ?? null, nowIso, nowIso);
}
export function getTask(db, id) {
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}
/** Update arbitrary columns (names come from code, never from user input). */
export function updateTask(db, id, fields, nowIso) {
    const keys = Object.keys(fields);
    const sets = [...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ');
    const values = keys.map((k) => fields[k]);
    return db.prepare(`UPDATE tasks SET ${sets} WHERE id = ? RETURNING *`).get(...values, nowIso, id);
}
export function deleteTask(db, id) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
}
export function listTasks(db, q) {
    const where = [];
    const args = [];
    if (q.statuses.length) {
        where.push(`status IN (${q.statuses.map(() => '?').join(',')})`);
        args.push(...q.statuses);
    }
    if (q.project) {
        where.push('project_name = ? COLLATE NOCASE');
        args.push(q.project);
    }
    if (q.repoPath) {
        where.push('repo_path = ?');
        args.push(q.repoPath);
    }
    if (q.requireDue || q.fromIso || q.toIso)
        where.push(`${EFFECTIVE} IS NOT NULL`);
    if (q.fromIso) {
        where.push(`${EFFECTIVE} >= ?`);
        args.push(q.fromIso);
    }
    if (q.toIso) {
        where.push(`${EFFECTIVE} < ?`);
        args.push(q.toIso);
    }
    const sql = `SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ` +
        `ORDER BY ${EFFECTIVE} IS NULL, ${EFFECTIVE}, id ` +
        (q.limit ? `LIMIT ${Math.max(1, Math.floor(q.limit))}` : '');
    return db.prepare(sql).all(...args);
}
export function countWhere(db, where, ...args) {
    const r = db.prepare(`SELECT count(*) AS n FROM tasks WHERE ${where}`).get(...args);
    return r.n;
}
