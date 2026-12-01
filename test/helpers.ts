import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, type DB } from '../src/storage/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLI = path.resolve(here, '../src/cli/main.js');

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'remind-test-'));
}

export function tmpDb(): { db: DB; file: string; dir: string } {
  const dir = tmpDir();
  const file = path.join(dir, 'remind.db');
  return { db: openDb(file), file, dir };
}

export function baseEnv(dbFile: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    REMIND_DB: dbFile,
    TZ: 'Europe/Tirane',
    REMIND_ACTIONS: '0',
    // Tests must not inherit the session of the assistant running them.
    CLAUDE_CODE_SESSION_ID: '',
    CODEX_THREAD_ID: '',
    CODEX_SESSION_ID: '',
    AMP_CURRENT_THREAD_ID: '',
    HERDR_WORKSPACE_ID: '',
    REMIND_SESSION_CHECK: '0',
    NO_COLOR: '1',
    ...extra,
  };
}

export function runCli(args: string[], env: NodeJS.ProcessEnv, cwd?: string) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', cwd: cwd ?? os.tmpdir() });
  let json: any;
  try { json = JSON.parse(r.stdout); } catch { json = undefined; }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

export function runCliAsync(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env, stdio: 'ignore' });
    p.on('exit', (code) => resolve(code ?? -1));
  });
}

/** A fake notify-send: logs each call's args to $FAKE_NOTIFY_LOG, prints an id, optionally fails. */
export function fakeNotifyCmd(dir: string, opts: { failTimes?: number; sleepMs?: number } = {}): { cmd: string; log: string } {
  const log = path.join(dir, 'notify.log');
  const counter = path.join(dir, 'notify.count');
  const cmd = path.join(dir, 'fake-notify-send');
  fs.writeFileSync(
    cmd,
    `#!/usr/bin/env bash
n=$(( $(cat "${counter}" 2>/dev/null || echo 0) + 1 )); echo $n > "${counter}"
${opts.sleepMs ? `sleep ${opts.sleepMs / 1000}` : ''}
if (( n <= ${opts.failTimes ?? 0} )); then echo "simulated failure $n" >&2; exit 1; fi
printf '%s\\x1f' "$@" >> "${log}"; printf '\\x1e' >> "${log}"
echo $n
`,
    { mode: 0o755 },
  );
  return { cmd, log };
}

export function readNotifyLog(log: string): string[][] {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').split('\x1e').filter(Boolean).map((l) => l.split('\x1f').filter((x) => x !== ''));
}

export function makeGitRepo(dir: string, name = 'demo-app'): string {
  const repo = path.join(dir, name);
  fs.mkdirSync(repo, { recursive: true });
  const g = (...a: string[]) => spawnSync('git', a, { cwd: repo, stdio: 'ignore' });
  g('init', '-q', '-b', 'feature/x');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
}
