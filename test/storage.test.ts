import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, schemaVersion } from '../src/storage/db.js';
import { addTask, requireTask } from '../src/core/tasks.js';
import { acquireLock, releaseLock } from '../src/scheduler/lock.js';
import { tmpDb } from './helpers.js';

test('WAL mode, schema version, idempotent migrations, 0600 permissions', () => {
  const { db, file } = tmpDb();
  assert.equal((db.prepare('PRAGMA journal_mode').get() as any).journal_mode, 'wal');
  assert.equal(schemaVersion(db), 4);
  db.close();
  const again = openDb(file);
  assert.equal(schemaVersion(again), 4);
  assert.equal((again.prepare('SELECT count(*) n FROM schema_version').get() as any).n, 4);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  again.close();
});

test('migration 4 keeps saved assistants and allows new ones (Amp)', () => {
  const { db, file } = tmpDb();
  db.close();
  // Rebuild the database as version 3 left it: the assistant column with its CHECK.
  const old = new DatabaseSync(file);
  old.exec("ALTER TABLE tasks DROP COLUMN assistant; ALTER TABLE tasks ADD COLUMN assistant TEXT CHECK (assistant IN ('claude', 'codex')); DELETE FROM schema_version WHERE version = 4;");
  const ins = "INSERT INTO tasks (title, created_at, updated_at, assistant, session_id) VALUES (?, 'x', 'x', ?, 's')";
  old.prepare(ins).run('old', 'codex');
  assert.throws(() => old.prepare(ins).run('new', 'amp'), /CHECK/);
  old.close();
  const now = openDb(file);
  assert.equal(schemaVersion(now), 4);
  assert.equal((now.prepare("SELECT assistant FROM tasks WHERE title = 'old'").get() as any).assistant, 'codex');
  const t = addTask(now, { title: 'from amp', assistant: 'amp', sessionId: 'T-01a23103-bf67-719b-8204-3412844853ee' }, new Date());
  assert.equal(requireTask(now, t.id).assistant, 'amp');
  now.close();
});

test('data survives close/reopen; ids are never reused', () => {
  const { db, file } = tmpDb();
  const now = new Date();
  const a = addTask(db, { title: 'one', fileRefs: ['src/a.ts', 'src/a.ts', 'src/b.ts,src/c.ts'] }, now);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(a.id);
  const b = addTask(db, { title: 'two' }, now);
  assert.ok(b.id > a.id);
  db.close();
  const re = openDb(file);
  assert.equal(requireTask(re, b.id).title, 'two');
  re.close();
});

test('file refs are de-duplicated and split on commas', () => {
  const { db } = tmpDb();
  const t = addTask(db, { title: 'refs', fileRefs: ['src/a.ts', 'src/a.ts', 'src/b.ts,src/c.ts'] }, new Date());
  assert.deepEqual(JSON.parse(t.file_refs), ['src/a.ts', 'src/b.ts', 'src/c.ts']);
});

test('lease lock: exclusive, released, and expires', () => {
  const { db } = tmpDb();
  const t = new Date('2026-01-01T00:00:00Z');
  assert.equal(acquireLock(db, 'tick', 'A', t, 60_000), true);
  assert.equal(acquireLock(db, 'tick', 'B', t, 60_000), false);
  releaseLock(db, 'tick', 'B'); // not the owner: no effect
  assert.equal(acquireLock(db, 'tick', 'B', t, 60_000), false);
  assert.equal(acquireLock(db, 'tick', 'B', new Date(t.getTime() + 61_000), 60_000), true, 'expired lease is taken over');
  releaseLock(db, 'tick', 'B');
  assert.equal(acquireLock(db, 'tick', 'C', t, 60_000), true);
});

test('many processes creating a brand-new database at once all succeed', async () => {
  const { spawn } = await import('node:child_process');
  const { CLI, tmpDir } = await import('./helpers.js');
  for (let round = 0; round < 5; round++) {
    const dir = tmpDir();
    const env = { ...process.env, REMIND_DB: path.join(dir, 'remind.db'), REMIND_ACTIONS: '0', REMIND_SESSION_CHECK: '0', TZ: 'Europe/Tirane' };
    const runs = Array.from({ length: 8 }, (_, i) => new Promise<{ code: number | null; err: string }>((resolve) => {
      const args = i % 2 ? ['tick', '--quiet'] : ['add', `task ${i}`, '--no-git'];
      const p = spawn(process.execPath, [CLI, ...args], { env });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('exit', (code) => resolve({ code, err }));
    }));
    const results = await Promise.all(runs);
    for (const r of results) assert.equal(r.code, 0, r.err);
  }
});
