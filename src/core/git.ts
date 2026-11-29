import { spawnSync } from 'node:child_process';
import path from 'node:path';

export interface GitContext {
  repo_path: string | null;
  project_name: string | null;
  git_branch: string | null;
  git_commit: string | null;
}

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0 || typeof r.stdout !== 'string') return null;
  const out = r.stdout.trim();
  return out === '' ? null : out;
}

/** Best-effort detection; never throws. Not a repo → all nulls. */
export function detectGit(cwd: string): GitContext {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top) return { repo_path: null, project_name: null, git_branch: null, git_commit: null };
  const root = path.resolve(top); // Windows: git prints C:/x/y; store the native C:\x\y
  let branch = git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const commit = git(root, ['rev-parse', '--short', 'HEAD']);
  if (!branch && commit) branch = `(detached ${commit})`;
  return { repo_path: root, project_name: path.basename(root), git_branch: branch, git_commit: commit };
}

/** Git root for --repo filtering, falling back to the cwd itself. */
export function currentRepoRoot(cwd: string): string | null {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  return top ? path.resolve(top) : null;
}
