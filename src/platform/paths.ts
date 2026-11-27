import os from 'node:os';
import path from 'node:path';

const home = () => os.homedir();

export function dataDir(): string {
  if (process.env.REMIND_DATA_DIR) return process.env.REMIND_DATA_DIR;
  const xdg = process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME)
    ? process.env.XDG_DATA_HOME
    : path.join(home(), '.local', 'share');
  return path.join(xdg, 'remind');
}

export function dbPath(): string {
  return process.env.REMIND_DB || path.join(dataDir(), 'remind.db');
}

export function configHome(): string {
  const x = process.env.XDG_CONFIG_HOME;
  return x && path.isAbsolute(x) ? x : path.join(home(), '.config');
}

export function runtimeDir(): string {
  const base = process.env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : os.tmpdir());
  return path.join(base, 'remind');
}

export function libDir(): string {
  return process.env.REMIND_LIB_DIR || path.join(home(), '.local', 'lib', 'remind');
}

export function binPath(): string {
  return path.join(home(), '.local', 'bin', 'remind');
}

export function systemdUserDir(): string {
  return path.join(configHome(), 'systemd', 'user');
}

export const TIMER_UNIT = 'remind-tick.timer';
export const SERVICE_UNIT = 'remind-tick.service';
