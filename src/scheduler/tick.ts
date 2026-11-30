import { randomUUID } from 'node:crypto';
import type { DB } from '../storage/db.js';
import { setMeta, tx } from '../storage/db.js';
import { EFFECTIVE, type TaskRow } from '../storage/repo.js';
import type { Notification, Notifier } from '../notifier/types.js';
import { MAX_NOTIFY_ATTEMPTS, effectiveAt } from '../core/tasks.js';
import { localTimeZone } from '../core/time.js';
import { acquireLock, releaseLock } from './lock.js';
import { getDisplaySeconds, getSnoozePresets } from '../core/config.js';
import { groupNotification, singleNotification } from './messages.js';

export const MISSED_AFTER_MS = 5 * 60_000;
export const STUCK_AFTER_MS = 5 * 60_000;
export const GROUP_THRESHOLD = 3; // more than this many missed → one grouped notification
const LOCK_NAME = 'tick';
const LOCK_TTL_MS = 5 * 60_000;

export interface TickDeps {
  db: DB;
  notifier: Notifier;
  now: () => Date;
  tz?: string;
  log?: (msg: string) => void;
  /** Test-only: skip the lease lock to prove the claim step alone prevents duplicates. */
  unsafeNoLock?: boolean;
}

export interface TickResult {
  status: 'ok' | 'locked' | 'no-session';
  detail?: string;
  recovered: number;
  claimed: number;
  notifications: number;
  grouped: boolean;
  sent: number[];
  failed: { id: number; error: string }[];
}

export async function tick(deps: TickDeps): Promise<TickResult> {
  const { db, notifier } = deps;
  const tz = deps.tz ?? localTimeZone();
  const log = deps.log ?? (() => {});
  const result: TickResult = { status: 'ok', recovered: 0, claimed: 0, notifications: 0, grouped: false, sent: [], failed: [] };
  const owner = `${process.pid}:${randomUUID()}`;

  if (!deps.unsafeNoLock && !acquireLock(db, LOCK_NAME, owner, deps.now(), LOCK_TTL_MS)) {
    log('another tick holds the lock; exiting');
    return { ...result, status: 'locked' };
  }
  try {
    result.recovered = recoverStuck(db, deps.now());
    if (result.recovered) log(`recovered ${result.recovered} task(s) stuck in 'sending'`);

    // No graphical session / bus yet (early boot, logged out): claim nothing, retry next tick.
    const avail = await notifier.available();
    if (!avail.ok) {
      log(`notifier unavailable: ${avail.detail}`);
      return { ...result, status: 'no-session', detail: avail.detail };
    }

    const now = deps.now();
    const token = randomUUID();
    const claimed = claim(db, now, token);
    result.claimed = claimed.length;

    const missed: TaskRow[] = [];
    const current: TaskRow[] = [];
    for (const t of claimed) {
      const eff = new Date(effectiveAt(t)!).getTime();
      (now.getTime() - eff > MISSED_AFTER_MS ? missed : current).push(t);
    }

    const presets = getSnoozePresets(db);
    const displayMs = getDisplaySeconds(db) * 1000;
    const batches: Notification[] = [];
    if (missed.length > GROUP_THRESHOLD) {
      batches.push(groupNotification(missed, now, tz, presets));
      result.grouped = true;
    } else {
      for (const t of missed) batches.push(singleNotification(t, now, tz, true, presets));
    }
    for (const t of current) batches.push(singleNotification(t, now, tz, false, presets));

    for (const n of batches) {
      if (n.urgency !== "critical") n.expireMs = displayMs;
      let res;
      try {
        res = await notifier.send(n);
      } catch (e) {
        res = { ok: false as const, error: e instanceof Error ? e.message : String(e) };
      }
      result.notifications++;
      if (res.ok) {
        markSent(db, n.taskIds, token, deps.now());
        result.sent.push(...n.taskIds);
        log(`sent #${n.taskIds.join(',#')} (notification ${res.id})`);
      } else {
        markFailed(db, n.taskIds, token, res.error);
        for (const id of n.taskIds) result.failed.push({ id, error: res.error });
        log(`FAILED #${n.taskIds.join(',#')}: ${res.error}`);
      }
    }
    setMeta(db, 'last_tick_at', deps.now().toISOString());
    return result;
  } finally {
    if (!deps.unsafeNoLock) releaseLock(db, LOCK_NAME, owner);
  }
}

function recoverStuck(db: DB, now: Date): number {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();
  const r = db
    .prepare(
      `UPDATE tasks SET notify_state = 'failed', notify_attempts = notify_attempts + 1,
         last_notify_error = 'stuck in sending for more than 5 minutes (recovered)',
         notify_claim_token = NULL, notify_claimed_at = NULL
       WHERE notify_state = 'sending' AND (notify_claimed_at IS NULL OR notify_claimed_at < ?)`,
    )
    .run(cutoff);
  return Number(r.changes);
}

/** Atomically move eligible rows to 'sending' under our token. */
function claim(db: DB, now: Date, token: string): TaskRow[] {
  const nowIso = now.toISOString();
  return tx(db, () =>
    db
      .prepare(
        `UPDATE tasks SET notify_state = 'sending', notify_claim_token = ?, notify_claimed_at = ?
         WHERE status = 'open'
           AND ${EFFECTIVE} IS NOT NULL AND ${EFFECTIVE} <= ?
           AND notify_state <> 'sending'
           AND (notify_state IN ('none', 'pending') OR (notify_state = 'failed' AND notify_attempts < ?))
         RETURNING *`,
      )
      .all(token, nowIso, nowIso, MAX_NOTIFY_ATTEMPTS) as unknown as TaskRow[],
  ).sort((a, b) => effectiveAt(a)!.localeCompare(effectiveAt(b)!) || a.id - b.id);
}

/** Only rows still holding our claim are updated (a concurrent snooze/reschedule wins). */
function markSent(db: DB, ids: number[], token: string, now: Date): void {
  const stmt = db.prepare(
    `UPDATE tasks SET notify_state = 'sent', last_notified_at = ?, last_notify_error = NULL,
       notify_claim_token = NULL, notify_claimed_at = NULL
     WHERE id = ? AND notify_claim_token = ?`,
  );
  tx(db, () => { for (const id of ids) stmt.run(now.toISOString(), id, token); });
}

function markFailed(db: DB, ids: number[], token: string, error: string): void {
  const stmt = db.prepare(
    `UPDATE tasks SET notify_state = 'failed', notify_attempts = notify_attempts + 1,
       last_notify_error = ?, notify_claim_token = NULL, notify_claimed_at = NULL
     WHERE id = ? AND notify_claim_token = ?`,
  );
  tx(db, () => { for (const id of ids) stmt.run(error.slice(0, 500), id, token); });
}
