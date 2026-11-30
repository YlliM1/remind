import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { baseEnv, runCli, tmpDir } from './helpers.js';

const isWin = process.platform === 'win32';
const SID = '4ccdaaf4-9498-46c0-bd10-c9e129f6d39f';

/**
 * Stand-ins on PATH: `herdr` (records calls; `pane run` really runs the command with the
 * tab's REMIND_BRIEFING), `claude` (records folder + args), `ps` (attached client or not),
 * and `systemd-run` / `xdg-terminal-exec` (record a terminal window being opened).
 */
function setup(opts: { attached: boolean; workspaces?: string[]; createFails?: boolean }) {
  const dir = tmpDir();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const L = (n: string) => path.join(dir, n);
  const ws = JSON.stringify({ result: { type: 'workspace_list', workspaces: (opts.workspaces ?? ['wH']).map((w) => ({ workspace_id: w })) } });
  fs.writeFileSync(path.join(bin, 'herdr'), `#!/bin/bash
printf '%s\\x1f' "$@" >> "${L('herdr.log')}"; printf '\\n' >> "${L('herdr.log')}"
case "$1 $2" in
  "status server") printf 'server:\\n  status: running\\n';;
  "workspace list") echo '${ws}';;
  "tab create"|"workspace create")
    ${opts.createFails ? 'echo "boom" >&2; exit 1' : ''}
    while [[ $# -gt 0 ]]; do [[ $1 == --env ]] && printf '%s' "\${2#REMIND_BRIEFING=}" > "${L('briefing')}"; [[ $1 == --cwd ]] && printf '%s' "$2" > "${L('tabcwd')}"; shift; done
    echo '{"id":"x","result":{"type":"tab_created","tab":{"tab_id":"wH:t2","workspace_id":"wH"},"pane":{"pane_id":"wH:p9"}}}';;
  "pane run") cd "$(cat "${L('tabcwd')}")" && REMIND_BRIEFING="$(cat "${L('briefing')}")" bash -c "$4";;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash\n{ pwd; printf '%s\\n---\\n' "$@"; } > "${L('claude.log')}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/bash\necho "/usr/bin/herdr server"\n${opts.attached ? 'echo "herdr"' : ''}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'systemd-run'), `#!/bin/bash\nprintf '%s\\n' "$@" > "${L('terminal.log')}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'xdg-terminal-exec'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });

  const claudeHome = path.join(dir, 'claude-home');
  const repo = path.join(dir, 'repo dir');
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(claudeHome, 'projects', 'p'), { recursive: true });
  fs.writeFileSync(path.join(claudeHome, 'projects', 'p', `${SID}.jsonl`), JSON.stringify({ cwd: repo }) + '\n');
  const env = baseEnv(path.join(dir, 'remind.db'), {
    PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: claudeHome, HOME: dir, REMIND_PLATFORM: 'linux',
    REMIND_FAKE_NOW: '2026-11-30T09:00:00.000Z',
  });
  const read = (n: string) => (fs.existsSync(L(n)) ? fs.readFileSync(L(n), 'utf8') : null);
  return { dir, repo, env, read };
}

test('add remembers the herdr workspace', () => {
  const { env } = setup({ attached: true });
  const t = runCli(['add', 'in herdr', '--no-git', '--json'], { ...env, HERDR_WORKSPACE_ID: 'wH' }).json.task;
  assert.equal(t.multiplexer, 'herdr');
  assert.equal(t.multiplexer_ref, 'wH');
  assert.equal(runCli(['add', 'outside', '--no-git', '--json'], env).json.task.multiplexer, null);
  assert.equal(runCli(['add', 'bad', '--no-git', '--json'], { ...env, HERDR_WORKSPACE_ID: '$(x)' }).json.task.multiplexer, null);
});

