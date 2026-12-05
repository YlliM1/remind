import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launchdPlist, systemdServiceUnit, systemdTimerUnit, windowsVbs } from '../src/platform/scheduler.js';
import { CLI, tmpDir } from './helpers.js';

const isWin = process.platform === 'win32';

/** Run the CLI as if on `platform`, with a throwaway home directory and no real timer. */
function asUser(platform: 'linux' | 'darwin' | 'win32') {
  const home = tmpDir();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    REMIND_PLATFORM: platform,
    REMIND_SCHEDULER: 'none',
    TZ: 'Europe/Tirane',
    NO_COLOR: '1',
  };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' });
    return { code: r.status, json: JSON.parse(r.stdout || '{}'), stderr: r.stderr };
  };
  return { home, env, run };
}

const layouts = {
  linux: { data: '.local/share/remind', lib: '.local/lib/remind', bin: '.local/bin/remind' },
  darwin: { data: 'Library/Application Support/remind', lib: 'Library/Application Support/remind/app', bin: '.local/bin/remind' },
  win32: { data: 'AppData/Local/remind', lib: 'AppData/Local/remind/app', bin: 'AppData/Local/remind/bin/remind.cmd' },
} as const;

for (const os of ['linux', 'darwin', 'win32'] as const) {
  test(`setup / uninstall file layout on ${os}`, () => {
    const { home, run } = asUser(os);
    const L = layouts[os];
    const p = (rel: string) => path.join(home, ...rel.split('/'));
    fs.mkdirSync(p('.codex'), { recursive: true }); // pretend Codex is installed

    const s = run('setup');
    assert.equal(s.code, 0, s.stderr);
    assert.ok(fs.existsSync(p(`${L.lib}/dist/src/cli/main.js`)), 'program copied');
    assert.ok(fs.existsSync(p(`${L.lib}/libexec/remind-notify-waiter.sh`)));
    assert.ok(!fs.existsSync(p(`${L.lib}/dist/test`)), 'tests are not installed');
    const wrapper = fs.readFileSync(p(L.bin), 'utf8');
    assert.match(wrapper, /Installed by remind/);
    assert.ok(wrapper.includes(path.join(p(L.lib), 'dist', 'src', 'cli', 'main.js')));
    assert.match(fs.readFileSync(p('.claude/skills/remind/SKILL.md'), 'utf8'), /remind-managed-skill/);
    assert.match(fs.readFileSync(p('.codex/skills/remind/SKILL.md'), 'utf8'), /\$remind/);

    // the copied program works and uses this OS's data dir
    const add = spawnSync(process.execPath, [p(`${L.lib}/dist/src/cli/main.js`), 'add', 'hello', '--no-git', '--json'],
      { env: { ...asUser(os).env, HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local') }, encoding: 'utf8' });
    assert.equal(add.status, 0, add.stderr);
    assert.ok(fs.existsSync(p(`${L.data}/remind.db`)), `database in ${L.data}`);

    // a foreign skill with the same name is never overwritten
    fs.writeFileSync(p('.codex/skills/remind/SKILL.md'), 'my own skill');
    const again = run('setup');
    assert.equal(again.code, 0);
    assert.ok(again.json.warnings.some((w: string) => w.includes('not installed by remind')));
    assert.equal(fs.readFileSync(p('.codex/skills/remind/SKILL.md'), 'utf8'), 'my own skill');

    // uninstall keeps reminders unless --purge
    const u = run('uninstall');
    assert.equal(u.code, 0, u.stderr);
    assert.ok(!fs.existsSync(p(L.bin)));
    assert.ok(!fs.existsSync(p('.claude/skills/remind/SKILL.md')));
    assert.equal(fs.readFileSync(p('.codex/skills/remind/SKILL.md'), 'utf8'), 'my own skill');
    assert.ok(fs.existsSync(p(`${L.data}/remind.db`)), 'reminders kept');
    run('uninstall', '--purge');
    assert.ok(!fs.existsSync(p(`${L.data}/remind.db`)), 'reminders deleted with --purge');
  });
}

const tricky = { node: '/opt/My Node & Co/bin/node', cli: '/home/a b/lib/remind/dist/src/cli/main.js' };

test('systemd units quote paths with spaces', () => {
  const unit = systemdServiceUnit(tricky);
  assert.match(unit, /^ExecStart="\/opt\/My Node & Co\/bin\/node" --disable-warning=ExperimentalWarning "\/home\/a b\/lib\/remind\/dist\/src\/cli\/main.js" tick --quiet$/m);
  assert.match(unit, /^Environment="REMIND_NODE_BIN=\/opt\/My Node & Co\/bin\/node"$/m);
  assert.match(systemdTimerUnit(), /^OnCalendar=minutely$/m);
  assert.match(systemdTimerUnit(), /^Persistent=true$/m);
});

test('launchd plist escapes XML and runs every 60 s in the GUI session', () => {
  const plist = launchdPlist(tricky, '/tmp/x.log');
  assert.match(plist, /<string>\/opt\/My Node &amp; Co\/bin\/node<\/string>/);
  assert.ok(!plist.includes('My Node & Co'), 'raw & never appears');
  assert.match(plist, /<key>StartInterval<\/key><integer>60<\/integer>/);
  assert.match(plist, /<key>LimitLoadToSessionType<\/key><string>Aqua<\/string>/);
  assert.match(plist, /<string>tick<\/string>/);
});

test('Windows launcher runs node hidden with quoted paths', () => {
  const vbs = windowsVbs({ node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\Users\\Jo Doe\\AppData\\Local\\remind\\app\\dist\\src\\cli\\main.js' });
  assert.match(vbs, /sh\.Run """C:\\Program Files\\nodejs\\node\.exe"" --disable-warning=ExperimentalWarning ""C:\\Users\\Jo Doe\\AppData\\Local\\remind\\app\\dist\\src\\cli\\main\.js"" tick --quiet", 0, False/);
  assert.ok(vbs.includes('\r\n'), 'CRLF line endings');
});

test('previews without Remind.app on macOS, and on Windows, show no buttons; Linux does', () => {
  for (const [os, buttons] of [['linux', ['Done', 'Snooze 1h', 'Tomorrow 9:00']], ['darwin', []], ['win32', []]] as const) {
    const { run } = asUser(os);
    const r = run('add', 'Preview me', '--at', '+1h', '--no-git');
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.preview.buttons, buttons, os);
  }
});

test('the notification waiter script is valid bash', { skip: isWin && 'bash not available' }, () => {
  const waiter = path.resolve(CLI, '../../../../libexec/remind-notify-waiter.sh');
  assert.equal(spawnSync('bash', ['-n', waiter]).status, 0);
});

test('the plugin bundle is self-contained and /remind:setup hands the Claude skill to the plugin', () => {
  const pluginRoot = path.resolve(CLI, '../../../../plugin');
  const pluginCli = path.join(pluginRoot, 'dist', 'src', 'cli', 'main.js');
  assert.ok(fs.existsSync(pluginCli), 'plugin/dist is built');
  for (const absent of ['node_modules', 'package-lock.json', 'src', 'test']) {
    assert.ok(!fs.existsSync(path.join(pluginRoot, absent)), `plugin/ has no ${absent}`);
  }
  const { home, env } = asUser('linux');
  const run = (...args: string[]) => spawnSync(process.execPath, [pluginCli, ...args], { env, encoding: 'utf8' });

  // An older install put the skill in ~/.claude/skills; the plugin setup removes that copy.
  assert.equal(spawnSync(process.execPath, [CLI, 'setup'], { env, encoding: 'utf8' }).status, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'remind', 'SKILL.md')));
  // The plugin is now installed in Claude Code:
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'remind@remind': [{ scope: 'user' }] } }));
  const s = run('setup', '--from-plugin');
  assert.equal(s.status, 0, s.stderr);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'remind', 'SKILL.md')), 'no duplicate skill');
  // A later plain setup keeps it that way.
  assert.equal(spawnSync(process.execPath, [CLI, 'setup'], { env, encoding: 'utf8' }).status, 0);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'remind', 'SKILL.md')));

  // SessionStart hook: silent when current, updates when the installed copy is stale.
  assert.equal(run('setup', '--if-installed').stdout, '');
  const lib = path.join(home, '.local', 'lib', 'remind');
  // A *newer* install (higher release, e.g. from the repo or the other assistant's updated
  // plugin) is never replaced by this older plugin copy.
  fs.writeFileSync(path.join(lib, '.build-id'), 'newer-build\n');
  fs.writeFileSync(path.join(lib, '.release'), '999\n');
  assert.equal(run('setup', '--if-installed').stdout, '', 'no downgrade');
  assert.equal(fs.readFileSync(path.join(lib, '.build-id'), 'utf8').trim(), 'newer-build');

  // An *older* install is updated.
  fs.writeFileSync(path.join(lib, '.build-id'), 'old\n');
  fs.writeFileSync(path.join(lib, '.release'), '0\n');
  const upd = run('setup', '--if-installed');
  assert.match(upd.stdout, /updated the installed program/);
  assert.notEqual(fs.readFileSync(path.join(lib, '.build-id'), 'utf8').trim(), 'old');
  assert.ok(Number(fs.readFileSync(path.join(lib, '.release'), 'utf8')) >= 1, 'release recorded');

  // Hook does nothing when setup never ran.
  const fresh = asUser('linux');
  const none = spawnSync(process.execPath, [pluginCli, 'setup', '--if-installed'], { env: fresh.env, encoding: 'utf8' });
  assert.equal(none.status, 0);
  assert.equal(none.stdout, '');
  assert.ok(!fs.existsSync(path.join(fresh.home, '.local')), 'nothing installed');
});

test('Codex: one remind skill — from the plugin when it is installed, standalone otherwise', () => {
  const { home, env } = asUser('linux');
  const codex = path.join(home, '.codex');
  const skill = path.join(codex, 'skills', 'remind', 'SKILL.md');
  fs.mkdirSync(codex, { recursive: true });
  const setup = () => spawnSync(process.execPath, [CLI, 'setup', '--json'], { env, encoding: 'utf8' });

  // No Codex plugin: standalone skill.
  assert.equal(setup().status, 0);
  assert.ok(fs.existsSync(skill));

  // Plugin installed and enabled: standalone copy removed, not re-added.
  fs.mkdirSync(path.join(codex, 'plugins', 'cache', 'remind', 'remind', 'local'), { recursive: true });
  fs.writeFileSync(path.join(codex, 'config.toml'), 'model = "x"\n\n[plugins."remind@remind"]\nenabled = true\n\n[other]\na = 1\n');
  const r = setup();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(skill), 'no duplicate Codex skill');
  assert.ok(JSON.parse(r.stdout).steps.includes('Codex skill → provided by the remind plugin'));
  assert.equal(setup().status, 0);
  assert.ok(!fs.existsSync(skill));

  // Plugin disabled: standalone skill comes back.
  fs.writeFileSync(path.join(codex, 'config.toml'), '[plugins."remind@remind"]\nenabled = false\n');
  assert.equal(setup().status, 0);
  assert.ok(fs.existsSync(skill));

  // Claude Code is unaffected by the Codex plugin.
  assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'remind', 'SKILL.md')));
});

test('Amp: its own skill, unless Claude Code already has one (Amp loads those too)', () => {
  const { home, env } = asUser('linux');
  const skill = path.join(home, '.config', 'agents', 'skills', 'remind', 'SKILL.md');
  const claudeSkill = path.join(home, '.claude', 'skills', 'remind', 'SKILL.md');
  fs.mkdirSync(path.join(home, '.config', 'amp'), { recursive: true }); // pretend Amp is installed
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' });
  const ampCheck = () => (JSON.parse(run('doctor', '--no-notify').stdout).checks as { name: string; status: string; detail: string }[])
    .find((c) => c.name === 'amp')!;

  // Setup writes the Claude Code skill, which Amp reads: no second copy for Amp.
  const first = run('setup');
  assert.equal(first.status, 0, first.stderr);
  assert.ok(fs.existsSync(claudeSkill));
  assert.ok(!fs.existsSync(skill), 'no duplicate Amp skill');
  assert.ok(JSON.parse(first.stdout).steps.includes('Amp skill → Amp loads the Claude Code skill'));
  assert.equal(ampCheck().status, 'ok');

  // Someone else's skill sits in the Claude Code folder: Amp gets its own copy.
  fs.writeFileSync(claudeSkill, 'my own skill');
  assert.equal(run('setup').status, 0);
  assert.match(fs.readFileSync(skill, 'utf8'), /remind-managed-skill/);
  assert.match(fs.readFileSync(skill, 'utf8'), /^> Amp:/m);
  assert.match(ampCheck().detail, /agents/);

  // Claude Code's skill is ours again: the Amp copy goes away.
  fs.rmSync(claudeSkill);
  assert.equal(run('setup').status, 0);
  assert.ok(!fs.existsSync(skill));

  // Uninstall removes a standalone Amp skill.
  fs.writeFileSync(claudeSkill, 'my own skill');
  assert.equal(run('setup').status, 0);
  assert.ok(fs.existsSync(skill));
  assert.equal(run('uninstall').status, 0);
  assert.ok(!fs.existsSync(skill));
});

test('setup never replaces a newer installed program with an older one', () => {
  const { home, env } = asUser('linux');
  const lib = path.join(home, '.local', 'lib', 'remind');
  const run = () => spawnSync(process.execPath, [CLI, 'setup', '--json'], { env, encoding: 'utf8' });
  assert.equal(run().status, 0);
  fs.writeFileSync(path.join(lib, '.release'), '999\n');
  fs.writeFileSync(path.join(lib, '.build-id'), 'newer\n');
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).steps.some((s: string) => s.includes('kept the newer installed version')));
  assert.equal(fs.readFileSync(path.join(lib, '.build-id'), 'utf8').trim(), 'newer', 'not downgraded');
  assert.ok(fs.existsSync(path.join(home, '.local', 'bin', 'remind')), 'the rest of setup still ran');
});
