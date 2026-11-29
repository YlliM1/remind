import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Full path of a command on PATH, or null. Works on Linux, macOS and Windows. */
export function whichCommand(cmd: string): string | null {
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : null;
  const r = process.platform === 'win32'
    ? spawnSync('where', [cmd], { encoding: 'utf8', timeout: 3000, windowsHide: true })
    : spawnSync('sh', ['-c', 'command -v "$1"', 'sh', cmd], { encoding: 'utf8', timeout: 3000 });
  if (r.status !== 0) return null;
  const first = (r.stdout ?? '').split(/\r?\n/).find((l) => l.trim());
  return first ? first.trim() : null;
}

export function hasCommand(cmd: string): boolean {
  return whichCommand(cmd) !== null;
}
