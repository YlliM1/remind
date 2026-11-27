/** Exit codes are part of the public CLI contract. */
export const ExitCode = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  INVALID_STATE: 4,
  ENVIRONMENT: 5,
  AMBIGUOUS: 6,
} as const;

export type ErrorCode = 'usage' | 'invalid_input' | 'not_found' | 'invalid_state' | 'environment' | 'ambiguous' | 'internal';

const exitFor: Record<ErrorCode, number> = {
  usage: ExitCode.USAGE,
  invalid_input: ExitCode.USAGE,
  not_found: ExitCode.NOT_FOUND,
  invalid_state: ExitCode.INVALID_STATE,
  environment: ExitCode.ENVIRONMENT,
  ambiguous: ExitCode.AMBIGUOUS,
  internal: ExitCode.ERROR,
};

export class RemindError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: number;
  /** Extra machine-readable data for --json errors (e.g. the candidate matches). */
  readonly details?: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    if (details) this.details = details;
    this.name = 'RemindError';
    this.code = code;
    this.exitCode = exitFor[code];
  }
}

export const usage = (msg: string) => new RemindError('usage', msg);
export const invalid = (msg: string) => new RemindError('invalid_input', msg);
export const notFound = (msg: string) => new RemindError('not_found', msg);
export const invalidState = (msg: string) => new RemindError('invalid_state', msg);
export const envError = (msg: string) => new RemindError('environment', msg);
