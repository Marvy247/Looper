/**
 * Rendering findings for humans.
 *
 * A pure function from report to text: no I/O, no colour codes unless asked, so
 * output is snapshot-testable and identical in a terminal, a file, and CI.
 *
 * The guiding principle is that a reader must be able to check a finding against
 * the source text without trusting Loophole. So every contradiction prints the
 * scenario in the policy's own vocabulary, then what each clause says the outcome
 * is, then the clause verbatim. Nothing requires the reader to know what a prime
 * implicant is.
 */

import type { AnalysisReport, Finding, ScenarioCondition } from '../core/analyzer/findings.js';
import type { Literal, PolicyModel, VarDecl } from '../core/ir/types.js';

export interface RenderOptions {
  /** Include the full verbatim quote rather than a single trimmed line. */
  readonly fullQuotes?: boolean;
  /** Characters before a quote is trimmed, when `fullQuotes` is false. */
  readonly quoteWidth?: number;
}

/**
 * Clause coverage, described structurally rather than imported from the extraction layer.
 *
 * Keeping the shape local means the report module has no dependency on extraction, which
 * matters because reports must render for hand-authored models too — where no coverage
 * figure exists at all.
 */
export interface CoverageSummary {
  readonly segments: number;
  readonly covered: number;
  readonly unmodelled: readonly { readonly label: string }[];
}

export interface ApprovalSummary {
  readonly state: 'approved' | 'unapproved' | 'incomplete';
  readonly detail: string;
}

export interface ReportContext {
  readonly coverage?: CoverageSummary;
  readonly approval?: ApprovalSummary;
}

export function renderReport(
  model: PolicyModel,
  report: AnalysisReport,
  verifiedCount: number,
  options: RenderOptions = {},
  context: ReportContext = {},
): string {
  const out: string[] = [];
  const decls = new Map<string, VarDecl>([...model.vars, ...model.decisions].map((d) => [d.name, d]));

  const contradictions = report.findings.filter((f) => f.kind === 'contradiction');
  const gaps = report.findings.filter((f) => f.kind === 'gap');
  const overlaps = report.findings.filter((f) => f.kind === 'resolvedOverlap');

  out.push('Loophole — policy consistency report');
  out.push('');

  // An unreviewed model is stated before any finding, because it qualifies every one of
  // them: findings derived from unreviewed rules are only as good as the extraction.
  if (context.approval !== undefined && context.approval.state !== 'approved') {
    out.push(`  !! ${context.approval.detail}`);
    out.push('     Findings below are only as reliable as the rules they came from.');
    out.push('');
  }

  out.push(`  Policy   ${model.docs[0]?.title ?? '(untitled)'}`);
  out.push(
    `  Space    ${formatCount(report.stats.spaceSize)} scenarios across ${model.vars.length} variables`,
  );
  out.push(`  Clauses  ${model.rules.length} modelled`);
  out.push('');

  if (report.findings.length === 0) {
    out.push('No contradictions and no gaps found.');
    out.push('');
    out.push(...renderSearchSummary(report, verifiedCount, context));
    return out.join('\n');
  }

  const confident = (f: Finding): boolean => !f.needsReview;

  if (contradictions.length > 0) {
    out.push(...section('CONTRADICTIONS', contradictions.filter(confident), (f, i) =>
      renderContradiction(model, decls, f, i, report, options),
    ));
  }

  if (gaps.length > 0) {
    out.push(...section('GAPS', gaps.filter(confident), (f, i) =>
      renderGap(model, decls, f, i, report),
    ));
  }

  if (overlaps.length > 0) {
    out.push(...section('RESOLVED OVERLAPS', overlaps.filter(confident), (f, i) =>
      renderOverlap(decls, f, i),
    ));
  }

  // Requirement R6.1: findings that depend on a clause the extractor was unsure
  // about are reported separately, but never suppressed.
  const review = report.findings.filter((f) => f.needsReview);
  if (review.length > 0) {
    out.push('NEEDS REVIEW');
    out.push('');
    out.push(
      '  These findings depend on clauses the extractor was not confident about.',
    );
    out.push('  Check the quoted text before acting on them.');
    out.push('');
    review.forEach((f, i) => {
      const unconfident = f.unconfidentRules
        .map((r) => `${r.id} (${(r.confidence * 100).toFixed(0)}% confident)`)
        .join(', ');
      out.push(`  ${i + 1}. ${f.kind} involving ${f.ruleIds.join(' and ') || 'no clause'}`);
      out.push(`     unconfident: ${unconfident}`);
      out.push(`     ${describeScenario(decls, f.scenario, ' / ')}`);
      out.push('');
    });
  }

  out.push(...renderSearchSummary(report, verifiedCount, context));
  return out.join('\n');
}

