import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { whichCommand } from './exec.js';
import { installMacApp, uninstallMacApp } from './macos-app.js';
import { binDir, binPath, currentOS, dataDir, libDir } from './paths.js';
import { schedulerForOS } from './scheduler.js';
import { cmdEscape, shQuote } from './quote.js';
/** Root of the package this code runs from (contains dist/, libexec/, adapters/, package.json). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PAYLOAD = ['dist/src', 'libexec', 'adapters', 'native', 'package.json'];
const SKILL_MARKER = 'remind-managed-skill';
const WRAPPER_MARKER = 'Installed by remind';
// ---------------------------------------------------------------- helpers
/** Node binary for the timer and wrapper: prefer a path that survives upgrades. */
export function resolveNode() {
    if (process.env.REMIND_NODE)
        return process.env.REMIND_NODE;
    let n = whichCommand(currentOS() === 'win32' ? 'node.exe' : 'node') ?? process.execPath;
    // mise shims depend on the cwd's config; use the real binary instead.
    if (/[\\/]mise[\\/]shims[\\/]node(\.exe)?$/.test(n))
        n = process.execPath;
    // Prefer mise's stable "latest" symlink over a pinned version directory.
    const m = /^(.*[\\/]mise[\\/]installs[\\/]node)[\\/][^\\/]+([\\/]bin)?[\\/]node(\.exe)?$/.exec(n);
    if (m) {
        const latest = path.join(m[1], 'latest', m[2] ? 'bin' : '', `node${m[3] ?? ''}`);
        if (fs.existsSync(latest))
            n = latest;
    }
    return n;
}
function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = path.join(dir, e.name);
        if (e.isDirectory())
            walk(p, out);
        else
            out.push(p);
    }
    return out;
}
/** Content hash of the program files; decides whether an installed copy is stale. */
export function buildId(root) {
    const h = createHash('sha256');
    for (const rel of PAYLOAD.filter((p) => p !== "package.json")) {
        const p = path.join(root, rel);
        if (!fs.existsSync(p))
            continue;
        const files = fs.statSync(p).isDirectory() ? walk(p) : [p];
        for (const f of files) {
            h.update(path.relative(root, f).split(path.sep).join('/'));
            h.update(fs.readFileSync(f));
        }
    }
    return h.digest('hex').slice(0, 16);
}
/**
 * True if `dir` is a program folder remind created: it has our .build-id, or (installs
 * made before .build-id existed) a package.json named "remind" next to dist/.
 * Setup and uninstall only ever replace or delete folders that pass this check.
 */
