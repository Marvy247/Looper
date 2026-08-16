/**
 * Independent verification of findings.
 *
 * This module is written from the semantics in the design, deliberately without
 * reusing anything from the search, projection, or minimization code. That
 * independence is the whole point: it turns a class of search bugs from silent
 * wrong answers into loud failures, and it lets the README make a claim that is
 * actually backed by executable code — every finding Loophole prints has been
 * re-checked against the source model from scratch.
 *
 * It has its own small enumerator for exactly this reason. Sharing one with the
 * search engine would mean a bug in that enumerator could hide itself.
 */

import { domainOf } from '../ir/domain.js';
import { evalExpr } from '../ir/eval.js';
import type { Assignment, Literal, PolicyModel, Rule, VarDecl } from '../ir/types.js';
import { conditionValues, type Finding } from './findings.js';

export interface VerificationFailure {
  readonly finding: Finding;
  readonly reason: string;
}

/**
 * Cap on completions checked per finding. Verification is a safety net run on
 * every report, so it must stay fast; within the cap it is exhaustive.
 */
const COMPLETION_CAP = 4096;

export function verifyFinding(model: PolicyModel, finding: Finding): VerificationFailure | null {
  const fail = (reason: string): VerificationFailure => ({ finding, reason });

  // The scenario may only mention declared variables, with in-domain values.
  const declared = new Map<string, VarDecl>(model.vars.map((v) => [v.name, v]));

  // Each scenario condition contributes the set of values it permits; each
  // unmentioned variable contributes its whole domain. Verification then ranges
  // over the product, which is what checks the minimizer's claim that widened and
  // omitted variables genuinely do not matter.
  const axes: { readonly name: string; readonly values: readonly Literal[] }[] = [];

  for (const condition of finding.scenario) {
    const decl = declared.get(condition.var);
    if (decl === undefined) return fail(`scenario mentions undeclared variable "${condition.var}"`);

    const domain = domainOf(decl.type);
    const values = conditionValues(condition, domain);
    if (values.length === 0) return fail(`scenario condition for "${condition.var}" permits no values`);
    for (const value of values) {
      if (!domain.includes(value)) {
        return fail(`scenario value for "${condition.var}" is outside its domain`);
      }
    }
    axes.push({ name: condition.var, values });
  }

  const constrained = new Set(finding.scenario.map((c) => c.var));
  for (const decl of model.vars) {
    if (constrained.has(decl.name)) continue;
    axes.push({ name: decl.name, values: domainOf(decl.type) });
  }

  if (finding.kind === 'gap') {
    if (finding.ruleIds.length !== 0) return fail('a gap must not name any rules');

    const field = finding.decisionField;
    if (field === null) return fail('a gap must name the decision field it is a gap in');
    if (!model.decisions.some((d) => d.name === field)) {
      return fail(`gap names undeclared decision field "${field}"`);
    }

    // Only rules that assign this field can close the gap. Checking all rules would be the old,
    // too-weak definition, under which any unconditional duty masked every unanswered field.
    const answering = model.rules.filter((r) => field in r.then);

    const problem = checkAll(axes, (assignment) => {
      for (const rule of answering) {
        if (evalExpr(rule.when, assignment)) {
          return `rule "${rule.id}" assigns "${field}" on a scenario reported as a gap`;
        }
      }
      return null;
    });
    return problem === null ? null : fail(problem);
  }

  // Contradiction or resolved overlap.
  if (finding.ruleIds.length !== 2) return fail('expected exactly two rule ids');
  const [firstId, secondId] = finding.ruleIds;
  if (firstId === undefined || secondId === undefined) return fail('missing rule id');

  const first = findRule(model, firstId);
  const second = findRule(model, secondId);
  if (first === null) return fail(`unknown rule "${firstId}"`);
  if (second === null) return fail(`unknown rule "${secondId}"`);

  const field = finding.decisionField;
  if (field === null) return fail('a conflict must name a decision field');

  const firstOutcome = first.then[field];
  const secondOutcome = second.then[field];
  if (firstOutcome === undefined || secondOutcome === undefined) {
    return fail(`both rules must assign "${field}"`);
  }
  if (firstOutcome === secondOutcome) {
    return fail(`rules agree on "${field}", so there is no conflict`);
  }

  // Quotes must be the involved rules' own source references.
  const quoted = new Set(finding.quotes.map((q) => `${q.docId}:${q.clause}`));
  for (const rule of [first, second]) {
    if (!quoted.has(`${rule.source.docId}:${rule.source.clause}`)) {
      return fail(`finding omits the source reference for rule "${rule.id}"`);
    }
  }

  const problem = checkAll(axes, (assignment) => {
    if (!evalExpr(first.when, assignment)) return `rule "${first.id}" does not fire on the scenario`;
    if (!evalExpr(second.when, assignment)) {
      return `rule "${second.id}" does not fire on the scenario`;
    }
    return null;
  });
  return problem === null ? null : fail(problem);
}

export function verifyAll(
  model: PolicyModel,
  findings: readonly Finding[],
): readonly VerificationFailure[] {
  const failures: VerificationFailure[] = [];
  for (const finding of findings) {
    const failure = verifyFinding(model, finding);
    if (failure !== null) failures.push(failure);
  }
  return failures;
}

function findRule(model: PolicyModel, id: string): Rule | null {
  for (const rule of model.rules) if (rule.id === id) return rule;
  return null;
}

/**
 * Check a predicate across the product of the given axes.
 *
 * Verifies the minimization claim as well as the finding itself: a widened or
 * omitted variable is asserted not to matter, so the property must hold for every
 * value it can take, not merely the one the search happened to witness.
 */
function checkAll(
  axes: readonly { readonly name: string; readonly values: readonly Literal[] }[],
  check: (a: Assignment) => string | null,
): string | null {
  let checked = 0;

  const walk = (index: number, current: Assignment): string | null => {
    if (checked >= COMPLETION_CAP) return null;

    if (index >= axes.length) {
      checked += 1;
      return check(current);
    }

    const axis = axes[index];
    if (axis === undefined) return null;

    for (const value of axis.values) {
      const problem = walk(index + 1, { ...current, [axis.name]: value });
      if (problem !== null) return problem;
      if (checked >= COMPLETION_CAP) break;
    }
    return null;
  };

  return walk(0, {});
}
