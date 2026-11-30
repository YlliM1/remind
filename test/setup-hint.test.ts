import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CLI, tmpDir } from './helpers.js';

/** An installed plugin (Claude Code or Codex layout) in a throwaway home, never set up. */
function installedPlugin(assistant: 'claude' | 'codex') {
  const home = tmpDir();
  const cache = assistant === 'claude'
    ? path.join(home, '.claude', 'plugins', 'cache', 'remind', 'remind', 'v1')
    : path.join(home, '.codex', 'plugins', 'cache', 'remind', 'remind', 'local');
  fs.cpSync(path.resolve(CLI, '../../../../plugin'), cache, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'), REMIND_PLATFORM: 'linux', REMIND_SCHEDULER: 'none',
    REMIND_UPDATE_CHECK: '0',
  };
  const cli = path.join(cache, 'dist', 'src', 'cli', 'main.js');
  const hook = () => spawnSync(process.execPath, [cli, 'hook', 'session-start', '--cwd', home], { env, encoding: 'utf8' });
  return { home, env, cli, hook };
}

test('first session after installing the plugin: the assistant is told to suggest setup', () => {
  const c = installedPlugin('claude');
  const r = c.hook();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /the remind plugin is installed but not set up on this computer yet/);
  assert.match(r.stdout, /run \/remind:setup/);
  assert.ok(!fs.existsSync(path.join(c.home, '.local', 'lib', 'remind')), 'the hook itself installs nothing');

  // After setup: quiet.
  assert.equal(spawnSync(process.execPath, [c.cli, 'setup', '--from-plugin'], { env: c.env, encoding: 'utf8' }).status, 0);
  assert.equal(c.hook().stdout, '');
});

test('Codex gets the Codex wording', () => {
  const x = installedPlugin('codex');
  assert.match(x.hook().stdout, /ask you to "set up remind"/);
});

test('outside a plugin (repo / install.sh) there is no setup hint', () => {
  const home = tmpDir();
  const r = spawnSync(process.execPath, [CLI, 'hook', 'session-start', '--cwd', home], {
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, REMIND_SCHEDULER: 'none', REMIND_UPDATE_CHECK: '0', REMIND_LIB_DIR: path.join(home, 'lib') },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes('not set up'));
});
