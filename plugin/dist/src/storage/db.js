import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrations } from './migrations.js';
function isBusy(e) {
    const err = e;
    return err?.errcode === 5 || err?.errcode === 6 || /database is locked|database table is locked|SQLITE_BUSY/i.test(String(err?.message));
}
function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
/**
 * Some steps (turning on WAL for a brand-new file, first-time migrations) need a short
 * exclusive lock and can fail with "database is locked" instead of waiting, e.g. when the
 * timer's first tick and a `remind add` create the database at the same moment. Retry them.
 */
function withBusyRetry(fn, totalMs = 10_000) {
    const deadline = Date.now() + totalMs;
    for (let delay = 20;; delay = Math.min(delay * 2, 250)) {
        try {
            return fn();
        }
        catch (e) {
            if (!isBusy(e) || Date.now() + delay > deadline)
                throw e;
            sleepSync(delay);
        }
    }
}
export function openDb(file) {
    if (file !== ':memory:')
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(file, { timeout: 5000 });
    db.exec('PRAGMA busy_timeout = 5000');
    withBusyRetry(() => {
        // WAL is stored in the file: only switch once (switching needs an exclusive lock).
        const mode = db.prepare('PRAGMA journal_mode').get().journal_mode;
        if (mode.toLowerCase() !== 'wal' && file !== ':memory:')
            db.exec('PRAGMA journal_mode = WAL');
    });
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    withBusyRetry(() => migrate(db));
    if (file !== ':memory:') {
        try {
            fs.chmodSync(file, 0o600);
        }
        catch { /* best effort */ }
    }
    return db;
}
export function schemaVersion(db) {
    const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
    return row?.v ?? 0;
}
function migrate(db) {
    db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const current = schemaVersion(db);
    for (const m of migrations) {
        if (m.version <= current)
            continue;
        db.exec('BEGIN IMMEDIATE');
        try {
            // Re-check inside the write lock: another process may have migrated meanwhile.
            if (schemaVersion(db) >= m.version) {
                db.exec('COMMIT');
                continue;
            }
            db.exec(m.sql);
            db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, new Date().toISOString());
            db.exec('COMMIT');
        }
        catch (e) {
            db.exec('ROLLBACK');
            throw e;
        }
    }
}
/** Run fn inside BEGIN IMMEDIATE … COMMIT (write lock taken up-front). */
export function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const r = fn();
        db.exec('COMMIT');
        return r;
    }
    catch (e) {
        try {
            db.exec('ROLLBACK');
        }
        catch { /* already rolled back */ }
        throw e;
    }
}
export function getMeta(db, key) {
    const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return r?.value ?? null;
}
export function setMeta(db, key, value) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
