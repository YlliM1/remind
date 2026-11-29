import { spawnSync } from 'node:child_process';
import { hasCommand } from '../platform/exec.js';
import type { Availability, Notification, Notifier, SendResult } from './types.js';

/**
 * macOS Notification Center via osascript (built in, no extra install).
 * Values are passed as argv, never interpolated into AppleScript source.
 * No action buttons: osascript notifications cannot carry them.
 */
export class MacNotifier implements Notifier {
  readonly name = 'macos';

  async available(): Promise<Availability> {
    if (!hasCommand('osascript')) return { ok: false, detail: 'osascript not found' };
    return { ok: true, detail: 'macOS Notification Center (osascript)' };
  }

  async send(n: Notification): Promise<SendResult> {
    const [subtitle = '', ...rest] = n.body.split('\n');
    const script = [
      'on run argv',
      n.urgency === 'critical'
        ? 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv) sound name "Glass"'
        : 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)',
      'end run',
    ];
    const args = script.flatMap((line) => ['-e', line]);
    const r = spawnSync('osascript', [...args, n.summary, rest.join('\n'), subtitle], { encoding: 'utf8', timeout: 15_000 });
    if (r.error) return { ok: false, error: `osascript: ${r.error.message}` };
    if (r.status !== 0) return { ok: false, error: `osascript exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 300)}` };
    return { ok: true, id: `macos-${Date.now()}` };
  }
}
