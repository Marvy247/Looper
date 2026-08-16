/**
 * Expression evaluation.
 *
 * A pure recursive walk with no allocation on the hot path, since the search
 * engine calls this millions of times.
 *
 * Type compatibility is not re-checked here. Validation is a distinct phase
 * (Rule IR requirement R6.3), so a validated model licenses this code to assume
 * that atoms reference declared variables and compare against in-domain literals
 * of a compatible type. Where that assumption is broken we throw
 * `InvariantViolation` rather than guessing, because a silent wrong answer here
 * would be indistinguishable from a genuine finding.
 */

import type { Assignment, Atom, Expr, Literal } from './types.js';
import { InvariantViolation } from './result.js';

export function evalExpr(expr: Expr, a: Assignment): boolean {
  switch (expr.node) {
    case 'atom':
      return evalAtom(expr.atom, a);
    case 'and': {
      for (const sub of expr.of) if (!evalExpr(sub, a)) return false;
      return true; // empty conjunction is true
    }
    case 'or': {
      for (const sub of expr.of) if (evalExpr(sub, a)) return true;
      return false; // empty disjunction is false
    }
    case 'not':
      return !evalExpr(expr.of, a);
  }
}

function evalAtom(atom: Atom, a: Assignment): boolean {
  const actual = a[atom.var];
  if (actual === undefined) {
    throw new InvariantViolation(`assignment is missing variable "${atom.var}"`);
  }

  switch (atom.op) {
    case 'eq':
      return actual === atom.value;
    case 'neq':
      return actual !== atom.value;
    case 'in': {
      if (!Array.isArray(atom.value)) {
        throw new InvariantViolation(`'in' on "${atom.var}" requires an array literal`);
      }
      return (atom.value as readonly Literal[]).includes(actual);
    }
    case 'lt':
      return numeric(atom, actual) < numeric(atom, atom.value);
    case 'lte':
      return numeric(atom, actual) <= numeric(atom, atom.value);
    case 'gt':
      return numeric(atom, actual) > numeric(atom, atom.value);
    case 'gte':
      return numeric(atom, actual) >= numeric(atom, atom.value);
  }
}

function numeric(atom: Atom, value: unknown): number {
  if (typeof value !== 'number') {
    throw new InvariantViolation(
      `ordering comparison '${atom.op}' on "${atom.var}" requires numbers, got ${typeof value}`,
    );
  }
  return value;
}

/**
 * Variables syntactically mentioned by an expression, in first-encounter order
 * with duplicates collapsed.
 *
 * This underpins the projection optimisation in contradiction search: a rule's
 * firing depends only on the variables it mentions, so pairs of rules can be
 * searched over a projected subspace without losing completeness.
 */
export function mentionedVars(expr: Expr): readonly string[] {
  const seen = new Set<string>();
  collect(expr, seen);
  return [...seen];
}

function collect(expr: Expr, into: Set<string>): void {
  switch (expr.node) {
    case 'atom':
      into.add(expr.atom.var);
      return;
    case 'and':
    case 'or':
      for (const sub of expr.of) collect(sub, into);
      return;
    case 'not':
      collect(expr.of, into);
      return;
  }
}