export function isOurProgramDir(dir) {
    if (fs.existsSync(path.join(dir, '.build-id')))
        return true;
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        return pkg.name === 'remind' && fs.existsSync(path.join(dir, 'dist'));
    }
    catch {
        return false;
    }
}
function isEmptyDir(dir) {
    try {
        return fs.readdirSync(dir).length === 0;
    }
    catch {
        return false;
    }
}
/** Release number of a program folder: plugin/.release (or .release in an installed copy). */
export function releaseOf(root) {
    for (const f of ['.release', path.join('plugin', '.release')]) {
        try {
            const n = Number(fs.readFileSync(path.join(root, f), 'utf8').trim());
            if (Number.isFinite(n))
                return n;
        }
        catch { /* try next */ }
    }
    return 0;
}
/** Copy the program to the stable lib dir (staged, then swapped in). */
function copyProgram() {
    const target = libDir();
    if (path.resolve(target) === path.resolve(PACKAGE_ROOT))
        return; // already running from it
    if (fs.existsSync(target) && !isOurProgramDir(target) && !isEmptyDir(target)) {
        throw new Error(`refusing to replace ${target}: it exists and was not created by remind (check REMIND_LIB_DIR)`);
    }
    const stage = `${target}.new-${process.pid}`;
    fs.rmSync(stage, { recursive: true, force: true });
    for (const rel of PAYLOAD) {
        const src = path.join(PACKAGE_ROOT, rel);
        if (fs.existsSync(src))
            fs.cpSync(src, path.join(stage, rel), { recursive: true });
    }
    fs.writeFileSync(path.join(stage, '.build-id'), buildId(PACKAGE_ROOT) + '\n');
    fs.writeFileSync(path.join(stage, '.release'), String(releaseOf(PACKAGE_ROOT)) + '\n');
    if (currentOS() !== 'win32') {
        for (const f of fs.readdirSync(path.join(stage, 'libexec')))
            fs.chmodSync(path.join(stage, 'libexec', f), 0o755);
    }
    const old = `${target}.old-${process.pid}`;
    if (fs.existsSync(target))
        fs.renameSync(target, old);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(stage, target);
    fs.rmSync(old, { recursive: true, force: true });
}
function cliIn(dir) {
    return path.join(dir, 'dist', 'src', 'cli', 'main.js');
}
/** The `remind` command: a tiny launcher with every path quoted for its shell. */
export function wrapperScript(node, cli, os = currentOS()) {
    if (os === 'win32') {
        const n = cmdEscape(node), c = cmdEscape(cli);
        return `@echo off\r\nrem ${WRAPPER_MARKER} setup\r\nset "REMIND_NODE_BIN=${n}"\r\n"${n}" --disable-warning=ExperimentalWarning "${c}" %*\r\n`;
    }
    return `#!/bin/sh\n# ${WRAPPER_MARKER} setup\nREMIND_NODE_BIN=${shQuote(node)}\nexport REMIND_NODE_BIN\n` +
        `exec ${shQuote(node)} --disable-warning=ExperimentalWarning ${shQuote(cli)} "$@"\n`;
}
function writeWrapper(node, cli) {
    fs.mkdirSync(binDir(), { recursive: true });
    const file = binPath();
    const content = wrapperScript(node, cli);
    fs.writeFileSync(`${file}.tmp`, content, { mode: 0o755 });
    fs.renameSync(`${file}.tmp`, file);
}
function onPath(dir) {
    const sep = currentOS() === 'win32' ? ';' : ':';
    const norm = (p) => path.resolve(p).toLowerCase();
    return (process.env.PATH ?? '').split(sep).filter(Boolean).some((p) => norm(p) === norm(dir));
}
/** Windows only: add the bin dir to the user PATH (no admin needed). */
function addToWindowsUserPath(dir) {
    const ps = `$p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not $p) {$p=''}; ` +
        `if (($p -split ';') -notcontains $env:REMIND_BIN) { [Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';') + ';' + $env:REMIND_BIN).TrimStart(';'), 'User') }`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, REMIND_BIN: dir }, windowsHide: true, timeout: 20_000 });
    return r.status === 0;
}
export function skillText(adapter, root = PACKAGE_ROOT) {
    return fs.readFileSync(path.join(root, 'adapters', adapter, 'header.md'), 'utf8') +
        fs.readFileSync(path.join(root, 'adapters', 'shared', 'skill-body.md'), 'utf8');
}
function skillDirs() {
    const home = os.homedir();
    const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
    const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
    return {
        claudeHome,
        codexHome,
        claude: path.join(claudeHome, "skills", "remind"),
        codex: path.join(codexHome, "skills", "remind"),
        // Amp's own user-wide skills folder (what `amp skill add --global` writes to).
        amp: path.join(ampConfigHome(), "agents", "skills", "remind"),
    };
}
function ampConfigHome() {
    return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
}
/** Amp is used on this computer: it is on PATH, or it has a settings folder. */
export function ampInstalled() {
    return whichCommand("amp") !== null || fs.existsSync(path.join(ampConfigHome(), "amp"));
}
/** Where the standalone Amp skill goes. */
export function ampSkillDir() {
    return skillDirs().amp;
}
/**
 * Amp also loads Claude Code's skills (~/.claude/skills and installed Claude plugins), so
 * when Claude Code already has a remind skill, Amp has it too. Returns what provides it.
 */
