/**
 * The search engine: contradictions, resolved overlaps, and gaps.
 *
 * Contradiction search iterates rule *pairs* and searches each pair's projected
 * subspace, which keeps it exhaustive — and therefore its findings proofs — even
 * when the full assignment space is far too large to walk.
 *
 * Gap search is inherently global, because "no rule fires" quantifies over all
 * rules and projection does not apply. This is the one place a budget bites, and
 * reports must distinguish the two rather than labelling a whole run partial.
 */

import { domainSize } from '../ir/domain.js';
import { evalExpr, mentionedVars } from '../ir/eval.js';
import type { Assignment, Literal, Rule, VarDecl } from '../ir/types.js';
import type { ValidatedModel } from '../ir/validate.js';
import type { Finding, ScenarioCondition } from './findings.js';
import { renderScenarioKey } from './findings.js';
import { matchesScenario, minimizeScenario, DEFAULT_WIDENING_CAP } from './minimize.js';
import { assignmentAt, completions, projectedAssignments, selectVars, subspaceSize } from './project.js';

export interface SearchOptions {
  /** Maximum assignments to evaluate during gap search. */
  readonly gapBudget?: number;
  readonly wideningCap?: number;
}

export const DEFAULT_GAP_BUDGET = 2_000_000;

export interface SearchCounters {
  rulePairsTotal: number;
  rulePairsResolvedByPrecedence: number;
  rulePairsWithoutConflictFields: number;
  rulePairsSearched: number;
  assignmentsEvaluated: number;
}

/**
 * Decision fields that both rules assign, with differing literals.
 *
 * Checked before any search: it is O(fields) and eliminates most rule pairs in a
 * real policy outright, since most pairs simply talk about different decisions.
 */
export function conflictFields(a: Rule, b: Rule): readonly string[] {
  const out: string[] = [];
  for (const [field, value] of Object.entries(a.then)) {
    const other = b.then[field];
    if (other !== undefined && other !== value) out.push(field);
  }
  return out.sort();
}

function unconfident(rules: readonly Rule[]): readonly { id: string; confidence: number }[] {
  return rules
    .filter((r) => r.needsReview)
    .map((r) => ({ id: r.id, confidence: r.confidence }));
}

/**
 * Scale a count of projected witnesses up to the full assignment space.
 *
 * Without this, `witnessCount` would not be comparable between pairs that mention
 * different numbers of variables, and the ordering that uses it would be
 * meaningless. The multiplier is exact: it is the product of the domains of the
 * variables the projection left out.
 */
function scaleToFullSpace(
  projectedWitnesses: number,
  allVars: readonly VarDecl[],
  projectedNames: readonly string[],
): number {
  const inProjection = new Set(projectedNames);
  let multiplier = 1;
  for (const v of allVars) {
    if (inProjection.has(v.name)) continue;
    const size = domainSize(v.type);
    if (size === 0) return 0;
    if (multiplier > Number.MAX_SAFE_INTEGER / size) return Number.MAX_SAFE_INTEGER;
    multiplier *= size;
  }
  if (projectedWitnesses > Number.MAX_SAFE_INTEGER / multiplier) return Number.MAX_SAFE_INTEGER;
  return projectedWitnesses * multiplier;
}

export function searchContradictions(
  validated: ValidatedModel,
  counters: SearchCounters,
  options: SearchOptions = {},
): readonly Finding[] {
  const { model, closure } = validated;
  const cap = options.wideningCap ?? DEFAULT_WIDENING_CAP;
  const findings: Finding[] = [];

  for (let i = 0; i < model.rules.length; i += 1) {
    for (let j = i + 1; j < model.rules.length; j += 1) {
      const a = model.rules[i];
      const b = model.rules[j];
      if (a === undefined || b === undefined) continue;

      counters.rulePairsTotal += 1;

      const fields = conflictFields(a, b);
      if (fields.length === 0) {
        counters.rulePairsWithoutConflictFields += 1;
        continue;
      }

      // Deviation from the design, deliberate: the search runs *before* the
      // precedence check rather than after. The design ordered precedence first
      // for speed, but that would let us report a resolved overlap between rules
      // that can never co-fire — a statement with no witness behind it. Since
      // `conflictFields` already eliminates most pairs for free, the cost is small
      // and every reported item now has a real witness (requirement R1.4).
      const names = [...new Set([...mentionedVars(a.when), ...mentionedVars(b.when)])];
      const mentioned = selectVars(model.vars, names);

      counters.rulePairsSearched += 1;

      const bothFire = (assignment: Assignment): boolean =>
        evalExpr(a.when, assignment) && evalExpr(b.when, assignment);

      let firstWitness: Assignment | null = null;
      let projectedWitnesses = 0;

      for (const assignment of projectedAssignments(model.vars, names)) {
        counters.assignmentsEvaluated += 1;
        if (!bothFire(assignment)) continue;
        projectedWitnesses += 1;
        if (firstWitness === null) firstWitness = { ...assignment };
      }

      if (firstWitness === null) continue; // the rules cannot both fire

      const resolved = closure.overrides(a.id, b.id) || closure.overrides(b.id, a.id);
      if (resolved) counters.rulePairsResolvedByPrecedence += 1;

      const { scenario, evaluations } = minimizeScenario(bothFire, firstWitness, mentioned, cap);
      counters.assignmentsEvaluated += evaluations;

      const witnessCount = scaleToFullSpace(projectedWitnesses, model.vars, names);

      // Sorted by rule id so that output depends only on content, never on the
      // order rules happen to appear in the input. `ruleIds` is sorted too, and the
      // two must stay aligned or a reader cannot tell which quote belongs to which
      // rule.
      const ordered = [a, b].slice().sort((x, y) => x.id.localeCompare(y.id));
      const ruleIds = ordered.map((r) => r.id);
      const quotes = ordered.map((r) => r.source);

      for (const field of fields) {
        findings.push({
          kind: resolved ? 'resolvedOverlap' : 'contradiction',
          ruleIds,
          decisionField: field,
          scenario,
          witnessCount,
          needsReview: a.needsReview || b.needsReview,
          unconfidentRules: unconfident(ordered),
          quotes,
        });
      }
    }
  }

  return findings;
}

