/**
 * The analyzer entry point.
 *
 * Pure and synchronous: no clock, no randomness, no I/O, no network, no LLM. Given
 * identical IR it produces byte-identical findings including their order, which is
 * what makes committed compiled models reproducible for anyone who clones the
 * repository (requirement R5).
 */

import type { PolicyModel } from '../ir/types.js';
import type { ValidatedModel } from '../ir/validate.js';
import { compareFindings, renderScenarioKey, type AnalysisReport, type Finding } from './findings.js';
import {
  searchContradictions,
  searchGaps,
  DEFAULT_GAP_BUDGET,
  type SearchCounters,
  type SearchOptions,
} from './search.js';
import { verifyAll, type VerificationFailure } from './verify.js';

export function analyze(validated: ValidatedModel, options: SearchOptions = {}): AnalysisReport {
  const counters: SearchCounters = {
    rulePairsTotal: 0,
    rulePairsResolvedByPrecedence: 0,
    rulePairsWithoutConflictFields: 0,
    rulePairsSearched: 0,
    assignmentsEvaluated: 0,
  };

  const conflicts = searchContradictions(validated, counters, options);
  const gaps = searchGaps(validated, counters, options);

  const findings = [...group(conflicts), ...gaps.findings].sort(compareFindings);

  return {
    findings,
    stats: {
      spaceSize: validated.spaceSize,
      rulePairsTotal: counters.rulePairsTotal,
      rulePairsResolvedByPrecedence: counters.rulePairsResolvedByPrecedence,
      rulePairsWithoutConflictFields: counters.rulePairsWithoutConflictFields,
      rulePairsSearched: counters.rulePairsSearched,
      assignmentsEvaluated: counters.assignmentsEvaluated,
      // Contradiction search is always exhaustive over each pair's projected
      // subspace, so its completeness is independent of the gap budget.
      contradictionSearchComplete: true,
      gapSearchComplete: gaps.complete,
      gapFractionExplored: gaps.fractionExplored,
    },
  };
}

/**
 * Collapse witnesses into one finding per defect.
 *
 * The grouping key is (kind, sorted rule ids, decision field). Counts are summed
 * so that severity survives the collapse (requirements R3.1–R3.3).
 */
function group(findings: readonly Finding[]): readonly Finding[] {
  const byKey = new Map<string, Finding>();

  for (const finding of findings) {
    const key = [
      finding.kind,
      finding.ruleIds.join(','),
      finding.decisionField ?? '',
      renderScenarioKey(finding.scenario),
    ].join('|');

    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, finding);
      continue;
    }
    byKey.set(key, { ...existing, witnessCount: existing.witnessCount + finding.witnessCount });
  }

  return [...byKey.values()];
}

/**
 * Analyze and independently re-verify.
 *
 * The CLI uses this rather than `analyze` directly: a verification failure is a
 * bug in Loophole, and it must surface loudly rather than being printed as though
 * it were a genuine finding.
 */
export function analyzeVerified(
  validated: ValidatedModel,
  options: SearchOptions = {},
): { readonly report: AnalysisReport; readonly failures: readonly VerificationFailure[] } {
  const report = analyze(validated, options);
  return { report, failures: verifyAll(validated.model, report.findings) };
}

export { DEFAULT_GAP_BUDGET };
export type { AnalysisReport, Finding, PolicyModel, SearchOptions, VerificationFailure };
