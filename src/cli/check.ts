/**
 * `loophole check` — analyze a compiled model.
 *
 * The default and only offline-guaranteed command: no API key, no network, no configuration.
 */

import { existsSync, readFileSync } from 'node:fs';

import { analyze } from '../core/analyzer/index.js';
import { verifyAll } from '../core/analyzer/verify.js';
import { deserialize } from '../core/ir/serialize.js';
import { validateModel } from '../core/ir/validate.js';
import { approvalStatus, parseApprovals } from '../extraction/approvals.js';
import { coverageReport, segment } from '../extraction/segment.js';
import { renderReport, type ApprovalSummary, type ReportContext } from '../report/render.js';
import { EXIT } from './exit.js';

export interface CheckOptions {
  readonly modelPath: string;
  readonly json: boolean;
  readonly fullQuotes: boolean;
  readonly gapBudget: number | undefined;
}

export function runCheck(options: CheckOptions, out: Writer, errOut: Writer): number {
  let raw: string;
  try {
    raw = readFileSync(options.modelPath, 'utf8');
  } catch (cause) {
    errOut(`loophole: cannot read ${options.modelPath}: ${message(cause)}\n`);
    return EXIT.BAD_INPUT;
  }

  const parsed = deserialize(raw);
  if (!parsed.ok) {
    errOut(`loophole: ${options.modelPath} is not a valid compiled model\n`);
    for (const e of parsed.error) {
      errOut(`  ${e.path === undefined ? '' : `${e.path}: `}${e.message}\n`);
    }
    return EXIT.BAD_INPUT;
  }

  const validation = validateModel(parsed.value);
  if (!validation.ok) {
    errOut(`loophole: model failed validation (${validation.error.length} problems)\n`);
    for (const e of validation.error) errOut(`  [${e.code}] ${e.message}\n`);
    return EXIT.BAD_INPUT;
  }

  const analysisOptions = options.gapBudget === undefined ? {} : { gapBudget: options.gapBudget };
  const report = analyze(validation.value, analysisOptions);

  // Every finding is re-checked before anything is printed. A failure here is a bug in
  // Loophole, not a property of the policy, and must never be presented as a finding.
  const failures = verifyAll(validation.value.model, report.findings);
  if (failures.length > 0) {
    errOut(
      'loophole: INTERNAL ERROR - findings failed independent re-verification.\n' +
        'This is a bug in Loophole. Please report it with the model that triggered it.\n',
    );
    for (const f of failures) errOut(`  ${f.reason}\n`);
    return EXIT.INTERNAL;
  }

  if (options.json) {
    out(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    out(
      `${renderReport(validation.value.model, report, report.findings.length, {
        fullQuotes: options.fullQuotes,
      }, buildContext(options.modelPath, validation.value.model))}\n`,
    );
  }

  // Only contradictions and gaps are defects. A resolved overlap means the policy stated its own
  // priority — that is the document working correctly, and a CI gate must not fail on it. Counting
  // every finding as a failure would make a well-drafted policy indistinguishable from a broken one,
  // which is precisely the distinction this tool exists to draw.
  const defects = report.findings.filter((f) => f.kind !== 'resolvedOverlap').length;
  return defects === 0 ? EXIT.CLEAN : EXIT.FINDINGS;
}

export type Writer = (text: string) => void;

/**
 * Gather the context that qualifies a report: how much of the policy was modelled, and
 * whether the rules were reviewed.
 */
function buildContext(
  modelPath: string,
  model: Parameters<typeof renderReport>[0],
): ReportContext {
  const doc = model.docs[0];

  let coverage: ReportContext['coverage'];
  if (doc !== undefined) {
    const segments = segment(doc.text);
    if (segments.length > 0) {
      coverage = coverageReport(
        segments,
        model.rules.filter((r) => r.source.docId === doc.id).map((r) => r.source.span),
      );
    }
  }

  const approval = approvalSummary(modelPath, model);

  // Built by spreading rather than assigning undefined, so absent context stays genuinely
  // absent under exactOptionalPropertyTypes.
  return {
    ...(coverage === undefined ? {} : { coverage }),
    ...(approval === undefined ? {} : { approval }),
  };
}

/**
 * Describe the review state, or say nothing.
 *
 * A sidecar approvals file is authoritative when present. Absent one, a model whose rules all
 * carry full confidence is treated as hand-authored and no claim is made — warning that a
 * hand-written model is "unapproved" would be noise. But a model containing rules the
 * extractor was unsure about, with no review recorded anywhere, is worth flagging.
 */
function approvalSummary(
  modelPath: string,
  model: Parameters<typeof renderReport>[0],
): ApprovalSummary | undefined {
  const sidecar = modelPath.replace(/\.loophole\.json$|\.json$/, '') + '.approvals.json';

  if (existsSync(sidecar)) {
    const parsed = parseApprovals(readFileSync(sidecar, 'utf8'));
    if (!parsed.ok) {
      return { state: 'unapproved', detail: `approvals file is unreadable: ${parsed.error.message}` };
    }
    const status = approvalStatus(model, parsed.value);
    if (status.approved) return { state: 'approved', detail: 'every rule reviewed and accepted' };

    const parts: string[] = [];
    if (status.missing.length > 0) parts.push(`${status.missing.length} never reviewed`);
    if (status.stale.length > 0) {
      parts.push(`${status.stale.length} reviewed against an earlier version of the document`);
    }
    if (status.rejected.length > 0) parts.push(`${status.rejected.length} rejected but still present`);
    return {
      state: 'incomplete',
      detail: `This model is not fully reviewed: ${parts.join('; ')}.`,
    };
  }

  const unsure = model.rules.filter((r) => r.confidence < 1).length;
  if (unsure > 0) {
    return {
      state: 'unapproved',
      detail:
        `This model appears to have been extracted (${unsure} of ${model.rules.length} rules are ` +
        'below full confidence) and no review has been recorded.',
    };
  }

  return undefined;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
