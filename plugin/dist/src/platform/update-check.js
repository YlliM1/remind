import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir } from './paths.js';
import { PACKAGE_ROOT } from './setup.js';
const DAY_MS = 24 * 3600_000;
function home() { return os.homedir(); }
function claudeHome() { return process.env.CLAUDE_CONFIG_DIR || path.join(home(), '.claude'); }
function codexHome() { return process.env.CODEX_HOME || path.join(home(), '.codex'); }
function real(p) {
    try {
        return fs.realpathSync.native(p);
    }
    catch {
        return path.resolve(p);
    }
}
function inside(child, parent) {
    // Compare real paths: on macOS /var is a symlink to /private/var, and Node reports
    // the running file by its real path.
    const rel = path.relative(real(parent), real(child));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
/** Which assistant installed the plugin we are running from (null outside a plugin). */
export function pluginAssistant(root = PACKAGE_ROOT) {
    if (inside(root, path.join(claudeHome(), 'plugins', 'cache')))
        return 'claude';
    if (inside(root, path.join(codexHome(), 'plugins', 'cache')))
        return 'codex';
    return null;
}
/** Release number of the running plugin (plugin/.release; only ever increases). */
export function installedRelease(root = PACKAGE_ROOT) {
    try {
        const n = Number(fs.readFileSync(path.join(root, ".release"), "utf8").trim());
        return Number.isFinite(n) && n > 0 ? n : null;
    }
    catch {
        return null;
    }
}
function git(args, timeout = 15_000) {
    const r = spawnSync('git', args, {
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        // Never prompt for credentials in a background check.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' },
        stdio: ['ignore', 'pipe', 'ignore'],
    });
    return r.status === 0 ? (r.stdout ?? '').trim() : null;
}
/** The GitHub URL the assistant's own marketplace copy came from. */
export function marketplaceUrl(assistant) {
    const clone = assistant === 'claude'
        ? path.join(claudeHome(), 'plugins', 'marketplaces', 'remind')
        : path.join(codexHome(), '.tmp', 'marketplaces', 'remind');
    return fs.existsSync(clone) ? git(['-C', clone, 'remote', 'get-url', 'origin'], 5000) : null;
}
/** plugin/.release of the latest commit at `url`, or null if it can't be read. */
export function fetchLatestRelease(url, repoDir = path.join(dataDir(), "update-check.git")) {
    if (!fs.existsSync(path.join(repoDir, 'HEAD'))) {
        fs.mkdirSync(repoDir, { recursive: true, mode: 0o700 });
        if (git(['init', '--bare', '-q', repoDir]) === null)
            return null;
    }
    if (git(['-C', repoDir, 'fetch', '-q', '--depth', '1', '--filter=blob:none', '--no-tags', url, 'HEAD']) === null)
        return null;
    const raw = git(["-C", repoDir, "cat-file", "-p", "FETCH_HEAD:plugin/.release"]);
    const n = Number(raw);
    return raw && Number.isFinite(n) && n > 0 ? n : null;
}
/** Returns the hint to print, or null. Fetches at most once a day; failures are silent. */
export function checkForUpdate(assistant, installed, deps) {
    let cache = null;
    try {
        cache = JSON.parse(fs.readFileSync(deps.cacheFile, 'utf8'));
    }
    catch {
        cache = null;
    }
    const fresh = cache && deps.now.getTime() - new Date(cache.checked_at).getTime() < DAY_MS;
    let latest = fresh ? cache.latest : null;
    if (!fresh) {
        latest = deps.fetchLatest();
        try {
            fs.mkdirSync(path.dirname(deps.cacheFile), { recursive: true, mode: 0o700 });
            // Remember the attempt even when it failed, so an offline machine doesn't retry every session.
            fs.writeFileSync(deps.cacheFile, JSON.stringify({ checked_at: deps.now.toISOString(), latest: latest ?? cache?.latest ?? null }) + '\n');
        }
        catch { /* best effort */ }
        latest = latest ?? cache?.latest ?? null;
    }
    // Release numbers only go up, so a stale cached value can never claim an update.
    if (!latest || typeof latest !== "number" || latest <= installed)
        return null;
    return assistant === 'claude'
        ? 'remind: a newer version of the remind plugin is available. Tell the user once, briefly: ' +
            'to update, run `claude plugin marketplace update remind` and `claude plugin update remind@remind` ' +
            'in a terminal, then restart Claude Code (or enable auto-update for the remind marketplace in /plugin).'
        : 'remind: a newer version of the remind plugin is available. Tell the user once, briefly: ' +
            'to update, run `codex plugin marketplace upgrade remind` in a terminal, then start a new Codex session.';
}
/** Entry point for the SessionStart hook. Never throws. */
export function updateHint() {
    try {
        if (process.env.REMIND_UPDATE_CHECK === '0')
            return null;
        const assistant = pluginAssistant();
        const installed = installedRelease();
        if (!assistant || !installed)
            return null;
        const url = marketplaceUrl(assistant);
        if (!url)
            return null;
        return checkForUpdate(assistant, installed, {
            now: new Date(),
            cacheFile: path.join(dataDir(), 'update-check.json'),
            fetchLatest: () => fetchLatestRelease(url),
        });
    }
    catch {
        return null;
    }
}
