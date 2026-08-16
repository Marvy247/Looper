/**
 * Projection: searching only the variables that matter.
 *
 * Whether a rule fires depends solely on the variables its condition mentions.
 * Two assignments that agree on `mentioned(r1) ∪ mentioned(r2)` therefore agree
 * on whether either rule fires, so searching that projected subspace is exactly
 * as complete as searching the whole space — and dramatically smaller.
 *
 * This is what lets contradiction search stay exhaustive on policies whose full
 * assignment space is far too large to enumerate.
 */

import { domainOf, domainSize } from '../ir/domain.js';
import type { Assignment, VarDecl } from '../ir/types.js';

/** Declarations for `names`, in model declaration order. */
export function selectVars(
  vars: readonly VarDecl[],
  names: readonly string[],
): readonly VarDecl[] {
  const wanted = new Set(names);
  return vars.filter((v) => wanted.has(v.name));
}

/** Size of the subspace spanned by `vars`, or null on overflow. */
export function subspaceSize(vars: readonly VarDecl[]): number | null {
  let total = 1;
  for (const v of vars) {
    const size = domainSize(v.type);
    if (size === 0) return 0;
    if (total > Number.MAX_SAFE_INTEGER / size) return null;
    total *= size;
  }
  return total;
}

/**
 * Enumerate assignments over `varying`, holding every other variable at its value
 * in `base`.
 *
 * The yielded object is reused across iterations for speed; callers must clone it
 * to retain it. Base values for non-varying variables are copied in once, which
 * is safe because the analyzer never mutates an assignment it is given.
 */
export function* completions(
  base: Assignment,
  varying: readonly VarDecl[],
): Generator<Assignment> {
  const current: Assignment = { ...base };
  const domains = varying.map((v) => domainOf(v.type));
  for (const d of domains) if (d.length === 0) return;

  const cursor = new Array<number>(varying.length).fill(0);
  for (let i = 0; i < varying.length; i += 1) {
    const decl = varying[i];
    const first = domains[i]?.[0];
    if (decl === undefined || first === undefined) return;
    current[decl.name] = first;
  }

  for (;;) {
    yield current;

    let pos = varying.length - 1;
    while (pos >= 0) {
      const decl = varying[pos];
      const domain = domains[pos];
      const at = cursor[pos];
      if (decl === undefined || domain === undefined || at === undefined) return;

      const next = at + 1;
      if (next < domain.length) {
        cursor[pos] = next;
        const value = domain[next];
        if (value === undefined) return;
        current[decl.name] = value;
        break;
      }
      cursor[pos] = 0;
      const first = domain[0];
      if (first === undefined) return;
      current[decl.name] = first;
      pos -= 1;
    }
    if (pos < 0) return;
  }
}

/**
 * The assignment at a given ordinal in odometer order, without enumerating the
 * ones before it.
 *
 * Needed for budgeted gap search: when the space is too large to walk, we stride
 * through it at fixed intervals, and that requires random access rather than
 * iteration.
 */
export function assignmentAt(vars: readonly VarDecl[], index: number): Assignment | null {
  const out: Assignment = {};
  let remaining = index;

  for (let i = vars.length - 1; i >= 0; i -= 1) {
    const decl = vars[i];
    if (decl === undefined) return null;
    const domain = domainOf(decl.type);
    if (domain.length === 0) return null;

    const value = domain[remaining % domain.length];
    if (value === undefined) return null;
    out[decl.name] = value;
    remaining = Math.floor(remaining / domain.length);
  }

  return out;
}

/**
 * Enumerate the projected subspace of `vars`, with every other declared variable
 * pinned to the first value in its domain.
 *
 * Pinning is sound because no expression under consideration mentions those
 * variables; the values merely have to exist so the evaluator's invariant holds.
 */
export function* projectedAssignments(
  allVars: readonly VarDecl[],
  names: readonly string[],
): Generator<Assignment> {
  const base: Assignment = {};
  for (const v of allVars) {
    const first = domainOf(v.type)[0];
    if (first === undefined) return; // empty domain: no assignments exist
    base[v.name] = first;
  }
  yield* completions(base, selectVars(allVars, names));
}
