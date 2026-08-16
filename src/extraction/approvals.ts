/**
 * The approval store.
 *
 * Extraction proposes; a human decides. This module records those decisions and, more
 * importantly, decides when a decision has expired.
 *
 * The composite key of rule hash **and** document hash is the whole point. If the source
 * document is amended, every approval recorded against it becomes stale automatically.
 * The failure this prevents is the worst one available to this component: a model that
 * looks reviewed, but was signed off against text that no longer exists.
 *
 * Records live beside the model rather than inside it. Putting them in the `PolicyModel`
 * would inject timestamps into a structure whose only job is to describe a policy, break
 * its byte-stability, and conflate what a policy says with who signed off on it.
 */

import { createHash } from 'node:crypto';

import { canonicalize } from '../core/ir/serialize.js';
import { err, ok, type Result } from '../core/ir/result.js';
import type { PolicyModel, Rule } from '../core/ir/types.js';

export type Decision = 'accept' | 'reject' | 'acceptWithEdit';

export interface ApprovalRecord {
  /** Identity of the rule as reviewed. See `hashRule`. */
  readonly ruleHash: string;
  /** Identity of the document the rule was reviewed against. */
  readonly documentHash: string;
  readonly decision: Decision;
  /** Required for `reject` and `acceptWithEdit`. */
  readonly reason?: string;
  readonly recordedAt: string;
}

export interface ApprovalFile {
  readonly version: 1;
  readonly records: readonly ApprovalRecord[];
}

export const APPROVALS_VERSION = 1;

export function emptyApprovals(): ApprovalFile {
  return { version: APPROVALS_VERSION, records: [] };
}

/**
 * The identity of a rule for approval purposes.
 *
 * Covers what the rule *says* and where it is anchored — condition, outcome, quotation,
 * and span. Deliberately excludes `id`, `confidence` and `needsReview`: those describe how
 * the rule was produced, not what it asserts. Re-running extraction with a different
 * number of passes changes confidence, and it would be wrong to invalidate a human's
 * review because a score moved.
 */
export function hashRule(rule: Rule): string {
  return sha256(
    canonicalize({
      when: rule.when,
      then: rule.then,
      quote: rule.source.quote,
      span: rule.source.span,
    }),
  );
}

export function hashDocument(text: string): string {
  return sha256(text);
}

function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

// --- recording -------------------------------------------------------------

export interface RecordDecisionInput {
  readonly rule: Rule;
  readonly documentText: string;
  readonly decision: Decision;
  readonly reason?: string;
  /** Injected rather than read from the clock, so callers and tests stay deterministic. */
  readonly recordedAt: string;
}

export interface ApprovalError {
  readonly code: string;
  readonly message: string;
}

/**
 * Add or replace the decision for a rule.
 *
 * A later decision for the same rule and document supersedes an earlier one, so a
 * reviewer can change their mind without the file accumulating contradictions.
 */
export function recordDecision(
  file: ApprovalFile,
  input: RecordDecisionInput,
): Result<ApprovalFile, ApprovalError> {
  const needsReason = input.decision === 'reject' || input.decision === 'acceptWithEdit';
  const reason = input.reason?.trim() ?? '';

  if (needsReason && reason === '') {
    return err({
      code: 'approval.reasonRequired',
      message: `decision "${input.decision}" requires a reason`,
    });
  }

  const ruleHash = hashRule(input.rule);
  const documentHash = hashDocument(input.documentText);

  const record: ApprovalRecord =
    reason === ''
      ? { ruleHash, documentHash, decision: input.decision, recordedAt: input.recordedAt }
      : { ruleHash, documentHash, decision: input.decision, reason, recordedAt: input.recordedAt };

  const records = file.records.filter(
    (r) => !(r.ruleHash === ruleHash && r.documentHash === documentHash),
  );

  return ok({ version: APPROVALS_VERSION, records: [...records, record] });
}

// --- status ----------------------------------------------------------------

export interface ApprovalStatus {
  /** True when every rule in the model carries a current accept decision. */
  readonly approved: boolean;
  /** Rule ids with no decision at all. */
  readonly missing: readonly string[];
  /** Rule ids whose only decisions were recorded against a different document. */
  readonly stale: readonly string[];
  /** Rule ids explicitly rejected. These must be removed before analysis. */
  readonly rejected: readonly string[];
}

