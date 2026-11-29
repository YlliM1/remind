import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { whichCommand } from './exec.js';
import { binDir, binPath, currentOS, dataDir, libDir } from './paths.js';
import { schedulerForOS } from './scheduler.js';

/** Root of the package this code runs from (contains dist/, libexec/, adapters/, package.json). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PAYLOAD = ['dist/src', 'libexec', 'adapters', 'package.json'];
const SKILL_MARKER = 'remind-managed-skill';
const WRAPPER_MARKER = 'Installed by remind';

export interface SetupResult {
  steps: string[];
  warnings: string[];
  changed: boolean;
}

// ---------------------------------------------------------------- helpers

/** Node binary for the timer and wrapper: prefer a path that survives upgrades. */
export function resolveNode(): string {
  if (process.env.REMIND_NODE) return process.env.REMIND_NODE;
  let n = whichCommand(currentOS() === 'win32' ? 'node.exe' : 'node') ?? process.execPath;
  // mise shims depend on the cwd's config; use the real binary instead.
  if (/[\\/]mise[\\/]shims[\\/]node(\.exe)?$/.test(n)) n = process.execPath;
  // Prefer mise's stable "latest" symlink over a pinned version directory.
  const m = /^(.*[\\/]mise[\\/]installs[\\/]node)[\\/][^\\/]+([\\/]bin)?[\\/]node(\.exe)?$/.exec(n);
  if (m) {
    const latest = path.join(m[1]!, 'latest', m[2] ? 'bin' : '', `node${m[3] ?? ''}`);
    if (fs.existsSync(latest)) n = latest;
  }
  return n;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Content hash of the program files; decides whether an installed copy is stale. */
export function buildId(root: string): string {
  const h = createHash('sha256');
  for (const rel of PAYLOAD) {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    const files = fs.statSync(p).isDirectory() ? walk(p) : [p];
    for (const f of files) {
      h.update(path.relative(root, f).split(path.sep).join('/'));
      h.update(fs.readFileSync(f));
    }
  }
  return h.digest('hex').slice(0, 16);
}

/** Copy the program to the stable lib dir (staged, then swapped in). */
function copyProgram(): void {
  const target = libDir();
  if (path.resolve(target) === path.resolve(PACKAGE_ROOT)) return; // already running from it
  const stage = `${target}.new-${process.pid}`;
  fs.rmSync(stage, { recursive: true, force: true });
  for (const rel of PAYLOAD) {
    const src = path.join(PACKAGE_ROOT, rel);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(stage, rel), { recursive: true });
  }
  fs.writeFileSync(path.join(stage, '.build-id'), buildId(PACKAGE_ROOT) + '\n');
  if (currentOS() !== 'win32') {
    for (const f of fs.readdirSync(path.join(stage, 'libexec'))) fs.chmodSync(path.join(stage, 'libexec', f), 0o755);
  }
  const old = `${target}.old-${process.pid}`;
  if (fs.existsSync(target)) fs.renameSync(target, old);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(stage, target);
  fs.rmSync(old, { recursive: true, force: true });
}

function cliIn(dir: string): string {
  return path.join(dir, 'dist', 'src', 'cli', 'main.js');
}

function writeWrapper(node: string, cli: string): void {
  fs.mkdirSync(binDir(), { recursive: true });
  const file = binPath();
  const content = currentOS() === 'win32'
    ? `@echo off\r\nrem ${WRAPPER_MARKER} setup\r\nset "REMIND_NODE_BIN=${node}"\r\n"${node}" --disable-warning=ExperimentalWarning "${cli}" %*\r\n`
    : `#!/bin/sh\n# ${WRAPPER_MARKER} setup\nexport REMIND_NODE_BIN="${node}"\nexec "${node}" --disable-warning=ExperimentalWarning "${cli}" "$@"\n`;
  fs.writeFileSync(`${file}.tmp`, content, { mode: 0o755 });
  fs.renameSync(`${file}.tmp`, file);
}

function onPath(dir: string): boolean {
  const sep = currentOS() === 'win32' ? ';' : ':';
  const norm = (p: string) => path.resolve(p).toLowerCase();
  return (process.env.PATH ?? '').split(sep).filter(Boolean).some((p) => norm(p) === norm(dir));
}

