import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { whichCommand } from './exec.js';
import { currentOS, type OS } from './paths.js';
import { shQuote } from './quote.js'; // for paths

/**
 * Open the user's own terminal in `cwd` running `argv` (e.g. `claude --resume …`).
 *   Linux:   the desktop's default terminal via xdg-terminal-exec (Omarchy: Ghostty),
 *            else $TERMINAL / x-terminal-emulator. Started through `systemd-run --user`
 *            so it outlives whatever launched it (e.g. a notification button helper).
 *   macOS:   Terminal.app via osascript.
 *   Windows: Windows Terminal (wt.exe) running PowerShell, else a new PowerShell window.
 * The command runs inside the user's login shell so their PATH (mise, nvm, npm global
 * bin) finds `claude` / `codex`. Arguments are quoted, never interpolated.
 */
export interface Launch {
  command: string;
  args: string[];
  cwd: string;
  detached: boolean; // spawn and forget (true) vs run and check the exit status (false)
}

/** POSIX sh argument: single-quoted; newlines are fine inside quotes, NUL never is. */
export function shArg(s: string): string {
  if (s.includes("\0")) throw new Error("argument contains a NUL character");
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** PowerShell single-quoted string literal. */
function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

export function terminalLaunch(cwd: string, argv: string[], os: OS = currentOS(), env = process.env): Launch | null {
  if (os === 'darwin') {
    const inner = `cd ${shQuote(cwd)} && exec ${argv.map(shArg).join(' ')}`;
    const script = ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
    return { command: 'osascript', args: [...script.flatMap((l) => ['-e', l]), inner], cwd, detached: false };
  }

  if (os === 'win32') {
    const ps = `Set-Location -LiteralPath ${psQuote(cwd)}; & ${argv.map(psQuote).join(' ')}`;
    if (whichCommand('wt.exe')) {
      return { command: 'wt.exe', args: ['-d', cwd, 'powershell.exe', '-NoExit', '-Command', ps], cwd, detached: true };
    }
    return { command: 'cmd.exe', args: ['/c', 'start', '"remind"', 'powershell.exe', '-NoExit', '-Command', ps], cwd, detached: true };
  }

  const shell = env.SHELL || '/bin/bash';
  const inner = `cd ${shQuote(cwd)} && exec ${argv.map(shArg).join(' ')}`;
  let term: string[] | null = null;
  if (whichCommand('xdg-terminal-exec')) term = ['xdg-terminal-exec', shell, '-lic', inner];
  else if (env.TERMINAL && whichCommand(env.TERMINAL)) term = [env.TERMINAL, '-e', shell, '-lic', inner];
  else if (whichCommand('x-terminal-emulator')) term = ['x-terminal-emulator', '-e', shell, '-lic', inner];
  if (!term) return null;
  if (whichCommand('systemd-run')) {
    return {
      command: 'systemd-run',
      args: ['--user', '--collect', '--quiet', `--unit=remind-resume-${randomUUID().slice(0, 8)}`,
        '--description=remind: resume a reminder', `--working-directory=${cwd}`, '--', ...term],
      cwd,
      detached: false,
    };
  }
  return { command: term[0]!, args: term.slice(1), cwd, detached: true };
}

export function runLaunch(l: Launch): { ok: true } | { ok: false; error: string } {
  if (l.detached) {
    try {
      const child = spawn(l.command, l.args, { cwd: l.cwd, detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', () => {});
      child.unref();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  const r = spawnSync(l.command, l.args, { cwd: l.cwd, encoding: 'utf8', timeout: 20_000 });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: `${l.command} exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 300)}` };
  return { ok: true };
}
