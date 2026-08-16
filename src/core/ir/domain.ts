/**
 * Finite-domain enumeration.
 *
 * Every variable type has an explicitly bounded domain, so the scenario space is
 * finite and its exact cardinality is computable. That is the property which
 * makes a reported contradiction a proof rather than a heuristic.
 */

import type { Assignment, Literal, VarDecl, VarType } from './types.js';
import { InvariantViolation, err, ok, type Result } from './result.js';

/** Returned when a space is too large to count exactly in a JS number. */
export interface SpaceOverflow {
  readonly kind: 'spaceOverflow';
  readonly message: string;
}

/**
 * The ordered, complete domain of a variable type.
 *
 * Order is deterministic and part of the contract: it defines odometer order for
 * enumeration, which in turn makes "the first witness found" a stable, testable
 * value rather than an accident of iteration.
 */
export function domainOf(type: VarType): readonly Literal[] {
  switch (type.kind) {
    case 'bool':
      return [false, true];
    case 'enum':
      return type.values;
    case 'int': {
      const out: number[] = [];
      for (let v = type.min; v <= type.max; v += type.step) out.push(v);
      return out;
    }
    case 'dayOffset': {
      const out: number[] = [];
      for (let v = type.min; v <= type.max; v += 1) out.push(v);
      return out;
    }
  }
}

/** Domain cardinality without materializing the values. */
export function domainSize(type: VarType): number {
  switch (type.kind) {
    case 'bool':
      return 2;
    case 'enum':
      return type.values.length;
    case 'int':
      return type.max < type.min ? 0 : Math.floor((type.max - type.min) / type.step) + 1;
    case 'dayOffset':
      return type.max < type.min ? 0 : type.max - type.min + 1;
  }
}

/**
 * Exact size of the assignment space: the product of the variable domains.
 *
 * Fails rather than silently losing precision past `Number.MAX_SAFE_INTEGER`,
 * because the reports built on this number make explicit completeness claims and
 * an approximate count would undermine them.
 */
export function spaceSize(vars: readonly VarDecl[]): Result<number, SpaceOverflow> {
  let total = 1;
  for (const v of vars) {
    const size = domainSize(v.type);
    if (size === 0) return ok(0);
    if (total > Number.MAX_SAFE_INTEGER / size) {
      return err({
        kind: 'spaceOverflow',
        message: `assignment space exceeds Number.MAX_SAFE_INTEGER at variable "${v.name}"`,
      });
    }
    total *= size;
  }
  return ok(total);
}

export interface IterateOptions {
  /**
   * When false (the default) a single mutable object is reused across steps for
   * performance. Callers that retain an assignment past the current step must
   * either pass `copy: true` or clone it themselves.
   */
  readonly copy?: boolean;
}

/**
 * Enumerate every assignment over `vars` in odometer order: the last variable
 * varies fastest, matching the intuition of a mechanical counter.
 *
 * With no variables this yields exactly one assignment — the empty one — which
 * is the mathematically correct answer for an empty product and keeps callers
 * from needing a special case.
 */
export function* iterateAssignments(
  vars: readonly VarDecl[],
  opts?: IterateOptions,
): Generator<Assignment> {
  const copy = opts?.copy ?? false;
  const domains = vars.map((v) => domainOf(v.type));

  // An empty domain makes the whole product empty.
  for (const d of domains) if (d.length === 0) return;

  const cursor = new Array<number>(vars.length).fill(0);
  const current: Assignment = {};
  for (let i = 0; i < vars.length; i += 1) {
    const decl = vars[i];
    const domain = domains[i];
    if (decl === undefined || domain === undefined) {
      throw new InvariantViolation('variable/domain arrays out of sync');
    }
    const first = domain[0];
    if (first === undefined) throw new InvariantViolation(`empty domain for "${decl.name}"`);
    current[decl.name] = first;
  }

  for (;;) {
    yield copy ? { ...current } : current;

    let pos = vars.length - 1;
    while (pos >= 0) {
      const decl = vars[pos];
      const domain = domains[pos];
      const at = cursor[pos];
      if (decl === undefined || domain === undefined || at === undefined) {
        throw new InvariantViolation('odometer state out of sync');
      }

      const next = at + 1;
      if (next < domain.length) {
        cursor[pos] = next;
        const value = domain[next];
        if (value === undefined) throw new InvariantViolation('domain index out of range');
        current[decl.name] = value;
        break;
      }

      // This wheel wrapped; reset it and carry into the wheel to its left.
      cursor[pos] = 0;
      const first = domain[0];
      if (first === undefined) throw new InvariantViolation('domain index out of range');
      current[decl.name] = first;
      pos -= 1;
    }

    if (pos < 0) return; // every wheel wrapped: enumeration complete
  }
}
