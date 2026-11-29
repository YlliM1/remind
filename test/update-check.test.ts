import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkForUpdate, fetchLatestVersion } from '../src/platform/update-check.js';
import { CLI, tmpDir } from './helpers.js';

const T0 = new Date('2026-11-30T10:00:00Z');
const hours = (h: number) => new Date(T0.getTime() + h * 3600_000);

function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A stand-in for the GitHub repo: a git repo with plugin/.version. */
function fakeRemote(version: string): string {
  const dir = tmpDir();
  git(dir, 'init', '-q');
  fs.mkdirSync(path.join(dir, 'plugin'));
  fs.writeFileSync(path.join(dir, 'plugin', '.version'), `${version}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'v');
  return dir;
}

function bump(remote: string, version: string) {
  fs.writeFileSync(path.join(remote, 'plugin', '.version'), `${version}\n`);
  git(remote, 'commit', '-q', '-am', 'bump');
}

test('update check: silent when current, hints when newer, at most one fetch a day', () => {
  const cacheFile = path.join(tmpDir(), 'update-check.json');
  let fetches = 0;
  let remote = 'aaa';
  const deps = (now: Date) => ({ now, cacheFile, fetchLatest: () => { fetches++; return remote; } });

  assert.equal(checkForUpdate('claude', 'aaa', deps(T0)), null);
  assert.equal(fetches, 1);

  remote = 'bbb'; // published, but we checked less than a day ago
  assert.equal(checkForUpdate('claude', 'aaa', deps(hours(5))), null);
  assert.equal(fetches, 1, 'no second fetch within a day');

  const hint = checkForUpdate('claude', 'aaa', deps(hours(25)));
  assert.equal(fetches, 2);
  assert.match(hint!, /claude plugin marketplace update remind/);
  assert.match(hint!, /claude plugin update remind@remind/);

  // Keeps reminding (from cache, no fetch) until updated, then goes quiet.
  assert.match(checkForUpdate('claude', 'aaa', deps(hours(26)))!, /newer version/);
  assert.equal(fetches, 2);
  assert.equal(checkForUpdate('claude', 'bbb', deps(hours(27))), null);

  assert.match(checkForUpdate('codex', 'aaa', deps(hours(28)))!, /codex plugin marketplace upgrade remind/);
});

test('update check: offline / no access is silent and is not retried every session', () => {
  const cacheFile = path.join(tmpDir(), 'update-check.json');
  let fetches = 0;
  const failing = (now: Date) => ({ now, cacheFile, fetchLatest: () => { fetches++; return null; } });
  assert.equal(checkForUpdate('claude', 'aaa', failing(T0)), null);
  assert.equal(checkForUpdate('claude', 'aaa', failing(hours(1))), null);
  assert.equal(fetches, 1);
  // A known newer version from an earlier check is still reported when a later fetch fails.
  fs.writeFileSync(cacheFile, JSON.stringify({ checked_at: hours(-30).toISOString(), latest: 'bbb' }));
  assert.match(checkForUpdate('claude', 'aaa', failing(T0))!, /newer version/);
});

test('fetchLatestVersion reads plugin/.version from the latest commit of a git remote', () => {
  const remote = fakeRemote('v1');
  const repoDir = path.join(tmpDir(), 'update-check.git');
  assert.equal(fetchLatestVersion(remote, repoDir), 'v1');
  bump(remote, 'v2');
  assert.equal(fetchLatestVersion(remote, repoDir), 'v2');
  assert.equal(fetchLatestVersion(path.join(tmpDir(), 'missing'), repoDir), null, 'bad remote → null');
});

test('SessionStart hook prints the update hint inside an installed plugin; opt-out works', () => {
  // Home behind a symlink (like /var → /private/var on macOS): detection must use real paths.
  let home = tmpDir();
  if (process.platform !== 'win32') {
    const link = path.join(tmpDir(), 'home-link');
    fs.symlinkSync(home, link);
    home = link;
  }
  const remote = fakeRemote('new-version');
  // Install layout: ~/.claude/plugins/cache/remind/remind/<v>/ (an older plugin) and the
  // marketplace clone ~/.claude/plugins/marketplaces/remind pointing at the remote.
  const pluginSrc = path.resolve(CLI, '../../../../plugin');
  const installed = path.join(home, '.claude', 'plugins', 'cache', 'remind', 'remind', 'old');
  fs.cpSync(pluginSrc, installed, { recursive: true });
  fs.writeFileSync(path.join(installed, '.version'), 'old-version\n');
  const market = path.join(home, '.claude', 'plugins', 'marketplaces');
  fs.mkdirSync(market, { recursive: true });
  git(market, 'clone', '-q', remote, 'remind');

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'), REMIND_PLATFORM: 'linux', REMIND_SCHEDULER: 'none',
  };
  const hook = () => spawnSync(process.execPath, [path.join(installed, 'dist', 'src', 'cli', 'main.js'), 'setup', '--if-installed'], { env, encoding: 'utf8' });

  const r = hook();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /a newer version of the remind plugin is available/);
  assert.ok(!fs.existsSync(path.join(home, '.local', 'share', 'remind', 'remind.db')), 'the hook creates no database');

  // Opt out, then the hook stays silent.
  const cfg = spawnSync(process.execPath, [CLI, 'config', 'update-check', 'off', '--json'], { env, encoding: 'utf8' });
  assert.equal(JSON.parse(cfg.stdout).update_check, 'off');
  assert.equal(hook().stdout, '');

  // Up to date: silent.
  spawnSync(process.execPath, [CLI, 'config', 'update-check', 'on'], { env });
  fs.writeFileSync(path.join(installed, '.version'), 'new-version\n');
  assert.equal(hook().stdout, '');
});
