/**
 * Quoting for paths written into generated launchers and service files.
 * Every generated file goes through these, so an install path containing $, `, ", %, '
 * or spaces stays a plain path and can never run code.
 */

/** Control characters (newlines!) would let a path break out of any file format. */
export function assertSafePath(p: string): string {
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new Error(`unsupported path (contains control characters): ${JSON.stringify(p)}`);
  return p;
}

/** POSIX sh: single quotes, with ' written as '\'' */
export function shQuote(p: string): string {
  return `'${assertSafePath(p).replace(/'/g, `'\\''`)}'`;
}

/** Windows cmd: double quotes; % must be doubled; " cannot appear in Windows paths. */
export function cmdEscape(p: string): string {
  if (assertSafePath(p).includes('"')) throw new Error(`unsupported path (contains "): ${p}`);
  return p.replace(/%/g, '%%');
}

/** systemd ExecStart argument: C-style escapes, %% for specifiers, $$ for variables. */
export function systemdExecArg(p: string): string {
  const e = assertSafePath(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$');
  return `"${e}"`;
}

/** systemd Environment= value inside "...": C-style escapes and %% (no $ expansion there). */
export function systemdEnvValue(p: string): string {
  return assertSafePath(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%');
}

/** VBScript string literal content: " is written as "". */
export function vbsEscape(p: string): string {
  return assertSafePath(p).replace(/"/g, '""');
}

/** XML text content. */
export function xmlEscape(p: string): string {
  return assertSafePath(p).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
