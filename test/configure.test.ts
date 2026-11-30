import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CLI, baseEnv, runCli, tmpDir } from './helpers.js';

const isWin = process.platform === 'win32';

/** A throwaway database and a PATH that has `sh` and, optionally, a stand-in herdr. */
function setup(withHerdr: boolean) {
  const dir = tmpDir();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync('/bin/sh', path.join(bin, 'sh'));
  if (withHerdr) fs.writeFileSync(path.join(bin, 'herdr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = baseEnv(path.join(dir, 'remind.db'), { PATH: bin });
  const configure = (answers: string) =>
    spawnSync(process.execPath, [CLI, 'configure'], { env, input: answers, encoding: 'utf8' });
  const settings = () => runCli(['config', '--json'], env).json;
  return { env, configure, settings };
}

test('configure: Enter keeps the recommended defaults', { skip: isWin && 'POSIX sh' }, () => {
  const s = setup(false);
  const r = s.configure('\n\n\n\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1\/4  Snooze buttons/);
  assert.ok(!r.stdout.includes('where it opens'), 'no herdr question without herdr');
  const c = s.settings();
  assert.deepEqual(c.snooze, ['1h', 'tomorrow']);
  assert.equal(c.display_seconds, 20);
  assert.equal(c.session_summary, 'on');
  assert.equal(c.resume_mode, 'continue');
});

test('configure: choices, a custom snooze list, and retrying invalid input', { skip: isWin && 'POSIX sh' }, () => {
  const s = setup(true);
  // snooze: "9" invalid → retry → 4 (custom) → bad list → retry custom "10m,2h,tomorrow";
  // display: 3 (30 s); session: 2 (off); resume: 2 (fork); herdr: 3 (terminal)
  const r = s.configure(['9', '4', 'soon', '4', '10m,2h,tomorrow', '3', '2', '2', '3', ''].join('\n'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Please type a number from 1 to 4/);
  assert.match(r.stdout, /invalid snooze preset "soon"/);
  assert.match(r.stdout, /5\/5  Resume: where it opens/);
  const c = s.settings();
  assert.deepEqual(c.snooze, ['10m', '2h', 'tomorrow']);
  assert.equal(c.display_seconds, 30);
  assert.equal(c.session_summary, 'off');
  assert.equal(c.resume_mode, 'fork');
  assert.equal(c.resume_in, 'terminal');
  assert.match(r.stdout, /buttons:  Done, Snooze 10m, Snooze 2h, Tomorrow 9:00/);
  // Running it again shows the saved values as (current).
  assert.match(s.configure('').stdout, /3\) 30 seconds  \(current\)/);
});

test('configure is interactive only', () => {
  const s = setup(false);
  assert.equal(runCli(['configure', '--json'], s.env).code, 2);
});
