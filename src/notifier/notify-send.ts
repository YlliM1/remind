import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { runtimeDir } from '../platform/paths.js';
import { hasCommand } from '../platform/exec.js';
import type { Availability, Notification, Notifier, SendResult } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WAITER_PATH = path.resolve(here, '../../../libexec/remind-notify-waiter.sh');
export const CLI_PATH = path.resolve(here, '../cli/main.js');

const ACCEPT_TIMEOUT_MS = 15_000;
/**
 * How long a notification's buttons keep working. The waiting notify-send process holds the
 * notification text in its arguments (visible to other local users in the process list), so
 * keep this bounded.
 */
const WAITER_MAX_LIFETIME = '6h';

export interface NotifySendOptions {
  /** Command to run instead of notify-send (tests, failure simulation). */
  cmd?: string;
  /** Use a detached waiter so action buttons work. */
  actions?: boolean;
  /** Probe org.freedesktop.Notifications before sending. */
  sessionCheck?: boolean;
  appName?: string;
}

export function optionsFromEnv(env = process.env): NotifySendOptions {
  return {
    cmd: env.REMIND_NOTIFY_CMD || 'notify-send',
    actions: env.REMIND_ACTIONS !== '0',
    sessionCheck: env.REMIND_SESSION_CHECK !== '0',
  };
}

/** Make sure child processes can reach the session bus even if the unit environment lacks it. */
export function ensureSessionEnv(env = process.env): void {
  if (!env.XDG_RUNTIME_DIR && process.getuid) env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
  if (!env.DBUS_SESSION_BUS_ADDRESS && env.XDG_RUNTIME_DIR) {
    const bus = path.join(env.XDG_RUNTIME_DIR, 'bus');
    if (fs.existsSync(bus)) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`;
  }
}

function escapeMarkup(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}


export class NotifySendNotifier implements Notifier {
  readonly name = 'notify-send';
  private readonly cmd: string;
  private readonly useActions: boolean;
  private readonly sessionCheck: boolean;
  private readonly appName: string;

  constructor(opts: NotifySendOptions = {}) {
    this.cmd = opts.cmd ?? 'notify-send';
    this.useActions = (opts.actions ?? true) && fs.existsSync(WAITER_PATH) && hasCommand('systemd-run');
    this.sessionCheck = opts.sessionCheck ?? true;
    this.appName = opts.appName ?? 'remind';
    ensureSessionEnv();
  }

  async available(): Promise<Availability> {
    if (!hasCommand(this.cmd)) return { ok: false, detail: `${this.cmd} not found in PATH` };
    if (!this.sessionCheck) return { ok: true, detail: 'session check disabled' };
    if (!process.env.DBUS_SESSION_BUS_ADDRESS) return { ok: false, detail: 'no DBUS_SESSION_BUS_ADDRESS and no $XDG_RUNTIME_DIR/bus' };
    const probes: [string, string[]][] = [
      ['gdbus', ['call', '--session', '--timeout', '3', '--dest', 'org.freedesktop.Notifications',
        '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.GetServerInformation']],
      ['busctl', ['--user', '--timeout=3', 'call', 'org.freedesktop.Notifications', '/org/freedesktop/Notifications',
        'org.freedesktop.Notifications', 'GetServerInformation']],
    ];
    for (const [bin, args] of probes) {
      const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 5000 });
      if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      if (r.status === 0) return { ok: true, detail: `notification server: ${r.stdout.trim()}` };
      return { ok: false, detail: `notification server not reachable: ${(r.stderr || String(r.error ?? '')).trim().slice(0, 200)}` };
    }
    return { ok: true, detail: 'no gdbus/busctl to probe; assuming bus is usable' };
  }

  private baseArgs(n: Notification, withActions: boolean): string[] {
    const args = ['-a', this.appName, '-u', n.urgency, '-p'];
    if (n.transient) args.push('-t', '5000', '-h', 'int:transient:1');
    else if (n.expireMs && n.urgency !== 'critical') args.push('-t', String(n.expireMs));
    if (withActions) for (const a of n.actions) args.push('-A', `${a.id}=${a.label}`);
    args.push(escapeMarkup(n.summary), escapeMarkup(n.body));
    return args;
  }

  async send(n: Notification): Promise<SendResult> {
    if (this.useActions && n.actions.length) {
      const viaWaiter = await this.sendWithWaiter(n);
      if (viaWaiter) return viaWaiter;
      // systemd-run itself failed: fall back to a plain notification without buttons.
    }
    return this.sendDirect(n);
  }

  private sendDirect(n: Notification): SendResult {
    const r = spawnSync(this.cmd, this.baseArgs(n, false), { encoding: 'utf8', timeout: ACCEPT_TIMEOUT_MS });
    if (r.error) return { ok: false, error: `${this.cmd}: ${r.error.message}` };
    const id = (r.stdout ?? '').split('\n')[0]!.trim();
    if (r.status !== 0) return { ok: false, error: `${this.cmd} exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 300)}` };
    if (!/^\d+$/.test(id)) return { ok: false, error: `${this.cmd} did not return a notification id` };
    return { ok: true, id };
  }

  /** Returns null if the waiter unit could not be started at all. */
  private async sendWithWaiter(n: Notification): Promise<SendResult | null> {
    const dir = path.join(runtimeDir(), 'notify');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const token = randomUUID();
    const outbase = path.join(dir, token);
    const unit = `remind-notify-${n.taskIds[0]}-${token.slice(0, 8)}`;
    const setenv: string[] = [];
    for (const k of ['REMIND_DB', 'REMIND_DATA_DIR', 'TZ', 'DBUS_SESSION_BUS_ADDRESS']) {
      const v = process.env[k];
      if (v) setenv.push(`--setenv=${k}=${v}`);
    }
    const r = spawnSync(
      'systemd-run',
      ['--user', '--collect', '--quiet', `--unit=${unit}`,
        // A neutral description: otherwise systemd logs the full command line (the reminder text) to the journal.
        `--description=remind notification #${n.taskIds.join(' #')}`,
        '-p', `RuntimeMaxSec=${WAITER_MAX_LIFETIME}`, '-p', 'MemoryMax=64M',
        ...setenv, 'bash', WAITER_PATH, outbase, n.taskIds.join(","), process.env.REMIND_NODE_BIN || process.execPath, CLI_PATH, '--',
        this.cmd, ...this.baseArgs(n, true)],
      { encoding: 'utf8', timeout: 10_000 },
    );
    if (r.status !== 0) return null;

    const deadline = Date.now() + ACCEPT_TIMEOUT_MS;
    try {
      while (Date.now() < deadline) {
        if (fs.existsSync(`${outbase}.id`)) {
          return { ok: true, id: fs.readFileSync(`${outbase}.id`, 'utf8').trim() };
        }
        if (fs.existsSync(`${outbase}.fail`)) {
          return { ok: false, error: fs.readFileSync(`${outbase}.fail`, 'utf8').trim() || 'notifier failed' };
        }
        await sleep(50);
      }
      // Never confirmed: stop the waiter so a late notification can't appear after we record a failure.
      spawnSync('systemctl', ['--user', 'stop', `${unit}.service`], { timeout: 5000 });
      return { ok: false, error: 'timed out waiting for the notification server to accept the notification' };
    } finally {
      for (const ext of ['.id', '.fail', '.id.tmp', '.fail.tmp']) fs.rmSync(`${outbase}${ext}`, { force: true });
    }
  }
}
