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

test('macOS and Windows previews show no buttons; Linux does', () => {
  for (const [os, buttons] of [['linux', ['Done', 'Snooze 15m', 'Snooze 1h', 'Tomorrow 9:00']], ['darwin', []], ['win32', []]] as const) {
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
