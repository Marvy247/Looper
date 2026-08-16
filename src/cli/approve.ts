/**
 * `loophole approve` — review extracted rules against the source text.
 *
 * The gate that makes a human accountable for the model. Each rule is shown beside the words
 * it came from, because the only way to judge a rule is to read what it claims to represent.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { deserialize } from '../core/ir/serialize.js';
import { validateModel } from '../core/ir/validate.js';
import {
  approvalStatus,
  emptyApprovals,
  parseApprovals,
  recordDecision,
  serializeApprovals,
  type ApprovalFile,
} from '../extraction/approvals.js';
import { EXIT } from './exit.js';
import type { Writer } from './check.js';

export interface ApproveCliOptions {
  readonly modelPath: string;
  /** Report status and exit, without prompting. */
  readonly statusOnly: boolean;
}

export type Prompt = (question: string) => Promise<string>;

function sidecarPath(modelPath: string): string {
  return `${modelPath.replace(/\.loophole\.json$|\.json$/, '')}.approvals.json`;
}

export async function runApprove(
  options: ApproveCliOptions,
  out: Writer,
  errOut: Writer,
  prompt: Prompt,
): Promise<number> {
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
    return EXIT.BAD_INPUT;
  }
  const validation = validateModel(parsed.value);
  if (!validation.ok) {
    errOut(`loophole: model failed validation (${validation.error.length} problems)\n`);
    return EXIT.BAD_INPUT;
  }
  const model = validation.value.model;

  const path = sidecarPath(options.modelPath);
  let file: ApprovalFile = emptyApprovals();
  if (existsSync(path)) {
    const existing = parseApprovals(readFileSync(path, 'utf8'));
    if (!existing.ok) {
      errOut(`loophole: ${path} is unreadable: ${existing.error.message}\n`);
      return EXIT.BAD_INPUT;
    }
    file = existing.value;
  }

  const status = approvalStatus(model, file);

  out(`Model     ${options.modelPath}\n`);
  out(`Approvals ${existsSync(path) ? path : '(none yet)'}\n`);
  out(`Rules     ${model.rules.length}\n`);
  out(
    `Status    ${status.approved ? 'fully reviewed' : 'not fully reviewed'} — ` +
      `${status.missing.length} unreviewed, ${status.stale.length} stale, ${status.rejected.length} rejected\n`,
  );
  if (status.stale.length > 0) {
    // Kept on one line: hard-wrapping prose splits phrases across newlines, which defeats both
    // a reader grepping the output and a test asserting on it.
    out('\nStale approvals were recorded against an earlier version of the document and no longer apply.\n');
    out('Those rules must be reviewed again.\n');
  }
  out('\n');

  if (options.statusOnly) return status.approved ? EXIT.CLEAN : EXIT.FINDINGS;
  if (status.approved) {
    out('Nothing to review.\n');
    return EXIT.CLEAN;
  }

  const docs = new Map(model.docs.map((d) => [d.id, d]));
  const pending = new Set([...status.missing, ...status.stale]);
  let current = file;
  let reviewed = 0;

  for (const rule of model.rules) {
    if (!pending.has(rule.id)) continue;

    const doc = docs.get(rule.source.docId);
    if (doc === undefined) {
      errOut(`loophole: rule "${rule.id}" cites unknown document "${rule.source.docId}"\n`);
      return EXIT.BAD_INPUT;
    }

    out('─'.repeat(78) + '\n');
    out(`Rule      ${rule.id}   clause ${rule.source.clause}\n`);
    out(
      `Confidence ${(rule.confidence * 100).toFixed(0)}%${rule.needsReview ? '  (flagged for review)' : ''}\n`,
    );
    out('\nThe clause says:\n');
    out(`  "${rule.source.quote}"\n`);
    out('\nThe rule claims:\n');
    out(`  when  ${JSON.stringify(rule.when)}\n`);
    out(`  then  ${JSON.stringify(rule.then)}\n`);
    out('\n');

    const answer = (await prompt('[a]ccept  [r]eject  [s]kip  [q]uit: ')).trim().toLowerCase();

    if (answer === 'q') break;
    if (answer === 's' || answer === '') continue;

    if (answer === 'a') {
      const recorded = recordDecision(current, {
        rule,
        documentText: doc.text,
        decision: 'accept',
        recordedAt: new Date().toISOString(),
      });
      if (!recorded.ok) {
        errOut(`loophole: ${recorded.error.message}\n`);
        return EXIT.BAD_INPUT;
      }
      current = recorded.value;
      reviewed += 1;
      continue;
    }

    if (answer === 'r') {
      const reason = (await prompt('Reason: ')).trim();
      const recorded = recordDecision(current, {
        rule,
        documentText: doc.text,
        decision: 'reject',
        reason,
        recordedAt: new Date().toISOString(),
      });
      if (!recorded.ok) {
        // A rejection without a reason is refused rather than stored: the reason is the only
        // record of why the extractor was wrong.
        errOut(`loophole: ${recorded.error.message}; rule "${rule.id}" left unreviewed\n`);
        continue;
      }
      current = recorded.value;
      reviewed += 1;
      continue;
    }

    out(`Unrecognised answer "${answer}"; leaving rule "${rule.id}" unreviewed.\n`);
  }

  if (reviewed === 0) {
    out('\nNo decisions recorded.\n');
    return EXIT.FINDINGS;
  }

  try {
    writeFileSync(path, serializeApprovals(current), 'utf8');
  } catch (cause) {
    errOut(`loophole: cannot write ${path}: ${message(cause)}\n`);
    return EXIT.BAD_INPUT;
  }

  const after = approvalStatus(model, current);
  out(`\nRecorded ${reviewed} decision(s) in ${path}\n`);
  out(
    after.approved
      ? 'This model is now fully reviewed.\n'
      : `Still outstanding: ${after.missing.length} unreviewed, ${after.stale.length} stale.\n`,
  );
  return after.approved ? EXIT.CLEAN : EXIT.FINDINGS;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
