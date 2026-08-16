/**
 * Counterexample minimization.
 *
 * A minimal counterexample is a prime implicant of the condition being witnessed:
 * the smallest set of conditions that still guarantees it. That framing gives
 * "minimal" a definition we can test and defend, rather than an ad-hoc loop that
 * removes things until something breaks.
 *
 * Each variable is widened as far as it will go — released entirely if the
 * condition holds for its whole domain, otherwise narrowed to the set or range of
 * values for which it holds. Widening beats plain release for report quality: it
 * turns ten findings about days 31 to 40 into one finding about "after day 30".
 *
 * Every widening is verified across the **full cross product** of everything
 * widened so far, so it is proven rather than sampled. Verification is what makes
 * the claim "the omitted variables do not matter" sound; computing each variable's
 * candidate set independently would not be, because conditions can couple
 * variables together.
 *
 * Greedy traversal in declaration order yields *a* prime implicant, not
 * necessarily the smallest. Computing a minimum-size implicant is expensive, so
 * minimality is deliberately scoped to the traversal order and documented as such
 * rather than implying global optimality.
 */

import { domainOf } from '../ir/domain.js';
import type { Assignment, Literal, VarDecl } from '../ir/types.js';
import { satisfiesCondition, type ScenarioCondition } from './findings.js';

/**
 * Upper bound on the cross product explored when verifying a widening.
 *
 * When accepting a candidate would exceed this, the variable is left pinned to its
 * witness value. That yields a more verbose scenario but never an unsound one:
 * degrading toward verbosity rather than toward false claims is the right
 * direction for this product.
 */
export const DEFAULT_WIDENING_CAP = 4096;

export interface MinimizeResult {
  readonly scenario: readonly ScenarioCondition[];
  /** Assignments evaluated during minimization, for reporting work done. */
  readonly evaluations: number;
}

interface Candidate {
  readonly decl: VarDecl;
  /** Full domain, in order. */
  readonly domain: readonly Literal[];
  /** Values for which the condition holds with the other variables at witness. */
  readonly holds: readonly Literal[];
  /** Currently accepted value set for this variable. */
  accepted: readonly Literal[];
}

export function minimizeScenario(
  condition: (a: Assignment) => boolean,
  witness: Assignment,
  mentioned: readonly VarDecl[],
  cap: number = DEFAULT_WIDENING_CAP,
): MinimizeResult {
  let evaluations = 0;

  // Pass one: for each variable, the values that keep the condition true while
  // everything else stays at its witness value. This is a lower bound on how far
  // the variable can be widened, and it always contains the witness value.
  const candidates: Candidate[] = [];
  for (const decl of mentioned) {
    const domain = domainOf(decl.type);
    const witnessValue = witness[decl.name];
    if (witnessValue === undefined) continue;

    const holds: Literal[] = [];
    for (const value of domain) {
      evaluations += 1;
      if (condition({ ...witness, [decl.name]: value })) holds.push(value);
    }

    candidates.push({ decl, domain, holds, accepted: [witnessValue] });
  }

  // Pass two: accept each candidate's widened set only if the condition survives
  // every combination of everything accepted so far.
  for (const candidate of candidates) {
    if (candidate.holds.length <= 1) continue; // nothing to widen

    const previous = candidate.accepted;
    candidate.accepted = candidate.holds;

    const size = candidates.reduce((n, c) => n * c.accepted.length, 1);
    if (size > cap) {
      candidate.accepted = previous;
      continue;
    }

    let survives = true;
    for (const assignment of crossProduct(witness, candidates)) {
      evaluations += 1;
      if (!condition(assignment)) {
        survives = false;
        break;
      }
    }
    if (!survives) candidate.accepted = previous;
  }

  const scenario: ScenarioCondition[] = [];
  for (const candidate of candidates) {
    // Accepted across the whole domain: the variable is irrelevant, so omit it.
    if (candidate.accepted.length === candidate.domain.length) continue;
    scenario.push(describe(candidate));
  }

  return { scenario, evaluations };
}

/** Render an accepted value set as the tightest condition that expresses it. */
function describe(candidate: Candidate): ScenarioCondition {
  const name = candidate.decl.name;
  const values = candidate.accepted;

  const only = values[0];
  if (values.length === 1 && only !== undefined) {
    return { var: name, kind: 'eq', value: only };
  }

  // Contiguous run of numbers in domain order renders as a range, which reads far
  // better than an explicit list ("day 31 to 40", not "day one of 31, 32, ...").
  const indices = values.map((v) => candidate.domain.indexOf(v));
  const contiguous = indices.every((idx, i) => i === 0 || idx === (indices[i - 1] ?? -2) + 1);
  const first = values[0];
  const last = values[values.length - 1];

  if (contiguous && typeof first === 'number' && typeof last === 'number') {
    return { var: name, kind: 'range', min: first, max: last };
  }

  return { var: name, kind: 'oneOf', values };
}

function* crossProduct(
  base: Assignment,
  candidates: readonly Candidate[],
): Generator<Assignment> {
  const current: Assignment = { ...base };

  const walk = function* (index: number): Generator<Assignment> {
    if (index >= candidates.length) {
      yield current;
      return;
    }
    const candidate = candidates[index];
    if (candidate === undefined) return;

    for (const value of candidate.accepted) {
      current[candidate.decl.name] = value;
      yield* walk(index + 1);
    }
  };

  yield* walk(0);
}

/** True when `assignment` satisfies every condition in `scenario`. */
export function matchesScenario(
  scenario: readonly ScenarioCondition[],
  assignment: Assignment,
): boolean {
  for (const condition of scenario) {
    const value = assignment[condition.var];
    if (value === undefined) return false;
    if (!satisfiesCondition(condition, value)) return false;
  }
  return true;
}