export function ampSkillFromClaude() {
    if (claudePluginInstalled())
        return "the remind plugin for Claude Code";
    if (isOurSkill(skillDirs().claude))
        return "the Claude Code skill";
    return null;
}
/** The remind plugin is installed in Claude Code (listed in installed_plugins.json). */
export function claudePluginInstalled() {
    try {
        const file = path.join(skillDirs().claudeHome, "plugins", "installed_plugins.json");
        const j = JSON.parse(fs.readFileSync(file, "utf8"));
        return (j.plugins?.["remind@remind"]?.length ?? 0) > 0;
    }
    catch {
        return false;
    }
}
/** The remind plugin is installed in Codex (enabled in config.toml and present in its cache). */
export function codexPluginInstalled() {
    const home = skillDirs().codexHome;
    try {
        const cfg = fs.readFileSync(path.join(home, "config.toml"), "utf8");
        const block = /^\[plugins\."remind@remind"\]\s*\n((?:(?!\[).*\n?)*)/m.exec(cfg);
        if (!block || /^\s*enabled\s*=\s*false/m.test(block[1] ?? ""))
            return false;
        return fs.existsSync(path.join(home, "plugins", "cache", "remind", "remind"));
    }
    catch {
        return false;
    }
}
/**
 * Each assistant gets exactly one remind skill: from its plugin if the plugin is installed
 * (our old standalone copy is then removed), otherwise a standalone copy written by setup.
 */
function syncSkills(r) {
    const dirs = skillDirs();
    if (claudePluginInstalled()) {
        removeSkill(dirs.claude, r, "the remind plugin provides this skill in Claude Code");
        r.steps.push("Claude Code skill → provided by the remind plugin");
    }
    else {
        installSkill(dirs.claude, skillText("claude-code"), r);
    }
    if (codexPluginInstalled()) {
        removeSkill(dirs.codex, r, "the remind plugin provides this skill in Codex");
        r.steps.push("Codex skill → provided by the remind plugin");
    }
    else if (fs.existsSync(dirs.codexHome)) {
        installSkill(dirs.codex, skillText("codex"), r);
    }
    // Amp: runs after the Claude Code step above, so this sees what Claude Code ended up with.
    const shared = ampSkillFromClaude();
    if (shared) {
        removeSkill(dirs.amp, r, `Amp already loads ${shared}`);
        if (ampInstalled())
            r.steps.push(`Amp skill → Amp loads ${shared}`);
    }
    else if (ampInstalled()) {
        installSkill(dirs.amp, skillText("amp"), r);
    }
}
function isOurSkill(dir) {
    try {
        return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').includes(SKILL_MARKER);
    }
    catch {
        return false;
    }
}
/** Write a skill only if the folder is absent or was written by us. */
function installSkill(dir, text, r) {
    if (fs.existsSync(path.join(dir, 'SKILL.md')) && !isOurSkill(dir)) {
        r.warnings.push(`${dir}/SKILL.md exists and was not installed by remind; left alone`);
        return;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
    r.steps.push(`skill → ${path.join(dir, 'SKILL.md')}`);
}
function removeSkill(dir, r, why) {
    if (!isOurSkill(dir))
        return;
    fs.rmSync(path.join(dir, 'SKILL.md'), { force: true });
    try {
        fs.rmdirSync(dir);
    }
    catch { /* not empty */ }
    r.steps.push(`removed ${dir} (${why})`);
}
function installedBuildId() {
    try {
        return fs.readFileSync(path.join(libDir(), ".build-id"), "utf8").trim();
    }
    catch {
        return null;
    }
}
export function runSetup(opts = {}) {
    const r = { steps: [], warnings: [], changed: false };
    if (opts.ifInstalled) {
        const current = installedBuildId();
        if (!current || !isOurProgramDir(libDir()) || current === buildId(PACKAGE_ROOT))
            return r;
        // Only ever move forward: never replace a newer install (e.g. from the repo, or from the
        // other assistant's already-updated plugin) with an older plugin copy.
        if (releaseOf(PACKAGE_ROOT) <= releaseOf(libDir()))
            return r;
        copyProgram();
        syncSkills(r);
        r.steps.length = 0; // the hook only reports the program update
        r.steps.push(`remind: updated the installed program in ${libDir()} to match the plugin`);
        r.changed = true;
        return r;
    }
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 13))
        throw new Error(`Node ${process.version} is too old; remind needs Node 22.13 or newer`);
    const node = resolveNode();
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    // Never replace a newer installed program with an older one (e.g. /remind:setup from a plugin
    // that hasn't been updated yet, while the program was installed from a newer version).
    const lib = libDir();
    if (fs.existsSync(lib) && isOurProgramDir(lib) && releaseOf(lib) > releaseOf(PACKAGE_ROOT)) {
        r.steps.push(`program → kept the newer installed version in ${lib} (release ${releaseOf(lib)})`);
    }
    else {
        copyProgram();
        r.steps.push(`program → ${lib}`);
    }
    const cli = cliIn(libDir());
    writeWrapper(node, cli);
    r.steps.push(`command → ${binPath()}`);
    if (!onPath(binDir())) {
        if (currentOS() === 'win32' && process.env.REMIND_SCHEDULER !== 'none') {
            if (addToWindowsUserPath(binDir()))
                r.steps.push(`added ${binDir()} to your user PATH (open a new terminal to use "remind")`);
            else
                r.warnings.push(`could not add ${binDir()} to PATH; add it manually`);
        }
        else {
            r.warnings.push(`${binDir()} is not on your PATH; add: export PATH="${binDir()}:$PATH"`);
        }
    }
    const scheduler = schedulerForOS();
    scheduler.install({ node, cli });
    r.steps.push(`${scheduler.name} → runs "remind tick" every minute`);
    // macOS: remind's own notifier app (Allow prompt for "remind", buttons). No-op elsewhere.
    const mac = installMacApp();
    if (mac.step)
        r.steps.push(mac.step);
    if (mac.warning)
        r.warnings.push(mac.warning);
    syncSkills(r);
    fs.rmSync(path.join(dataDir(), "claude-plugin"), { force: true }); // marker used by an earlier version
    r.changed = true;
    return r;
}
export function runUninstall(opts = {}) {
    const r = { steps: [], warnings: [], changed: true };
    const scheduler = schedulerForOS();
    scheduler.uninstall();
    r.steps.push(`removed ${scheduler.name}`);
    try {
        if (fs.readFileSync(binPath(), 'utf8').includes(WRAPPER_MARKER)) {
            fs.rmSync(binPath(), { force: true });
            r.steps.push(`removed ${binPath()}`);
        }
    }
    catch { /* not installed */ }
    const lib = libDir();
    if (path.resolve(lib) !== path.resolve(PACKAGE_ROOT) && fs.existsSync(lib)) {
        if (isOurProgramDir(lib)) {
            fs.rmSync(lib, { recursive: true, force: true });
            r.steps.push(`removed ${lib}`);
        }
        else {
            r.warnings.push(`left ${lib} alone: it was not created by remind`);
        }
    }
    const app = uninstallMacApp();
    if (app)
        r.steps.push(`removed ${app}`);
    const dirs = skillDirs();
    removeSkill(dirs.claude, r, 'uninstall');
    removeSkill(dirs.codex, r, 'uninstall');
    removeSkill(dirs.amp, r, 'uninstall');
    fs.rmSync(path.join(dataDir(), "claude-plugin"), { force: true });
    if (opts.purge) {
        // Delete only remind's own files, never the whole folder (it may be shared via REMIND_DATA_DIR).
        const data = dataDir();
        for (const name of ['remind.db', 'remind.db-wal', 'remind.db-shm', 'remind.db-journal', 'tick.log', 'remind-tick.vbs', 'run', 'update-check.git', 'update-check.json']) {
            fs.rmSync(path.join(data, name), { recursive: true, force: true });
        }
        for (const sub of ['app', 'bin']) {
            const p = path.join(data, sub);
            if (sub === 'app' && isOurProgramDir(p))
                fs.rmSync(p, { recursive: true, force: true });
            if (sub === 'bin')
                fs.rmSync(path.join(p, 'remind.cmd'), { force: true });
            try {
                fs.rmdirSync(p);
            }
            catch { /* absent or not empty */ }
        }
        try {
            fs.rmdirSync(data);
        }
        catch { /* not empty: other files stay */ }
        r.steps.push(`deleted your reminders in ${data}`);
    }
    else {
        r.steps.push(`kept your reminders in ${dataDir()} (use --purge to delete them)`);
    }
    return r;
}
