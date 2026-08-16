/**
 * Result type for fallible operations.
 *
 * The analyzer returns errors as values rather than throwing, so that callers
 * are forced by the type system to handle the failure path. Exceptions are
 * reserved for invariant violations (see `InvariantViolation`), which signal a
 * bug in Loophole rather than a problem with the user's input.
 */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function isOk<T, E>(r: Result<T, E>): r is { ok: true; value: T } {
  return r.ok;
}

export function isErr<T, E>(r: Result<T, E>): r is { ok: false; error: E } {
  return !r.ok;
}

/**
 * Signals that an internal invariant was violated — for example, evaluating an
 * expression against an assignment that is missing a declared variable.
 *
 * This is deliberately an exception and not a `Result`. Validation is a distinct
 * phase (Rule IR requirement R6), and once a model has passed validation the
 * analyzer is entitled to assume well-formedness. If that assumption is broken,
 * the correct behaviour is to fail loudly rather than to degrade into a
 * plausible-looking wrong answer.
 */
export class InvariantViolation extends Error {
  constructor(message: string) {
    super(`invariant violation: ${message}`);
    this.name = 'InvariantViolation';
  }
}
