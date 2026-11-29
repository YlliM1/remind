import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  currentOS, dataDir, launchAgentPath, LAUNCHD_LABEL, SERVICE_UNIT, systemdUserDir, TIMER_UNIT, WINDOWS_TASK,
} from './paths.js';
import { systemdEnvValue, systemdExecArg, vbsEscape, xmlEscape } from './quote.js';

/** Runs `remind tick` every minute while the user is logged in. One implementation per OS. */
export interface Scheduler {
  readonly name: string;
  install(cmd: TickCommand): void;
  uninstall(): void;
  status(): { installed: boolean; active: boolean; detail: string };
}

export interface TickCommand {
  node: string; // absolute path to node
  cli: string; // absolute path to dist/src/cli/main.js in the stable lib dir
}

function run(cmd: string, args: string[], timeout = 15_000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(), error: r.error };
}

function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, content);
  fs.renameSync(`${file}.tmp`, file);
}

// ---------------------------------------------------------------- Linux: systemd --user

export function systemdServiceUnit({ node, cli }: TickCommand): string {
  return `# Installed by remind setup — regenerated on every setup; do not edit.
[Unit]
Description=remind: deliver due reminders
After=graphical-session.target

[Service]
Type=oneshot
ExecStart=${systemdExecArg(node)} --disable-warning=ExperimentalWarning ${systemdExecArg(cli)} tick --quiet
Environment="REMIND_NODE_BIN=${systemdEnvValue(node)}"
# The session bus is found from %t/bus in code if the environment lacks it.
Nice=10
IOSchedulingClass=idle
MemoryMax=256M
TimeoutStartSec=120
`;
}

export function systemdTimerUnit(): string {
  return `# Installed by remind setup — regenerated on every setup; do not edit.
[Unit]
Description=remind: check for due reminders every minute

[Timer]
OnCalendar=minutely
Persistent=true
AccuracySec=10s
Unit=${SERVICE_UNIT}

[Install]
WantedBy=timers.target
`;
}

