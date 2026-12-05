import { macAppInstalled } from '../platform/macos-app.js';
import { currentOS } from '../platform/paths.js';
import { MacNotifier } from './macos.js';
import { NotifySendNotifier, optionsFromEnv } from './notify-send.js';
import { WindowsNotifier } from './windows.js';
/** The notifier for this OS. REMIND_NOTIFY_CMD forces a notify-send-compatible command (tests). */
export function createNotifier(env = process.env, opts = {}) {
    if (env.REMIND_NOTIFY_CMD)
        return new NotifySendNotifier({ ...optionsFromEnv(env), ...opts });
    switch (currentOS()) {
        case 'darwin':
            return new MacNotifier();
        case 'win32':
            return new WindowsNotifier();
        default:
            return new NotifySendNotifier({ ...optionsFromEnv(env), ...opts });
    }
}
/** Whether notifications on this machine get clickable Done/Snooze buttons. */
export function supportsButtons() {
    const os = currentOS();
    return os === 'linux' || (os === 'darwin' && macAppInstalled());
}
