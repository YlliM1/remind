import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasCommand } from '../platform/exec.js';
import { macAppBinary, macAppInstalled, macAppStatus } from '../platform/macos-app.js';
const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../cli/main.js');
/** Long enough for the very first notification, which waits for the user to click Allow. */
const APP_SEND_TIMEOUT_MS = 90_000;
/** What Remind.app's `send` command reads on stdin. */
export function appPayload(n, env = process.env) {
    const [subtitle = '', ...rest] = n.body.split('\n');
    const keep = {};
    for (const k of ['REMIND_DB', 'REMIND_DATA_DIR', 'TZ'])
        if (env[k])
            keep[k] = env[k];
    return {
        title: n.summary,
        subtitle,
        body: rest.join('\n'),
        sound: !n.transient,
        actions: n.actions,
        ids: n.taskIds,
        // Button clicks run `<node> <cli> done|snooze|resume <ids>`.
        node: env.REMIND_NODE_BIN || process.execPath,
        cli: CLI_PATH,
        env: keep,
    };
}
/**
 * macOS Notification Center. Uses remind's own Remind.app when setup could build it (an
 * Allow prompt for "remind", and Resume / Done / Snooze buttons); otherwise osascript, whose
 * notifications belong to Script Editor and have no buttons.
 */
export class MacNotifier {
    name = 'macos';
    async available() {
        if (macAppInstalled()) {
            const st = macAppStatus();
            if (st?.authorization === 'denied') {
                return { ok: false, detail: 'notifications from "remind" are turned off — System Settings → Notifications → remind → Allow Notifications' };
            }
            if (st?.authorization === 'not-determined')
                return { ok: true, detail: 'Remind.app — macOS asks to allow notifications on the first one' };
            if (st)
                return { ok: true, detail: `Remind.app — notifications allowed (${st.alert_style}), with buttons` };
            // App broken: fall through to osascript.
        }
        if (!hasCommand('osascript'))
            return { ok: false, detail: 'osascript not found' };
        return {
            ok: true,
            detail: 'Script Editor (osascript), no buttons — for remind\'s own notifications with buttons, install the Xcode Command Line Tools (xcode-select --install) and run: remind setup',
        };
    }
    async send(n) {
        if (macAppInstalled()) {
            const r = spawnSync(macAppBinary(), ['send'], { input: JSON.stringify(appPayload(n)), encoding: 'utf8', timeout: APP_SEND_TIMEOUT_MS });
            if (r.status === 0 && r.stdout.trim())
                return { ok: true, id: r.stdout.trim().split('\n')[0] };
            const err = (r.stderr ?? '').trim().replace(/^remind-notifier: /, '').slice(0, 300);
            // The app ran and refused (e.g. not allowed): report it; Script Editor would not help.
            if (r.status !== null && r.status !== 0 && !r.error)
                return { ok: false, error: `Remind.app: ${err || `exited ${r.status}`}` };
            // The app could not run at all (missing, crashed, timed out): fall back to osascript.
        }
        return sendViaOsascript(n);
    }
}
/** Values are passed as argv, never interpolated into AppleScript source. */
function sendViaOsascript(n) {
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
    if (r.error)
        return { ok: false, error: `osascript: ${r.error.message}` };
    if (r.status !== 0)
        return { ok: false, error: `osascript exited ${r.status}: ${(r.stderr ?? '').trim().slice(0, 300)}` };
    return { ok: true, id: `macos-${Date.now()}` };
}
