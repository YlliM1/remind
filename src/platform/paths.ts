import os from 'node:os';
import path from 'node:path';

/**
 * Where things live, per OS:
 *   Linux:   data  $XDG_DATA_HOME/remind (~/.local/share/remind)   lib ~/.local/lib/remind   bin ~/.local/bin
 *   macOS:   data  ~/Library/Application Support/remind            lib <data>/app            bin ~/.local/bin
 *   Windows: data  %LOCALAPPDATA%\remind                           lib <data>\app            bin <data>\bin
 * REMIND_DATA_DIR / REMIND_DB / REMIND_LIB_DIR override.
 */
export type OS = 'linux' | 'darwin' | 'win32';

export function currentOS(): OS {
  const p = (process.env.REMIND_PLATFORM as OS | undefined) ?? process.platform;
  return p === 'darwin' || p === 'win32' ? p : 'linux';
}

const home = () => os.homedir();

function localAppData(): string {
  return process.env.LOCALAPPDATA || path.join(home(), 'AppData', 'Local');
}

export function dataDir(): string {
  if (process.env.REMIND_DATA_DIR) return process.env.REMIND_DATA_DIR;
  switch (currentOS()) {
    case 'darwin':
      return path.join(home(), 'Library', 'Application Support', 'remind');
    case 'win32':
      return path.join(localAppData(), 'remind');
    default: {
      const xdg = process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME)
        ? process.env.XDG_DATA_HOME
        : path.join(home(), '.local', 'share');
      return path.join(xdg, 'remind');
    }
  }
}

export function dbPath(): string {
  return process.env.REMIND_DB || path.join(dataDir(), 'remind.db');
}

export function configHome(): string {
  const x = process.env.XDG_CONFIG_HOME;
  return x && path.isAbsolute(x) ? x : path.join(home(), '.config');
}

/** Scratch space for in-flight notifications (Linux button waiters). */
export function runtimeDir(): string {
  if (currentOS() === 'linux') {
    const base = process.env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : os.tmpdir());
    return path.join(base, 'remind');
  }
  return path.join(dataDir(), 'run');
}

/** Stable copy of the program that the timer and the `remind` command run. */
export function libDir(): string {
  if (process.env.REMIND_LIB_DIR) return process.env.REMIND_LIB_DIR;
  return currentOS() === 'linux' ? path.join(home(), '.local', 'lib', 'remind') : path.join(dataDir(), 'app');
}

export function binDir(): string {
  return currentOS() === 'win32' ? path.join(dataDir(), 'bin') : path.join(home(), '.local', 'bin');
}

export function binPath(): string {
  return path.join(binDir(), currentOS() === 'win32' ? 'remind.cmd' : 'remind');
}

export function systemdUserDir(): string {
  return path.join(configHome(), 'systemd', 'user');
}

export function launchAgentPath(): string {
  return path.join(home(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}

export const TIMER_UNIT = 'remind-tick.timer';
export const SERVICE_UNIT = 'remind-tick.service';
export const LAUNCHD_LABEL = 'com.remind.tick';
export const WINDOWS_TASK = 'remind-tick';