function section(
  title: string,
  findings: readonly Finding[],
  render: (f: Finding, index: number) => readonly string[],
): readonly string[] {
  if (findings.length === 0) return [];
  const out = [`${title} (${findings.length})`, ''];
  findings.forEach((f, i) => out.push(...render(f, i)));
  return out;
}

function renderContradiction(
  model: PolicyModel,
  decls: Map<string, VarDecl>,
  finding: Finding,
  index: number,
  report: AnalysisReport,
  options: RenderOptions,
): readonly string[] {
  const out: string[] = [];
  const field = finding.decisionField ?? '(unknown)';
  const fieldLabel = decls.get(field)?.description ?? field;
  const clauses = finding.quotes.map((q) => q.clause);

  out.push(`  ${index + 1}. Clauses ${clauses.join(' and ')} disagree on ${fieldLabel}.`);
  out.push('');
  out.push('     When all of the following hold:');
  for (const condition of finding.scenario) {
    out.push(`       - ${describeCondition(decls, condition)}`);
  }
  if (finding.scenario.length === 0) out.push('       - (any scenario)');
  out.push('');

  // What each clause actually says, which is what makes the collision concrete.
  for (const ruleId of finding.ruleIds) {
    const rule = model.rules.find((r) => r.id === ruleId);
    if (rule === undefined) continue;
    const outcome = rule.then[field];
    out.push(
      `     ${rule.source.clause} says ${field} = ${formatValue(outcome)}`,
    );
    out.push(`       ${formatQuote(rule.source.quote, options)}`);
    out.push('');
  }

  out.push(`     ${affects(finding, report)}`);
  out.push('');
  return out;
}

function renderGap(
  model: PolicyModel,
  decls: Map<string, VarDecl>,
  finding: Finding,
  index: number,
  report: AnalysisReport,
): readonly string[] {
  const out: string[] = [];
  const field = finding.decisionField;
  const label = field === null ? '(unknown)' : decls.get(field)?.description ?? field;

  if (finding.scenario.length === 0) {
    // No rule anywhere assigns this field, so the omission is unconditional.
    out.push(`  ${index + 1}. Nothing in the policy determines ${label}.`);
    out.push('');
    out.push(`     ${affects(finding, report)}`);
    out.push('');
    return out;
  }

  out.push(`  ${index + 1}. Nothing determines ${label} when:`);
  for (const condition of finding.scenario) {
    out.push(`       - ${describeCondition(decls, condition)}`);
  }
  out.push('');
  out.push(`     ${affects(finding, report)}`);
  out.push('');
  return out;
}

function renderOverlap(
  decls: Map<string, VarDecl>,
  finding: Finding,
  index: number,
): readonly string[] {
  const field = finding.decisionField ?? '(unknown)';
  return [
    `  ${index + 1}. Clauses ${finding.quotes.map((q) => q.clause).join(' and ')} both apply to ${field}, ` +
      'but the policy states which takes precedence.',
    `     ${describeScenario(decls, finding.scenario, ' / ')}`,
    '',
  ];
}

function affects(finding: Finding, report: AnalysisReport): string {
  const total = report.stats.spaceSize;
  if (total === null || total === 0) return `Affects ${formatCount(finding.witnessCount)} scenarios.`;
  const pct = (finding.witnessCount / total) * 100;
  const shown = pct < 0.1 ? '<0.1' : pct.toFixed(pct < 10 ? 1 : 0);
  return `Affects ${formatCount(finding.witnessCount)} of ${formatCount(total)} scenarios (${shown}%).`;
}