test('Resume opens a new tab in the same herdr workspace and runs the resume there', { skip: isWin && 'POSIX' }, () => {
  const { env, repo, read } = setup({ attached: true });
  const evil = 'Fix "cart" $(touch PWNED) `id`';
  runCli(['add', evil, '--no-git'], { ...env, CLAUDE_CODE_SESSION_ID: SID, HERDR_WORKSPACE_ID: 'wH' });
  const r = runCli(['resume', '1', '--json'], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.json.opened_in, 'herdr');

  const calls = read('herdr.log')!.trim().split('\n').map((l) => l.split('\x1f').filter(Boolean));
  const create = calls.find((c) => c[0] === 'tab' && c[1] === 'create')!;
  assert.ok(create, 'a tab was created');
  assert.deepEqual(create.slice(2, 4), ['--workspace', 'wH']);
  assert.ok(create.includes('--focus'));
  assert.ok(create.includes(repo), 'tab opens in the conversation folder');
  assert.ok(create.some((a) => a.startsWith('remind: Fix "cart"')), 'labelled with the task');
  const run = calls.find((c) => c[0] === 'pane' && c[1] === 'run')!;
  assert.equal(run[2], 'wH:p9');
  assert.equal(run[3], `'claude' '--resume' '${SID}' "$REMIND_BRIEFING"`, 'the briefing is passed by name, not typed');

  const [cwd, ...rest] = read('claude.log')!.split('\n');
  assert.equal(cwd, repo);
  const args = rest.join('\n').split('\n---\n');
  assert.deepEqual(args.slice(0, 2), ['--resume', SID]);
  assert.match(args[2]!, /I'm back for the reminder/);
  assert.ok(args[2]!.includes(evil), 'title arrives verbatim');
  assert.equal(read('terminal.log'), null, 'no extra terminal window: a herdr client is attached');
  assert.ok(!fs.readdirSync(repo).some((f) => f.startsWith('PWNED')));
});

test('no herdr window attached: also opens the terminal attached to herdr', { skip: isWin && 'POSIX' }, () => {
  const { env, read } = setup({ attached: false });
  runCli(['add', 'x', '--no-git'], { ...env, CLAUDE_CODE_SESSION_ID: SID, HERDR_WORKSPACE_ID: 'wH' });
  assert.equal(runCli(['resume', '1', '--json'], env).json.opened_in, 'herdr');
  const term = read('terminal.log')!.split('\n');
  assert.ok(term.includes('xdg-terminal-exec'));
  assert.match(term.at(-2) ?? term.join(' '), /herdr/);
});

test('workspace gone → new workspace; herdr failing → normal terminal; resume-in terminal → skip herdr', { skip: isWin && 'POSIX' }, () => {
  let s = setup({ attached: true, workspaces: ['other'] });
  runCli(['add', 'x', '--no-git'], { ...s.env, CLAUDE_CODE_SESSION_ID: SID, HERDR_WORKSPACE_ID: 'wH' });
  runCli(['resume', '1', '--json'], s.env);
  assert.ok(s.read('herdr.log')!.split('\n').some((l) => l.startsWith('workspace\x1fcreate')), 'new workspace');

  s = setup({ attached: true, createFails: true });
  runCli(['add', 'x', '--no-git'], { ...s.env, CLAUDE_CODE_SESSION_ID: SID, HERDR_WORKSPACE_ID: 'wH' });
  const r = runCli(['resume', '1', '--json'], s.env);
  assert.equal(r.json.opened_in, 'terminal');
  assert.match(r.json.herdr_error, /could not create/);
  assert.ok(s.read('terminal.log'), 'fell back to a terminal window');

  s = setup({ attached: true });
  runCli(['add', 'x', '--no-git'], { ...s.env, CLAUDE_CODE_SESSION_ID: SID, HERDR_WORKSPACE_ID: 'wH' });
  runCli(['config', 'resume-in', 'terminal'], s.env);
  assert.equal(runCli(['resume', '1', '--json'], s.env).json.opened_in, 'terminal');
  assert.ok(!(s.read('herdr.log') ?? '').includes('tab\x1fcreate'));
});

test('reminders made outside herdr use the terminal (auto), or herdr when resume-in herdr', { skip: isWin && 'POSIX' }, () => {
  const s = setup({ attached: true });
  runCli(['add', 'x', '--no-git'], { ...s.env, CLAUDE_CODE_SESSION_ID: SID });
  assert.equal(runCli(['resume', '1', '--json'], s.env).json.opened_in, 'terminal');
  runCli(['config', 'resume-in', 'herdr'], s.env);
  assert.equal(runCli(['resume', '1', '--json'], s.env).json.opened_in, 'herdr');
  assert.ok(s.read('herdr.log')!.split('\n').some((l) => l.startsWith('workspace\x1fcreate')), 'no workspace known → new one');
});
