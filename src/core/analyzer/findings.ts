/**
 * Findings: what the analyzer reports.
 *
 * A finding describes one defect, not one witness. Many assignments may exhibit
 * the same collision; collapsing them is what keeps a report short enough to act
 * on, and the retained count is what makes severity visible.
 */

import type { Literal, SourceRef } from '../ir/types.js';

export type FindingKind = 'contradiction' | 'gap' | 'resolvedOverlap';

/**
 * One condition in a minimized scenario.
 *
 * Equality alone is not enough. A gap covering days 31 to 40 would otherwise be
 * reported as ten near-identical findings, which is precisely the report noise
 * that makes a tool unusable. Sets and ranges let one finding describe one defect,
 * and they let a scenario read the way a person would say it: "after day 30, paid
 * by store credit".
 */
export type ScenarioCondition =
  | { readonly var: string; readonly kind: 'eq'; readonly value: Literal }
  | { readonly var: string; readonly kind: 'oneOf'; readonly values: readonly Literal[] }
  | { readonly var: string; readonly kind: 'range'; readonly min: number; readonly max: number };

/** Values of `decl`'s domain permitted by `condition`. */
export function conditionValues(
  condition: ScenarioCondition,
  domain: readonly Literal[],
): readonly Literal[] {
  switch (condition.kind) {
    case 'eq':
      return [condition.value];
    case 'oneOf':
      return condition.values;
    case 'range':
      return domain.filter(
        (v) => typeof v === 'number' && v >= condition.min && v <= condition.max,
      );
  }
}

export function satisfiesCondition(condition: ScenarioCondition, value: Literal): boolean {
  switch (condition.kind) {
    case 'eq':
      return value === condition.value;
    case 'oneOf':
      return condition.values.includes(value);
    case 'range':
      return typeof value === 'number' && value >= condition.min && value <= condition.max;
  }
}

export interface Finding {
  readonly kind: FindingKind;
  /** Sorted rule ids. Empty for gaps. */
  readonly ruleIds: readonly string[];
  /** The decision field in conflict. Null for gaps. */
  readonly decisionField: string | null;
  /** Minimized partial assignment: omitted variables are irrelevant. */
  readonly scenario: readonly ScenarioCondition[];
  /** Assignments within the searched space that exhibit this finding. */
  readonly witnessCount: number;
  readonly needsReview: boolean;
  readonly unconfidentRules: readonly { readonly id: string; readonly confidence: number }[];
  /** Verbatim source references, one per involved rule. */
  readonly quotes: readonly SourceRef[];
}

export interface AnalysisStats {
  /** Exact scenario space size, or null when it exceeds MAX_SAFE_INTEGER. */
  readonly spaceSize: number | null;
  readonly rulePairsTotal: number;
  /** Pairs skipped because precedence resolves them. */
  readonly rulePairsResolvedByPrecedence: number;
  /** Pairs skipped because they cannot disagree on any decision field. */
  readonly rulePairsWithoutConflictFields: number;
  /** Pairs that required an actual projected search. */
  readonly rulePairsSearched: number;
  readonly assignmentsEvaluated: number;
  /**
   * True when every rule pair was searched exhaustively over its projected
   * subspace. When true, the absence of further contradictions is proven.
   */
  readonly contradictionSearchComplete: boolean;
  /** True when the full assignment space was enumerated for gap detection. */
  readonly gapSearchComplete: boolean;
  /** Fraction of the assignment space examined for gaps, in (0, 1]. */
  readonly gapFractionExplored: number;
}

export interface AnalysisReport {
  readonly findings: readonly Finding[];
  readonly stats: AnalysisStats;
}

const KIND_RANK: Record<FindingKind, number> = {
  contradiction: 0,
  gap: 1,
  resolvedOverlap: 2,
};

export function renderScenarioKey(scenario: readonly ScenarioCondition[]): string {
  return scenario
    .map((c) => {
      switch (c.kind) {
        case 'eq':
          return `${c.var}=${JSON.stringify(c.value)}`;
        case 'oneOf':
          return `${c.var}in[${c.values.map((v) => JSON.stringify(v)).join(',')}]`;
        case 'range':
          return `${c.var}=${c.min}..${c.max}`;
      }
    })
    .join('&');
}

/**
 * Total order over findings.
 *
 * Every component is derived from finding content, never from map iteration
 * order, so output is byte-identical across runs (requirement R5.2).
 */
export function compareFindings(a: Finding, b: Finding): number {
  const byKind = KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (byKind !== 0) return byKind;

  // Most-witnessed first: a collision spanning a wide region is more urgent.
  const byCount = b.witnessCount - a.witnessCount;
  if (byCount !== 0) return byCount;

  const byRules = a.ruleIds.join(',').localeCompare(b.ruleIds.join(','));
  if (byRules !== 0) return byRules;

  const byField = (a.decisionField ?? '').localeCompare(b.decisionField ?? '');
  if (byField !== 0) return byField;

  return renderScenarioKey(a.scenario).localeCompare(renderScenarioKey(b.scenario));
}
