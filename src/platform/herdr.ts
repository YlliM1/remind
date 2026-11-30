import { spawnSync } from 'node:child_process';
import { whichCommand } from './exec.js';

/**
 * Resume inside herdr (a terminal workspace manager) instead of a new terminal window:
 * a new tab in the workspace the conversation ran in (or a new workspace if that one is
 * gone), in the right folder, then the resume command runs in it. The briefing is passed
 * as an environment variable of the new tab, so nothing has to be quoted or typed.
 */

interface Out { ok: boolean; out: string; json: unknown }

function herdr(args: string[], timeout = 10_000): Out {
  const r = spawnSync('herdr', args, { encoding: 'utf8', timeout, windowsHide: true });
  const out = `${r.stdout ?? ''}`.trim();
  let json: unknown = null;
  try { json = JSON.parse(out); } catch { json = null; }
  return { ok: r.status === 0, out: out || `${r.stderr ?? ''}`.trim(), json };
}

/** First value of `key` anywhere inside a JSON value. */
function findKey(obj: unknown, key: string): string | null {
  if (!obj || typeof obj !== 'object') return null;
  if (!Array.isArray(obj) && typeof (obj as Record<string, unknown>)[key] === 'string') {
    return (obj as Record<string, string>)[key]!;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    const hit = findKey(v, key);
    if (hit) return hit;
  }
  return null;
}

export function herdrInstalled(): boolean {
  return whichCommand('herdr') !== null;
}

export function herdrRunning(): boolean {
  if (!herdrInstalled()) return false;
  const r = herdr(['status', 'server'], 5000);
  return r.ok && /status:\s*running/.test(r.out);
}

/** Is a herdr window (client) attached right now? If not, a new tab would be invisible. */
export function herdrClientAttached(): boolean {
  const r = spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) return true; // can't tell: assume attached rather than open a 2nd window
  return (r.stdout ?? '').split('\n').some((line) => {
    const l = line.trim();
    return /(^|\/)herdr(\s|$)/.test(l) && !/^\S*herdr\s+(server|status|api|tab|pane|workspace)\b/.test(l);
  });
}

function workspaceExists(id: string): boolean {
  const r = herdr(['workspace', 'list']);
  const list = (r.json as { result?: { workspaces?: { workspace_id: string }[] } } | null)?.result?.workspaces ?? [];
  return list.some((w) => w.workspace_id === id);
}

/** The pane of a freshly created tab/workspace: from the create result, else from a snapshot. */
function paneOf(created: unknown): string | null {
  const direct = findKey(created, 'pane_id') ?? findKey(created, 'focused_pane_id');
  if (direct) return direct;
  const tab = findKey(created, 'tab_id') ?? findKey(created, 'active_tab_id');
  if (!tab) return null;
  const snap = herdr(['api', 'snapshot']);
  const panes = (snap.json as { result?: { snapshot?: { panes?: { pane_id: string; tab_id: string }[] } } } | null)
    ?.result?.snapshot?.panes ?? [];
  return panes.find((p) => p.tab_id === tab)?.pane_id ?? null;
}

export interface HerdrOpen {
  workspace: string | null; // herdr workspace id the reminder came from
  cwd: string;
  label: string;
  briefing: string;
  command: string; // shell command line; refers to the briefing as "$REMIND_BRIEFING"
}

export type HerdrResult =
  | { ok: true; where: 'tab' | 'workspace'; pane: string; attached: boolean }
  | { ok: false; error: string };

export function openInHerdr(o: HerdrOpen): HerdrResult {
  const common = ['--cwd', o.cwd, '--label', o.label, '--focus', '--env', `REMIND_BRIEFING=${o.briefing}`];
  const inWorkspace = o.workspace !== null && workspaceExists(o.workspace);
  const created = inWorkspace
    ? herdr(['tab', 'create', '--workspace', o.workspace!, ...common])
    : herdr(['workspace', 'create', ...common]);
  if (!created.ok) return { ok: false, error: `herdr could not create a ${inWorkspace ? 'tab' : 'workspace'}: ${created.out.slice(0, 300)}` };
  const pane = paneOf(created.json);
  if (!pane) return { ok: false, error: 'herdr created the tab but did not report its pane' };
  const run = herdr(['pane', 'run', pane, o.command]);
  if (!run.ok) return { ok: false, error: `herdr could not run the command: ${run.out.slice(0, 300)}` };
  return { ok: true, where: inWorkspace ? 'tab' : 'workspace', pane, attached: herdrClientAttached() };
}