export interface GapSearchResult {
  readonly findings: readonly Finding[];
  readonly complete: boolean;
  readonly fractionExplored: number;
}

/**
 * Find decision fields no rule answers.
 *
 * A gap is a scenario in which some **decision field** is left unassigned — not, as originally
 * specified, a scenario in which no rule fires at all. That first definition was too weak: any
 * policy containing an unconditional duty always has *some* rule firing, so an unanswered field
 * went unreported entirely. The reg. 34 exercise exposed it (docs/extraction-log.md), and it is
 * the difference between noticing a missing clause and missing it.
 *
 * Each field is searched independently against only the rules that assign it, which also makes
 * the finding actionable: the report can name the decision that has no answer.
 *
 * Uncovered assignments are merged into regions as they are discovered: each new one is tested
 * against the regions already found and only minimized if it falls outside all of them, so the
 * report carries one entry per region rather than one per assignment (requirement R3.4).
 */
export function searchGaps(
  validated: ValidatedModel,
  counters: SearchCounters,
  options: SearchOptions = {},
): GapSearchResult {
  const { model, spaceSize } = validated;
  const budget = options.gapBudget ?? DEFAULT_GAP_BUDGET;
  const cap = options.wideningCap ?? DEFAULT_WIDENING_CAP;

  if (model.decisions.length === 0 || model.vars.length === 0) {
    return { findings: [], complete: true, fractionExplored: 1 };
  }

  const allVars = model.vars;
  const findings: Finding[] = [];
  let complete = true;
  let fractionExplored = 1;

  for (const decision of model.decisions) {
    const answering = model.rules.filter((r) => decision.name in r.then);

    // Nothing anywhere assigns this field, so the whole space is a gap. Enumerating it to say so
    // would waste the work and produce a worse report line.
    if (answering.length === 0) {
      findings.push({
        kind: 'gap',
        ruleIds: [],
        decisionField: decision.name,
        scenario: [],
        witnessCount: spaceSize ?? 0,
        needsReview: false,
        unconfidentRules: [],
        quotes: [],
      });
      continue;
    }

    const unanswered = (assignment: Assignment): boolean => {
      for (const rule of answering) {
        if (evalExpr(rule.when, assignment)) return false;
      }
      return true;
    };

    const regions: { scenario: readonly ScenarioCondition[]; count: number }[] = [];
    const byKey = new Map<string, { scenario: readonly ScenarioCondition[]; count: number }>();

    const record = (assignment: Assignment): void => {
      for (const region of regions) {
        if (matchesScenario(region.scenario, assignment)) {
          region.count += 1;
          return;
        }
      }
      const { scenario, evaluations } = minimizeScenario(unanswered, assignment, allVars, cap);
      counters.assignmentsEvaluated += evaluations;

      const key = renderScenarioKey(scenario);
      const existing = byKey.get(key);
      if (existing !== undefined) {
        existing.count += 1;
        return;
      }
      const region = { scenario, count: 1 };
      regions.push(region);
      byKey.set(key, region);
    };

    let explored = 0;

    if (spaceSize === null || spaceSize > budget) {
      // Stride deterministically through the space so coverage is spread evenly and
      // reproducible. Findings remain sound; their absence proves nothing.
      complete = false;
      const total = spaceSize ?? Number.MAX_SAFE_INTEGER;
      const stride = Math.max(1, Math.ceil(total / budget));
      for (let index = 0; index < total; index += stride) {
        const assignment = assignmentAt(allVars, index);
        if (assignment === null) break;
        counters.assignmentsEvaluated += 1;
        explored += 1;
        if (unanswered(assignment)) record(assignment);
      }
    } else {
      for (const assignment of completions({}, allVars)) {
        counters.assignmentsEvaluated += 1;
        explored += 1;
        if (unanswered(assignment)) record(assignment);
      }
    }

    const denominator = spaceSize === null ? Number.MAX_SAFE_INTEGER : spaceSize;
    if (denominator > 0) {
      fractionExplored = Math.min(fractionExplored, Math.min(1, explored / denominator));
    }

    for (const region of regions) {
      findings.push({
        kind: 'gap',
        ruleIds: [],
        decisionField: decision.name,
        scenario: region.scenario,
        witnessCount: region.count,
        needsReview: false,
        unconfidentRules: [],
        quotes: [],
      });
    }
  }

  return { findings, complete, fractionExplored };
}

/** Re-export for the verifier, which must not depend on search internals. */
export type { Literal, Assignment };
export { subspaceSize };
