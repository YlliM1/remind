const ID_RE = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/;
export function detectSession(env = process.env) {
    const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
    if (claude && ID_RE.test(claude))
        return { assistant: 'claude', session_id: claude };
    const codex = (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID)?.trim();
    if (codex && ID_RE.test(codex))
        return { assistant: 'codex', session_id: codex };
    return null;
}
export function isValidSessionId(id) {
    return ID_RE.test(id);
}