function renderSearchSummary(
  report: AnalysisReport,
  verifiedCount: number,
  context: ReportContext,
): readonly string[] {
  const s = report.stats;
  const out: string[] = ['SEARCH', ''];

  out.push(
    `  Rule pairs      ${s.rulePairsTotal} examined, ${s.rulePairsSearched} searched, ` +
      `${s.rulePairsWithoutConflictFields} cannot disagree, ` +
      `${s.rulePairsResolvedByPrecedence} resolved by precedence`,
  );
  out.push(`  Assignments     ${formatCount(s.assignmentsEvaluated)} evaluated`);

  // Completeness is stated explicitly, and a truncated search is never described
  // as complete (requirements R2.2 and R2.5).
  out.push(
    s.contradictionSearchComplete
      ? '  Contradictions  exhaustive - no others exist in this model'
      : '  Contradictions  PARTIAL - other contradictions may exist',
  );
  out.push(
    s.gapSearchComplete
      ? '  Gaps            exhaustive - 100% of the scenario space examined'
      : `  Gaps            PARTIAL - ${(s.gapFractionExplored * 100).toFixed(1)}% of the scenario space examined; ` +
          'findings are sound but others may exist',
  );

  // Coverage belongs beside completeness, because an exhaustive search of a partial model is
  // not an exhaustive search of the policy — conflating the two would be the most misleading
  // thing this report could do.
  const coverage = context.coverage;
  if (coverage !== undefined) {
    const complete = coverage.covered === coverage.segments;
    out.push(
      complete
        ? `  Clause coverage every clause modelled (${coverage.covered} of ${coverage.segments})`
        : `  Clause coverage ${coverage.covered} of ${coverage.segments} clauses modelled - ` +
            'the search is exhaustive over the model, not over the policy',
    );
    if (!complete) {
      const labels = coverage.unmodelled.map((u) => u.label);
      const shown = labels.slice(0, 8).join(', ');
      out.push(
        `                  unmodelled: ${shown}${labels.length > 8 ? `, and ${labels.length - 8} more` : ''}`,
      );
    }
  }

  out.push(
    `  Verification    ${verifiedCount} of ${report.findings.length} findings independently re-verified`,
  );
  out.push('');
  return out;
}

// --- value formatting -----------------------------------------------------

function describeScenario(
  decls: Map<string, VarDecl>,
  scenario: readonly ScenarioCondition[],
  separator: string,
): string {
  if (scenario.length === 0) return '(any scenario)';
  return scenario.map((c) => describeCondition(decls, c)).join(separator);
}

/**
 * Render one condition in the policy's own vocabulary.
 *
 * `dayOffset` variables read in day-relative language (requirement R4.4): "day 31
 * to 40" rather than "returnDay = 31..40". Booleans read as yes/no, because the
 * descriptions are phrased as statements about a scenario.
 */
function describeCondition(decls: Map<string, VarDecl>, condition: ScenarioCondition): string {
  const decl = decls.get(condition.var);
  const label = decl?.description ?? condition.var;
  const isDay = decl?.type.kind === 'dayOffset';

  switch (condition.kind) {
    case 'eq': {
      if (isDay) return `${label}: day ${formatValue(condition.value)}`;
      if (typeof condition.value === 'boolean') return `${label}: ${condition.value ? 'yes' : 'no'}`;
      return `${label}: ${formatValue(condition.value)}`;
    }
    case 'oneOf': {
      const values = condition.values.map((v) => formatValue(v)).join(' or ');
      return `${label}: ${values}`;
    }
    case 'range': {
      if (isDay) return `${label}: day ${condition.min} to ${condition.max}`;
      return `${label}: ${condition.min} to ${condition.max}`;
    }
  }
}

function formatValue(value: Literal | undefined): string {
  if (value === undefined) return '(unset)';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

function formatCount(n: number | null): string {
  if (n === null) return 'more than 2^53';
  return n.toLocaleString('en-US');
}

/**
 * Elide the middle of a long quote, never the end.
 *
 * Trimming the tail hides exactly the words that usually matter. Reg. 30(4) and (6) are identical
 * for their first hundred characters and differ only at "the last of the goods" versus "the first
 * of the goods" — so a tail trim renders the two quotes indistinguishable and the reader cannot
 * see why they conflict. Keeping both ends preserves the clause's opening and its operative words,
 * which is what self-verifiable output requires.
 */
function formatQuote(quote: string, options: RenderOptions): string {
  const collapsed = quote.replace(/\s+/g, ' ').trim();
  if (options.fullQuotes === true) return `"${collapsed}"`;

  const width = options.quoteWidth ?? 160;
  if (collapsed.length <= width) return `"${collapsed}"`;

  const ellipsis = ' ... ';
  const keep = width - ellipsis.length;
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;

  return `"${collapsed.slice(0, head).trimEnd()}${ellipsis}${collapsed.slice(-tail).trimStart()}"`;
}