/**
 * Assess a model against recorded decisions.
 *
 * Document hashes are taken per rule from the document the rule cites, so a model spanning
 * several documents is judged correctly when only one of them changes.
 *
 * `stale` is reported separately from `missing` because the two mean different things to a
 * reviewer: one has never been looked at, the other was looked at and then the ground moved.
 */
export function approvalStatus(model: PolicyModel, file: ApprovalFile): ApprovalStatus {
  const docHashes = new Map(model.docs.map((d) => [d.id, hashDocument(d.text)]));

  const missing: string[] = [];
  const stale: string[] = [];
  const rejected: string[] = [];

  for (const rule of model.rules) {
    const ruleHash = hashRule(rule);
    const documentHash = docHashes.get(rule.source.docId);
    const forRule = file.records.filter((r) => r.ruleHash === ruleHash);

    const current = forRule.filter((r) => r.documentHash === documentHash);

    if (current.length === 0) {
      if (forRule.length > 0) stale.push(rule.id);
      else missing.push(rule.id);
      continue;
    }

    if (current.some((r) => r.decision === 'reject')) rejected.push(rule.id);
  }

  return {
    approved: missing.length === 0 && stale.length === 0 && rejected.length === 0,
    missing,
    stale,
    rejected,
  };
}

/**
 * Remove rejected rules, along with any precedence entries that referenced them.
 *
 * Leaving a dangling precedence entry behind would fail validation, so removal has to be
 * transitive to produce a loadable model.
 */
export function applyApprovals(model: PolicyModel, file: ApprovalFile): PolicyModel {
  const status = approvalStatus(model, file);
  if (status.rejected.length === 0) return model;

  const dropped = new Set(status.rejected);
  return {
    ...model,
    rules: model.rules.filter((r) => !dropped.has(r.id)),
    precedence: model.precedence.filter(
      (p) => !dropped.has(p.winner) && !dropped.has(p.loser),
    ),
  };
}

// --- persistence -----------------------------------------------------------

/**
 * Serialize approvals in canonical form with records in a stable order.
 *
 * Sorting by content rather than insertion order keeps the file diff-friendly, so a review
 * session shows up as the decisions it added rather than as a reshuffle.
 */
export function serializeApprovals(file: ApprovalFile): string {
  const records = [...file.records].sort(
    (a, b) =>
      a.ruleHash.localeCompare(b.ruleHash) ||
      a.documentHash.localeCompare(b.documentHash) ||
      a.recordedAt.localeCompare(b.recordedAt),
  );
  return `${canonicalize({ version: file.version, records })}\n`;
}

export function parseApprovals(json: string): Result<ApprovalFile, ApprovalError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (cause) {
    return err({
      code: 'approval.invalidJson',
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return err({ code: 'approval.notAnObject', message: 'approvals file is not an object' });
  }

  const record = parsed as Record<string, unknown>;
  if (record['version'] !== APPROVALS_VERSION) {
    return err({
      code: 'approval.unsupportedVersion',
      message: `unsupported approvals version ${JSON.stringify(record['version'])}`,
    });
  }
  if (!Array.isArray(record['records'])) {
    return err({ code: 'approval.missingRecords', message: '"records" must be an array' });
  }

  const decisions = new Set<Decision>(['accept', 'reject', 'acceptWithEdit']);
  for (const [i, entry] of (record['records'] as readonly unknown[]).entries()) {
    if (typeof entry !== 'object' || entry === null) {
      return err({ code: 'approval.badRecord', message: `records[${i}] is not an object` });
    }
    const r = entry as Record<string, unknown>;
    for (const field of ['ruleHash', 'documentHash', 'recordedAt'] as const) {
      if (typeof r[field] !== 'string') {
        return err({
          code: 'approval.badRecord',
          message: `records[${i}].${field} must be a string`,
        });
      }
    }
    if (!decisions.has(r['decision'] as Decision)) {
      return err({
        code: 'approval.badRecord',
        message: `records[${i}].decision is not a recognised decision`,
      });
    }
  }

  return ok(parsed as unknown as ApprovalFile);
}
