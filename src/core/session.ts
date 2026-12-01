/**
 * Which assistant conversation is running this command, if any. Every assistant passes
 * its conversation id to the commands it runs:
 *   Claude Code: CLAUDE_CODE_SESSION_ID   (resume with `claude --resume <id>`)
 *   Codex:       CODEX_THREAD_ID / CODEX_SESSION_ID   (resume with `codex resume <id>`)
 *   Amp:         AMP_CURRENT_THREAD_ID, e.g. T-01a2…   (resume with `amp threads continue <id>`)
 * Ids are not secrets; they only let "Resume" reopen the right conversation.
 */
export type Assistant = 'claude' | 'codex' | 'amp';
export const ASSISTANTS: readonly Assistant[] = ['claude', 'codex', 'amp'];
export const ASSISTANT_NAMES: Record<Assistant, string> = { claude: 'Claude Code', codex: 'Codex', amp: 'Amp' };

export function isAssistant(s: unknown): s is Assistant {
  return typeof s === 'string' && (ASSISTANTS as readonly string[]).includes(s);
}

export interface SessionRef {
  assistant: Assistant;
  session_id: string;
}

const ID_RE = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/;

export function detectSession(env: NodeJS.ProcessEnv = process.env): SessionRef | null {
  const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
  if (claude && ID_RE.test(claude)) return { assistant: 'claude', session_id: claude };
  const codex = (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID)?.trim();
  if (codex && ID_RE.test(codex)) return { assistant: 'codex', session_id: codex };
  // Checked last: an assistant started from inside an Amp shell inherits Amp's variable.
  const amp = env.AMP_CURRENT_THREAD_ID?.trim();
  if (amp && ID_RE.test(amp)) return { assistant: 'amp', session_id: amp };
  return null;
}

export function isValidSessionId(id: string): boolean {
  return ID_RE.test(id);
}

/**
 * The terminal multiplexer the command runs in, if any. herdr gives every pane
 * HERDR_WORKSPACE_ID, so Resume can open a new tab in that same workspace.
 */
export interface MultiplexerRef {
  multiplexer: 'herdr';
  ref: string; // herdr workspace id
}

export function detectMultiplexer(env: NodeJS.ProcessEnv = process.env): MultiplexerRef | null {
  const ws = env.HERDR_WORKSPACE_ID?.trim();
  if (ws && /^[A-Za-z0-9:._-]{1,64}$/.test(ws)) return { multiplexer: 'herdr', ref: ws };
  return null;
}
