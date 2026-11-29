/** Exit codes are part of the public CLI contract. */
export const ExitCode = {
    OK: 0,
    ERROR: 1,
    USAGE: 2,
    NOT_FOUND: 3,
    INVALID_STATE: 4,
    ENVIRONMENT: 5,
    AMBIGUOUS: 6,
};
const exitFor = {
    usage: ExitCode.USAGE,
    invalid_input: ExitCode.USAGE,
    not_found: ExitCode.NOT_FOUND,
    invalid_state: ExitCode.INVALID_STATE,
    environment: ExitCode.ENVIRONMENT,
    ambiguous: ExitCode.AMBIGUOUS,
    internal: ExitCode.ERROR,
};
export class RemindError extends Error {
    code;
    exitCode;
    /** Extra machine-readable data for --json errors (e.g. the candidate matches). */
    details;
    constructor(code, message, details) {
        super(message);
        if (details)
            this.details = details;
        this.name = 'RemindError';
        this.code = code;
        this.exitCode = exitFor[code];
    }
}
export const usage = (msg) => new RemindError('usage', msg);
export const invalid = (msg) => new RemindError('invalid_input', msg);
export const notFound = (msg) => new RemindError('not_found', msg);
export const invalidState = (msg) => new RemindError('invalid_state', msg);
export const envError = (msg) => new RemindError('environment', msg);
