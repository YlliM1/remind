import type { DB } from '../storage/db.js';
import { tx } from '../storage/db.js';

/** Lease lock stored in SQLite; expires on its own if the holder dies. */
export function acquireLock(db: DB, name: string, owner: string, now: Date, ttlMs: number): boolean {
  return tx(db, () => {
    db.prepare('DELETE FROM locks WHERE name = ? AND expires_at < ?').run(name, now.toISOString());
    const r = db
      .prepare('INSERT OR IGNORE INTO locks (name, owner, expires_at) VALUES (?, ?, ?)')
      .run(name, owner, new Date(now.getTime() + ttlMs).toISOString());
    return Number(r.changes) === 1;
  });
}

export function releaseLock(db: DB, name: string, owner: string): void {
  db.prepare('DELETE FROM locks WHERE name = ? AND owner = ?').run(name, owner);
}
