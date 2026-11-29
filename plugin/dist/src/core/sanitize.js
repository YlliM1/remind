import { invalid } from './errors.js';
export const LIMITS = {
    title: 120,
    context: 1200,
    fileRef: 300,
    fileRefs: 20,
    project: 100,
};
/** Patterns that look like credentials. We refuse rather than silently store them. */
const SECRET_PATTERNS = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
    [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, 'GitHub token'],
    [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, 'API key'],
    [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, 'JWT'],
    [/\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/i, 'credential assignment'],
    [/:\/\/[^\s/:@]+:[^\s/@]+@/, 'URL with embedded credentials'],
];
export function assertNoSecrets(field, value) {
    for (const [re, what] of SECRET_PATTERNS) {
        if (re.test(value))
            throw invalid(`${field} appears to contain a secret (${what}); store a description instead`);
    }
}
function clean(s) {
    // Collapse whitespace; strip control characters.
    return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim();
}
export function cleanTitle(raw) {
    const t = clean(raw.replace(/\s*\n\s*/g, ' '));
    if (!t)
        throw invalid('title must not be empty');
    if (t.length > LIMITS.title)
        throw invalid(`title too long (${t.length} > ${LIMITS.title} chars); keep it short and action-first`);
    assertNoSecrets('title', t);
    return t;
}
export function cleanContext(raw) {
    if (raw == null)
        return null;
    const c = clean(raw).replace(/\n{3,}/g, '\n\n');
    if (!c)
        return null;
    if (c.includes('```'))
        throw invalid('context must be a concise summary; code blocks are not allowed');
    if (c.length > LIMITS.context)
        throw invalid(`context too long (${c.length} > ${LIMITS.context} chars); keep it to a few sentences about the task`);
    assertNoSecrets('context', c);
    return c;
}
export function cleanFileRefs(refs) {
    const out = [];
    for (const r of refs.flatMap((x) => x.split(','))) {
        const c = clean(r);
        if (!c)
            continue;
        if (c.length > LIMITS.fileRef)
            throw invalid(`file ref too long: ${c.slice(0, 40)}…`);
        assertNoSecrets('file ref', c);
        if (!out.includes(c))
            out.push(c);
    }
    if (out.length > LIMITS.fileRefs)
        throw invalid(`too many file refs (max ${LIMITS.fileRefs})`);
    return out;
}
export function cleanName(field, raw) {
    if (raw == null)
        return null;
    const c = clean(raw);
    if (!c)
        return null;
    if (c.length > LIMITS.project)
        throw invalid(`${field} too long`);
    return c;
}
