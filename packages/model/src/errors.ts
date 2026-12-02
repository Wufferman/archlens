export type ModelErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'INVALID_PARENT'
  | 'INVALID_PLACEMENT'
  | 'INVALID_CONNECTION'
  | 'CONFLICT'
  | 'IMPORT_INVALID';

/** A domain error with a stable machine-readable code. The API maps codes to HTTP statuses. */
export class ModelError extends Error {
  readonly code: ModelErrorCode;
  readonly details?: unknown;
  constructor(code: ModelErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.details = details;
  }
}

export function isModelError(e: unknown): e is ModelError {
  return (
    e instanceof ModelError ||
    (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'ModelError')
  );
}
