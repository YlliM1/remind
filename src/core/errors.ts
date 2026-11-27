/** Exit codes are part of the public CLI contract. */
export const ExitCode = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  INVALID_STATE: 4,
  ENVIRONMENT: 5,
} as const;

export type ErrorCode = 'usage' | 'invalid_input' | 'not_found' | 'invalid_state' | 'environment' | 'internal';

const exitFor: Record<ErrorCode, number> = {
  usage: ExitCode.USAGE,
  invalid_input: ExitCode.USAGE,
  not_found: ExitCode.NOT_FOUND,
  invalid_state: ExitCode.INVALID_STATE,
  environment: ExitCode.ENVIRONMENT,
  internal: ExitCode.ERROR,
};

export class RemindError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: number;
  constructor(code: ErrorCode, message: string) {
    super(message);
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