export const systemdScheduler: Scheduler = {
  name: "systemd user timer",
  install(cmd) {
    const dir = systemdUserDir();
    writeAtomic(path.join(dir, SERVICE_UNIT), systemdServiceUnit(cmd));
    writeAtomic(path.join(dir, TIMER_UNIT), systemdTimerUnit());
    const reload = run('systemctl', ['--user', 'daemon-reload']);
    if (!reload.ok) throw new Error(`systemctl --user daemon-reload failed: ${reload.out}`);
    const enable = run('systemctl', ['--user', 'enable', '--now', TIMER_UNIT]);
    if (!enable.ok) throw new Error(`systemctl --user enable --now ${TIMER_UNIT} failed: ${enable.out}`);
  },
  uninstall() {
    run('systemctl', ['--user', 'disable', '--now', TIMER_UNIT]);
    run('systemctl', ['--user', 'stop', SERVICE_UNIT]);
    run('systemctl', ['--user', 'stop', 'remind-notify-*.service']);
    for (const u of [SERVICE_UNIT, TIMER_UNIT]) fs.rmSync(path.join(systemdUserDir(), u), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
    run('systemctl', ['--user', 'reset-failed', 'remind-*']);
  },
  status() {
    const installed = fs.existsSync(path.join(systemdUserDir(), TIMER_UNIT));
    const enabled = run('systemctl', ['--user', 'is-enabled', TIMER_UNIT]).out;
    const active = run('systemctl', ['--user', 'is-active', TIMER_UNIT]).out;
    const next = run('systemctl', ['--user', 'show', TIMER_UNIT, '-pNextElapseUSecRealtime', '--value']).out;
    const ok = enabled === 'enabled' && active === 'active';
    return {
      installed,
      active: ok,
      detail: ok ? `${TIMER_UNIT} enabled and active; next ${next || '?'}` : `${TIMER_UNIT}: is-enabled=${enabled || '?'}, is-active=${active || '?'}`,
    };
  },
};

// ---------------------------------------------------------------- macOS: launchd agent

const xml = xmlEscape;
const guiDomain = () => `gui/${process.getuid ? process.getuid() : 501}`;

export function launchdPlist({ node, cli }: TickCommand, log: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Installed by remind setup — regenerated on every setup; do not edit. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>${xml(cli)}</string>
    <string>tick</string>
    <string>--quiet</string>
  </array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>EnvironmentVariables</key>
  <dict><key>REMIND_NODE_BIN</key><string>${xml(node)}</string></dict>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export const launchdScheduler: Scheduler = {
  name: "launchd agent",
  install(cmd) {
    const plist = launchAgentPath();
    const log = path.join(dataDir(), "tick.log");
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    writeAtomic(plist, launchdPlist(cmd, log));
    run('launchctl', ['bootout', `${guiDomain()}/${LAUNCHD_LABEL}`]); // ignore "not loaded"
    const r = run('launchctl', ['bootstrap', guiDomain(), plist]);
    if (!r.ok) throw new Error(`launchctl bootstrap failed: ${r.out}`);
  },
  uninstall() {
    run('launchctl', ['bootout', `${guiDomain()}/${LAUNCHD_LABEL}`]);
    fs.rmSync(launchAgentPath(), { force: true });
  },
  status() {
    const installed = fs.existsSync(launchAgentPath());
    const r = run('launchctl', ['print', `${guiDomain()}/${LAUNCHD_LABEL}`]);
    return {
      installed,
      active: r.ok,
      detail: r.ok ? `${LAUNCHD_LABEL} loaded (every 60 s)` : `${LAUNCHD_LABEL} not loaded${installed ? '' : ' (no plist)'}`,
    };
  },
};

// ---------------------------------------------------------------- Windows: Task Scheduler

/** A .vbs launcher runs node hidden, so no console window flashes every minute. */
function vbsPath(): string {
  return path.join(dataDir(), 'remind-tick.vbs');
}

export function windowsVbs({ node, cli }: TickCommand): string {
  const q = (s: string) => `""${vbsEscape(s)}""`; // VBScript: "" inside a string literal is one "
  return [
      "' Installed by remind setup — regenerated on every setup; do not edit.",
      'Set sh = CreateObject("WScript.Shell")',
      `sh.Environment("PROCESS")("REMIND_NODE_BIN") = "${vbsEscape(node)}"`,
      `sh.Run "${q(node)} --disable-warning=ExperimentalWarning ${q(cli)} tick --quiet", 0, False`,
      '',
    ].join('\r\n');
}

export const windowsScheduler: Scheduler = {
  name: "Windows Task Scheduler",
  install(cmd) {
    writeAtomic(vbsPath(), windowsVbs(cmd));
    const r = run('schtasks', [
      '/Create', '/F', '/TN', WINDOWS_TASK, '/SC', 'MINUTE', '/MO', '1',
      '/TR', `wscript.exe //B //Nologo "${vbsPath()}"`,
    ]);
    if (!r.ok) throw new Error(`schtasks /Create failed: ${r.out}`);
  },
  uninstall() {
    run('schtasks', ['/Delete', '/F', '/TN', WINDOWS_TASK]);
    fs.rmSync(vbsPath(), { force: true });
  },
  status() {
    const r = run('schtasks', ['/Query', '/TN', WINDOWS_TASK, '/FO', 'LIST']);
    const state = /Status:\s*(.+)/i.exec(r.out)?.[1]?.trim() ?? '';
    const active = r.ok && !/disabled/i.test(state);
    return {
      installed: r.ok,
      active,
      detail: r.ok ? `task "${WINDOWS_TASK}" ${state || 'registered'} (every minute)` : `task "${WINDOWS_TASK}" not found`,
    };
  },
};

/** Test-only: REMIND_SCHEDULER=none records nothing and touches no system service. */
export const noopScheduler: Scheduler = {
  name: "no-op scheduler (REMIND_SCHEDULER=none)",
  install() {},
  uninstall() {},
  status() { return { installed: true, active: true, detail: "disabled for tests" }; },
};

export function schedulerForOS(): Scheduler {
  if (process.env.REMIND_SCHEDULER === "none") return noopScheduler;
  switch (currentOS()) {
    case 'darwin': return launchdScheduler;
    case 'win32': return windowsScheduler;
    default: return systemdScheduler;
  }
}
