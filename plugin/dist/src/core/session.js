export const ASSISTANTS = ['claude', 'codex', 'amp'];
export const ASSISTANT_NAMES = { claude: 'Claude Code', codex: 'Codex', amp: 'Amp' };
export function isAssistant(s) {
    return typeof s === 'string' && ASSISTANTS.includes(s);
}
const ID_RE = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/;
export function detectSession(env = process.env) {
    const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
    if (claude && ID_RE.test(claude))
        return { assistant: 'claude', session_id: claude };
    const codex = (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID)?.trim();
    if (codex && ID_RE.test(codex))
        return { assistant: 'codex', session_id: codex };
    // Checked last: an assistant started from inside an Amp shell inherits Amp's variable.
    const amp = env.AMP_CURRENT_THREAD_ID?.trim();
    if (amp && ID_RE.test(amp))
        return { assistant: 'amp', session_id: amp };
    return null;
}
export function isValidSessionId(id) {
    return ID_RE.test(id);
}
export function detectMultiplexer(env = process.env) {
    const ws = env.HERDR_WORKSPACE_ID?.trim();
    if (ws && /^[A-Za-z0-9:._-]{1,64}$/.test(ws))
        return { multiplexer: 'herdr', ref: ws };
    return null;
}