/** Windows only: add the bin dir to the user PATH (no admin needed). */
function addToWindowsUserPath(dir: string): boolean {
  const ps = `$p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not $p) {$p=''}; ` +
    `if (($p -split ';') -notcontains $env:REMIND_BIN) { [Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';') + ';' + $env:REMIND_BIN).TrimStart(';'), 'User') }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { env: { ...process.env, REMIND_BIN: dir }, windowsHide: true, timeout: 20_000 });
  return r.status === 0;
}

export function skillText(adapter: "claude-code" | "codex", root = PACKAGE_ROOT): string {
  return fs.readFileSync(path.join(root, 'adapters', adapter, 'header.md'), 'utf8') +
    fs.readFileSync(path.join(root, 'adapters', 'shared', 'skill-body.md'), 'utf8');
}

function skillDirs() {
  const home = os.homedir();
  return {
    claude: path.join(home, '.claude', 'skills', 'remind'),
    codex: path.join(home, '.codex', 'skills', 'remind'),
    codexHome: path.join(home, '.codex'),
  };
}

function isOurSkill(dir: string): boolean {
  try { return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').includes(SKILL_MARKER); } catch { return false; }
}

/** Write a skill only if the folder is absent or was written by us. */
function installSkill(dir: string, text: string, r: SetupResult): void {
  if (fs.existsSync(path.join(dir, 'SKILL.md')) && !isOurSkill(dir)) {
    r.warnings.push(`${dir}/SKILL.md exists and was not installed by remind; left alone`);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
  r.steps.push(`skill → ${path.join(dir, 'SKILL.md')}`);
}

function removeSkill(dir: string, r: SetupResult, why: string): void {
  if (!isOurSkill(dir)) return;
  fs.rmSync(path.join(dir, 'SKILL.md'), { force: true });
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
  r.steps.push(`removed ${dir} (${why})`);
}

// ---------------------------------------------------------------- setup / uninstall

export function runSetup(): SetupResult {
  const r: SetupResult = { steps: [], warnings: [], changed: false };
  const dirs = skillDirs();

  const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
  if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Node ${process.version} is too old; remind needs Node 22.13 or newer`);

  const node = resolveNode();
  fs.mkdirSync(dataDir(), { recursive: true });
  copyProgram();
  r.steps.push(`program → ${libDir()}`);
  const cli = cliIn(libDir());

  writeWrapper(node, cli);
  r.steps.push(`command → ${binPath()}`);
  if (!onPath(binDir())) {
    if (currentOS() === 'win32' && process.env.REMIND_SCHEDULER !== 'none') {
      if (addToWindowsUserPath(binDir())) r.steps.push(`added ${binDir()} to your user PATH (open a new terminal to use "remind")`);
      else r.warnings.push(`could not add ${binDir()} to PATH; add it manually`);
    } else {
      r.warnings.push(`${binDir()} is not on your PATH; add: export PATH="${binDir()}:$PATH"`);
    }
  }

  const scheduler = schedulerForOS();
  scheduler.install({ node, cli });
  r.steps.push(`${scheduler.name} → runs "remind tick" every minute`);

  installSkill(dirs.claude, skillText('claude-code'), r);
  if (fs.existsSync(dirs.codexHome)) installSkill(dirs.codex, skillText('codex'), r);

  r.changed = true;
  return r;
}

export function runUninstall(opts: { purge?: boolean } = {}): SetupResult {
  const r: SetupResult = { steps: [], warnings: [], changed: true };
  const scheduler = schedulerForOS();
  scheduler.uninstall();
  r.steps.push(`removed ${scheduler.name}`);
  try {
    if (fs.readFileSync(binPath(), 'utf8').includes(WRAPPER_MARKER)) {
      fs.rmSync(binPath(), { force: true });
      r.steps.push(`removed ${binPath()}`);
    }
  } catch { /* not installed */ }
  if (path.resolve(libDir()) !== path.resolve(PACKAGE_ROOT)) {
    fs.rmSync(libDir(), { recursive: true, force: true });
    r.steps.push(`removed ${libDir()}`);
  }
  const dirs = skillDirs();
  removeSkill(dirs.claude, r, 'uninstall');
  removeSkill(dirs.codex, r, 'uninstall');
  if (opts.purge) {
    fs.rmSync(dataDir(), { recursive: true, force: true });
    r.steps.push(`deleted your reminders in ${dataDir()}`);
  } else {
    r.steps.push(`kept your reminders in ${dataDir()} (use --purge to delete them)`);
  }
  return r;
}
