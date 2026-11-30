import { tx } from '../storage/db.js';
import { deleteTask, getTask, insertTask, listTasks, updateTask, } from '../storage/repo.js';
import { invalidState, notFound, usage } from './errors.js';
import { cleanContext, cleanFileRefs, cleanName, cleanTitle } from './sanitize.js';
import { localDayBounds, localTimeZone, toLocalIso } from './time.js';
export const MAX_NOTIFY_ATTEMPTS = 5;
export function effectiveAt(t) {
    return t.snoozed_until ?? t.due_at;
}
export function toView(t, now, tz = localTimeZone()) {
    const eff = effectiveAt(t);
    const loc = (s) => (s ? toLocalIso(new Date(s), tz) : null);
    let refs = [];
    try {
        refs = JSON.parse(t.file_refs);
    }
    catch {
        refs = [];
    }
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
export function addTask(db, input, now) {
    return insertTask(db, {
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
    }, now.toISOString());
}
export function requireTask(db, id) {
    const t = getTask(db, id);
    if (!t)
        throw notFound(`task #${id} not found`);
    return t;
}
/** Fresh notification cycle: used by snooze, reschedule, reopen. */
const RESET_NOTIFY = {
    notify_state: 'pending',
    notify_attempts: 0,
    last_notify_error: null,
    notify_claim_token: null,
    notify_claimed_at: null,
};
export function completeTask(db, id, now) {
    return tx(db, () => {
        const t = requireTask(db, id);
        if (t.status === 'done')
            throw invalidState(`task #${id} is already done`);
        return updateTask(db, id, { status: 'done', completed_at: now.toISOString() }, now.toISOString());
    });
}
export function cancelTask(db, id, now) {
    return tx(db, () => {
        const t = requireTask(db, id);
        if (t.status === 'cancelled')
            throw invalidState(`task #${id} is already cancelled`);
        return updateTask(db, id, { status: 'cancelled', completed_at: now.toISOString() }, now.toISOString());
    });
}
export function reopenTask(db, id, now) {
    return tx(db, () => {
        const t = requireTask(db, id);
        if (t.status === 'open')
            throw invalidState(`task #${id} is already open`);
        const eff = effectiveAt(t);
        // Re-arm only if the reminder is still in the future; otherwise don't fire a stale alert.
        const rearm = eff !== null && eff > now.toISOString() ? RESET_NOTIFY : {};
        return updateTask(db, id, { status: 'open', completed_at: null, ...rearm }, now.toISOString());
    });
}
export function rescheduleTask(db, id, when, now) {
    return tx(db, () => {
        const t = requireTask(db, id);
        if (t.status !== 'open')
            throw invalidState(`task #${id} is ${t.status}; reopen it first`);
        if (when === null) {
            return updateTask(db, id, { due_at: null, snoozed_until: null, ...RESET_NOTIFY, notify_state: 'none' }, now.toISOString());
        }
        return updateTask(db, id, { due_at: when.toISOString(), snoozed_until: null, ...RESET_NOTIFY }, now.toISOString());
    });
}
export function snoozeTask(db, id, until, now) {
    if (until.getTime() <= now.getTime())
        throw usage('snooze time must be in the future');
    return tx(db, () => {
        const t = requireTask(db, id);
        if (t.status !== 'open')
            throw invalidState(`task #${id} is ${t.status}; only open tasks can be snoozed`);
        return updateTask(db, id, { snoozed_until: until.toISOString(), ...RESET_NOTIFY }, now.toISOString());
    });
}
export function removeTask(db, id) {
    return tx(db, () => {
        const t = requireTask(db, id);
        deleteTask(db, id);
        return t;
    });
}
export function queryTasks(db, o, now, tz = localTimeZone()) {
    const status = o.status ?? 'open';
    const q = {
        statuses: status === 'all' ? [] : [status],
        ...(o.project ? { project: o.project } : {}),
        ...(o.repoPath ? { repoPath: o.repoPath } : {}),
        ...(o.limit ? { limit: o.limit } : {}),
    };
    const nowIso = now.toISOString();
    const lower = [];
    const upper = [];
    if (o.from)
        lower.push(o.from.toISOString());
    if (o.to)
        upper.push(o.to.toISOString());
    if (o.today) {
        const { start, end } = localDayBounds(now, tz);
        upper.push(end.toISOString());
        // For open tasks "today" includes anything already overdue; otherwise strictly today.
        if (status !== 'open')
            lower.push(start.toISOString());
    }
    if (o.overdue)
        upper.push(nowIso);
    if (o.upcoming)
        lower.push(nowIso);
    if (o.overdue && o.upcoming)
        throw usage('--overdue and --upcoming are mutually exclusive');
    if (lower.length)
        q.fromIso = lower.sort().at(-1);
    if (upper.length)
        q.toIso = upper.sort()[0];
    return listTasks(db, q);
}
/**
 * Find tasks whose title contains every word of `query` (case-insensitive).
 * An exact (case-insensitive) title match wins over partial matches.
 */
export function findByTitle(db, query, statuses) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length)
        return [];
    const rows = listTasks(db, { statuses }).filter((t) => {
        const title = t.title.toLowerCase();
        return words.every((w) => title.includes(w));
    });
    const q = words.join(' ');
    const exact = rows.filter((t) => t.title.toLowerCase().replace(/\s+/g, ' ') === q);
    return exact.length ? exact : rows;
}
