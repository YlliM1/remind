import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { appPayload, MacNotifier } from '../src/notifier/macos.js';
import { infoPlist, installMacApp, MAC_APP_ICON, MAC_APP_SOURCE } from '../src/platform/macos-app.js';
import type { Notification } from '../src/notifier/types.js';
import { CLI, tmpDir } from './helpers.js';

const isWin = process.platform === 'win32';

const sample: Notification = {
  kind: 'single', taskIds: [7], summary: 'Fix login redirect loop',
  body: 'Due today 15:00\nwebapp · main\nSwitch the cookie to Lax.', urgency: 'normal',
  actions: [{ id: 'resume', label: 'Resume' }, { id: 'done', label: 'Done' }, { id: 'snooze:1h', label: 'Snooze 1h' }],
};

/** A data dir holding a fake Remind.app whose `send` runs the given shell body. */
function fakeApp(script: string): string {
  const data = tmpDir();
  const bin = path.join(data, 'Remind.app', 'Contents', 'MacOS', 'remind-notifier');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.mkdirSync(path.join(data, 'Remind.app', 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(data, 'Remind.app', 'Contents', 'Resources', 'source-hash'), 'test\n');
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return data;
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('Remind.app payload: subtitle from the first line, buttons, and how to run remind on a click', () => {
  const p = appPayload(sample, { REMIND_DB: '/x/r.db', REMIND_NODE_BIN: '/usr/local/bin/node', HOME: '/h' });
  assert.equal(p.title, 'Fix login redirect loop');
  assert.equal(p.subtitle, 'Due today 15:00');
  assert.equal(p.body, 'webapp · main\nSwitch the cookie to Lax.');
  assert.deepEqual(p.ids, [7]);
  assert.deepEqual(p.actions.map((a) => a.id), ['resume', 'done', 'snooze:1h']);
  assert.equal(p.node, '/usr/local/bin/node');
  assert.match(p.cli, /dist[\\/]src[\\/]cli[\\/]main\.js$/);
  assert.deepEqual(p.env, { REMIND_DB: '/x/r.db' }, 'only remind settings are passed along');
  assert.equal(p.sound, true);
  assert.equal(appPayload({ ...sample, transient: true }).sound, false);
});

test('Remind.app Info.plist: background app, alert style, bundle id', () => {
  const plist = infoPlist();
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>com\.remind\.notifier<\/string>/);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);
  assert.match(plist, /<key>NSUserNotificationAlertStyle<\/key>\s*<string>alert<\/string>/);
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>remind-notifier<\/string>/);
  assert.match(plist, /<key>CFBundleIconFile<\/key>\s*<string>AppIcon<\/string>/, 'without an icon, notifications show a blank one');
});

test('the Swift source ships with the program and handles every button the CLI makes', () => {
  const src = fs.readFileSync(MAC_APP_SOURCE, 'utf8');
  for (const s of ['"resume"', '"done"', '"snooze:"', '"send"', '"status"', '"authorize"', '--preset']) assert.ok(src.includes(s), s);
  const pluginCopy = path.resolve(CLI, '../../../../plugin/native/macos/RemindNotifier.swift');
  assert.equal(fs.readFileSync(pluginCopy, 'utf8'), src, 'plugin/ has the same Swift source');
  assert.ok(fs.readFileSync(path.join(path.dirname(pluginCopy), 'AppIcon.png')).equals(fs.readFileSync(MAC_APP_ICON)), 'plugin/ has the icon');
});

test('installMacApp does nothing off macOS', { skip: process.platform === 'darwin' && 'real macOS' }, () => {
  assert.deepEqual(installMacApp(), {});
});

test('MacNotifier sends through Remind.app when it is installed', { skip: isWin && 'sh not available' }, async () => {
  const data = fakeApp('cat > "$(dirname "$0")/../../../last.json"; echo remind-7-abc');
  await withEnv({ REMIND_DATA_DIR: data, REMIND_MAC_APP: undefined }, async () => {
    const r = await new MacNotifier().send(sample);
    assert.deepEqual(r, { ok: true, id: 'remind-7-abc' });
    const sent = JSON.parse(fs.readFileSync(path.join(data, 'last.json'), 'utf8'));
    assert.equal(sent.title, 'Fix login redirect loop');
    assert.deepEqual(sent.ids, [7]);
  });
});

test('MacNotifier reports a refusal from Remind.app instead of falling back', { skip: isWin && 'sh not available' }, async () => {
  const data = fakeApp('echo "remind-notifier: not-allowed: notifications are off" >&2; exit 3');
  await withEnv({ REMIND_DATA_DIR: data, REMIND_MAC_APP: undefined }, async () => {
    const r = await new MacNotifier().send(sample);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^Remind\.app: not-allowed/);
  });
});

test('REMIND_MAC_APP=0 ignores Remind.app', { skip: isWin && 'sh not available' }, async () => {
  const data = fakeApp('echo should-not-run');
  await withEnv({ REMIND_DATA_DIR: data, REMIND_MAC_APP: '0', PATH: data }, async () => {
    const r = await new MacNotifier().send(sample);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /^osascript/, 'went straight to osascript');
  });
});

test('macOS preview shows buttons once Remind.app is installed; uninstall removes it', { skip: isWin && 'sh not available' }, () => {
  const home = tmpDir();
  const env = { PATH: process.env.PATH, HOME: home, REMIND_PLATFORM: 'darwin', REMIND_SCHEDULER: 'none', TZ: 'Europe/Tirane', NO_COLOR: '1' };
  const run = (extra: Record<string, string>, ...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: r.status, json: JSON.parse(r.stdout || '{}'), stderr: r.stderr };
  };
  const data = path.join(home, 'Library', 'Application Support', 'remind');
  const app = path.join(data, 'Remind.app');
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'remind-notifier'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'source-hash'), 'x\n');

  const r = run({}, 'add', 'Preview me', '--at', '+1h', '--no-git');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.preview.buttons, ['Done', 'Snooze 1h', 'Tomorrow 9:00']);
  assert.deepEqual(run({ REMIND_MAC_APP: '0' }, 'show', '1').json.preview.buttons, []);

  const u = run({}, 'uninstall');
  assert.equal(u.code, 0, u.stderr);
  assert.ok(!fs.existsSync(app), 'Remind.app removed');
});
