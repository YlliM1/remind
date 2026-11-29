import os from 'node:os';
import path from 'node:path';
export function currentOS() {
    const p = process.env.REMIND_PLATFORM ?? process.platform;
    return p === 'darwin' || p === 'win32' ? p : 'linux';
}
const home = () => os.homedir();
function localAppData() {
    return process.env.LOCALAPPDATA || path.join(home(), 'AppData', 'Local');
}
export function dataDir() {
    if (process.env.REMIND_DATA_DIR)
        return process.env.REMIND_DATA_DIR;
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
export function dbPath() {
    return process.env.REMIND_DB || path.join(dataDir(), 'remind.db');
}
export function configHome() {
    const x = process.env.XDG_CONFIG_HOME;
    return x && path.isAbsolute(x) ? x : path.join(home(), '.config');
}
/** Scratch space for in-flight notifications (Linux button waiters). */
export function runtimeDir() {
    if (currentOS() === 'linux') {
        const base = process.env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : os.tmpdir());
        return path.join(base, 'remind');
    }
    return path.join(dataDir(), 'run');
}
/** Stable copy of the program that the timer and the `remind` command run. */
export function libDir() {
    if (process.env.REMIND_LIB_DIR)
        return process.env.REMIND_LIB_DIR;
    return currentOS() === 'linux' ? path.join(home(), '.local', 'lib', 'remind') : path.join(dataDir(), 'app');
}
export function binDir() {
    return currentOS() === 'win32' ? path.join(dataDir(), 'bin') : path.join(home(), '.local', 'bin');
}
export function binPath() {
    return path.join(binDir(), currentOS() === 'win32' ? 'remind.cmd' : 'remind');
}
export function systemdUserDir() {
    return path.join(configHome(), 'systemd', 'user');
}
export function launchAgentPath() {
    return path.join(home(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}
export const TIMER_UNIT = 'remind-tick.timer';
export const SERVICE_UNIT = 'remind-tick.service';
export const LAUNCHD_LABEL = 'com.remind.tick';
export const WINDOWS_TASK = 'remind-tick';
