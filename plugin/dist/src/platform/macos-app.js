import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './paths.js';
/**
 * Remind.app: remind's own macOS notifier (native/macos/RemindNotifier.swift).
 *
 * Notifications sent with osascript belong to Script Editor, and recent macOS only asks to
 * allow those after Script Editor itself has been opened. With its own small app, macOS asks
 * once to allow "remind", and the notifications get Resume / Done / Snooze buttons.
 * Setup compiles it on the Mac (Xcode Command Line Tools) and ad-hoc signs it; without the
 * tools, remind keeps using osascript. REMIND_MAC_APP=0 turns the app off.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const MAC_APP_SOURCE = path.join(ROOT, 'native', 'macos', 'RemindNotifier.swift');
/** 1024×1024 icon; without one, notifications show macOS's blank placeholder icon. */
export const MAC_APP_ICON = path.join(ROOT, 'native', 'macos', 'AppIcon.png');
export const MAC_APP_BUNDLE_ID = 'com.remind.notifier';
const EXECUTABLE = 'remind-notifier';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
export function macAppDir() {
    return path.join(dataDir(), 'Remind.app');
}
export function macAppBinary() {
    return path.join(macAppDir(), 'Contents', 'MacOS', EXECUTABLE);
}
export function macAppEnabled(env = process.env) {
    return env.REMIND_MAC_APP !== '0';
}
/** The app is built and turned on (decides whether macOS notifications have buttons). */
export function macAppInstalled(env = process.env) {
    return macAppEnabled(env) && fs.existsSync(macAppBinary());
}
export function infoPlist() {
    const entries = [
        ['CFBundleIdentifier', `<string>${MAC_APP_BUNDLE_ID}</string>`],
        ['CFBundleName', '<string>remind</string>'],
        ['CFBundleDisplayName', '<string>remind</string>'],
        ['CFBundleExecutable', `<string>${EXECUTABLE}</string>`],
        ['CFBundlePackageType', '<string>APPL</string>'],
        ['CFBundleIconFile', '<string>AppIcon</string>'],
        ['CFBundleShortVersionString', '<string>1.0</string>'],
        ['CFBundleVersion', '<string>1</string>'],
        ['LSMinimumSystemVersion', '<string>11.0</string>'],
        // Background app: no Dock icon, no menu bar.
        ['LSUIElement', '<true/>'],
        // Reminders stay on screen until dismissed (users can switch to banners in System Settings).
        ['NSUserNotificationAlertStyle', '<string>alert</string>'],
    ];
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
        '<plist version="1.0">\n<dict>\n' +
        entries.map(([k, v]) => `  <key>${k}</key>\n  ${v}\n`).join('') +
        '</dict>\n</plist>\n';
}
/** Hash of what goes into the app; a different hash means it must be rebuilt. */
export function macAppSourceHash() {
    return createHash('sha256').update(fs.readFileSync(MAC_APP_SOURCE)).update('\0').update(infoPlist())
        .update('\0').update(fs.readFileSync(MAC_APP_ICON)).digest('hex').slice(0, 16);
}
/** Turn AppIcon.png into Resources/AppIcon.icns with macOS's own sips and iconutil. */
function buildIcon(resources) {
    const iconset = path.join(resources, 'AppIcon.iconset');
    fs.mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
        for (const [scale, suffix] of [[1, ''], [2, '@2x']]) {
            const px = String(size * scale);
            const r = spawnSync('sips', ['-z', px, px, MAC_APP_ICON, '--out', path.join(iconset, `icon_${size}x${size}${suffix}.png`)], { encoding: 'utf8', timeout: 30_000 });
            if (r.status !== 0)
                throw new Error(`could not size the Remind.app icon: ${(r.stderr || String(r.error ?? '')).trim().slice(0, 300)}`);
        }
    }
    const r = spawnSync('iconutil', ['-c', 'icns', '-o', path.join(resources, 'AppIcon.icns'), iconset], { encoding: 'utf8', timeout: 30_000 });
    fs.rmSync(iconset, { recursive: true, force: true });
    if (r.status !== 0)
        throw new Error(`could not build the Remind.app icon: ${(r.stderr || String(r.error ?? '')).trim().slice(0, 300)}`);
}
/** Permission state as macOS reports it to the app; null if the app is missing or broken. */
export function macAppStatus() {
    if (!macAppInstalled())
        return null;
    const r = spawnSync(macAppBinary(), ['status'], { encoding: 'utf8', timeout: 15_000 });
    if (r.status !== 0)
        return null;
    try {
        return JSON.parse(r.stdout);
    }
    catch {
        return null;
    }
}
function swiftCompiler() {
    // `xcode-select -p` first: on a Mac without the tools, running xcrun pops up an install dialog.
    if (spawnSync('xcode-select', ['-p'], { encoding: 'utf8', timeout: 10_000 }).status !== 0)
        return null;
    const r = spawnSync('xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 20_000 });
    return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NO_TOOLS = 'notifications use Script Editor (macOS asks to allow them only after Script Editor has been opened once). ' +
    'For remind\'s own notifications with buttons, install the Xcode Command Line Tools (xcode-select --install) and run remind setup again';
/** Build (if needed), sign and register Remind.app, then trigger the one-time Allow prompt. */
export function installMacApp() {
    if (process.platform !== 'darwin' || !macAppEnabled())
        return {};
    const dir = macAppDir();
    const hashFile = path.join(dir, 'Contents', 'Resources', 'source-hash');
    const hash = macAppSourceHash();
    let current = '';
    try {
        current = fs.readFileSync(hashFile, 'utf8').trim();
    }
    catch { /* not built */ }
    if (current !== hash || !fs.existsSync(macAppBinary())) {
        const swiftc = swiftCompiler();
        if (!swiftc)
            return { warning: NO_TOOLS };
        const stage = `${dir}.new-${process.pid}`;
        fs.rmSync(stage, { recursive: true, force: true });
        try {
            fs.mkdirSync(path.join(stage, 'Contents', 'MacOS'), { recursive: true });
            fs.mkdirSync(path.join(stage, 'Contents', 'Resources'), { recursive: true });
            fs.writeFileSync(path.join(stage, 'Contents', 'Info.plist'), infoPlist());
            const bin = path.join(stage, 'Contents', 'MacOS', EXECUTABLE);
            const build = spawnSync('xcrun', ['swiftc', '-O', '-swift-version', '5', '-o', bin, MAC_APP_SOURCE,
                '-framework', 'AppKit', '-framework', 'UserNotifications'], { encoding: 'utf8', timeout: 300_000 });
            if (build.status !== 0) {
                throw new Error(`could not build Remind.app: ${(build.stderr || String(build.error ?? '')).trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
            }
            // Everything inside the bundle must be in place before signing, or the seal breaks.
            buildIcon(path.join(stage, 'Contents', 'Resources'));
            fs.writeFileSync(path.join(stage, 'Contents', 'Resources', 'source-hash'), hash + '\n');
            const sign = spawnSync('codesign', ['--force', '--sign', '-', '--identifier', MAC_APP_BUNDLE_ID, stage], { encoding: 'utf8', timeout: 60_000 });
            if (sign.status !== 0)
                throw new Error(`could not sign Remind.app: ${(sign.stderr ?? '').trim().slice(0, 300)}`);
            fs.rmSync(dir, { recursive: true, force: true });
            fs.renameSync(stage, dir);
        }
        catch (e) {
            fs.rmSync(stage, { recursive: true, force: true });
            const old = fs.existsSync(macAppBinary()) ? ' (kept the previous Remind.app)' : `; ${NO_TOOLS.split(';')[0]}`;
            return { warning: `${e.message}${old}` };
        }
        // Let macOS know the app exists, so it can launch it when a button is clicked.
        spawnSync(LSREGISTER, ['-f', dir], { timeout: 30_000 });
    }
    const st = macAppStatus();
    if (!st)
        return { warning: `${dir} was built but does not run; notifications fall back to Script Editor` };
    if (st.authorization === 'not-determined') {
        // Shows macOS's "remind would like to send notifications" prompt now, without blocking setup.
        const child = spawn(macAppBinary(), ['authorize'], { detached: true, stdio: 'ignore' });
        child.unref();
        return { step: `notifications → Remind.app — macOS now asks to allow notifications from "remind": click Allow` };
    }
    if (st.authorization === 'denied') {
        return {
            step: 'notifications → Remind.app',
            warning: 'notifications from "remind" are turned off: System Settings → Notifications → remind → Allow Notifications',
        };
    }
    return { step: 'notifications → Remind.app (allowed, with Resume / Done / Snooze buttons)' };
}
export function uninstallMacApp() {
    const dir = macAppDir();
    if (!fs.existsSync(path.join(dir, 'Contents', 'Resources', 'source-hash')))
        return null;
    if (process.platform === 'darwin')
        spawnSync(LSREGISTER, ['-u', dir], { timeout: 30_000 });
    fs.rmSync(dir, { recursive: true, force: true });
    return dir;
}
