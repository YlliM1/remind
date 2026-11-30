/**
 * Which assistant conversation is running this command, if any. Both assistants pass
 * their conversation id to the commands they run:
 *   Claude Code: CLAUDE_CODE_SESSION_ID   (resume with `claude --resume <id>`)
 *   Codex:       CODEX_THREAD_ID / CODEX_SESSION_ID   (resume with `codex resume <id>`)
 * Ids are not secrets; they only let "Resume" reopen the right conversation.
 */
export type Assistant = 'claude' | 'codex';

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
