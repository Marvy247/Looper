/**
 * Grounding precedence proposals.
 *
 * Precedence is the most dangerous thing extraction could get wrong. A wrongly asserted
 * override silently *suppresses* a real contradiction — the tool would report a resolved
 * overlap and the defect would never surface. A missing override merely produces a
 * contradiction a human can dismiss.
 *
 * The asymmetry drives every decision here. Overriding language must be quoted verbatim,
 * clause references must resolve to exactly one rule each, and every surviving proposal
 * still requires explicit human approval regardless of how many passes agreed on it.
 */

import type { PolicyDoc, Precedence, Rule, SourceRef } from '../core/ir/types.js';
import type { Rejection } from './ground.js';
import type { ProposedPrecedence } from './protocol.js';
import type { Segment } from './segment.js';

export interface GroundedPrecedence {
  readonly precedence: Precedence;
  /**
   * Always true. Present as a field rather than left implicit so that any code path
   * assembling a model has to acknowledge it.
   */
  readonly requiresApproval: true;
  /** How many passes proposed this exact override, for information only. */
  readonly passCount: number;
}

export type PrecedenceGroundResult =
  | { readonly ok: true; readonly grounded: GroundedPrecedence }
  | { readonly ok: false; readonly rejection: Rejection };

export function groundPrecedence(
  proposal: ProposedPrecedence,
  doc: PolicyDoc,
  segments: readonly Segment[],
  rules: readonly Rule[],
  passCount = 1,
): PrecedenceGroundResult {
  const reject = (code: Rejection['code'], message: string): PrecedenceGroundResult => ({
    ok: false,
    rejection: { code, message, quote: proposal.overridingQuote },
  });

  // 1. The overriding language must exist in the document, word for word.
  const occurrences = findOccurrences(doc.text, proposal.overridingQuote);
  if (occurrences.length === 0) {
    return reject(
      'quoteNotFound',
      'overriding language does not appear verbatim in the document; precedence is never inferred',
    );
  }

  const chosen = resolveOccurrence(occurrences, proposal.claimedClause, segments);
  if (chosen === null) {
    return reject(
      'quoteAmbiguous',
      `overriding language appears ${occurrences.length} times and clause locality does not resolve which was meant`,
    );
  }

  // 2. Each clause reference must resolve to exactly one rule.
  const winner = rulesForClause(rules, proposal.winnerClause);
  const loser = rulesForClause(rules, proposal.loserClause);

  if (winner.length === 0 || loser.length === 0) {
    const missing = winner.length === 0 ? proposal.winnerClause : proposal.loserClause;
    return reject('invalidRule', `no rule was extracted from clause "${missing}"`);
  }
  if (winner.length > 1 || loser.length > 1) {
    const ambiguous = winner.length > 1 ? proposal.winnerClause : proposal.loserClause;
    return reject(
      'invalidRule',
      `clause "${ambiguous}" produced ${Math.max(winner.length, loser.length)} rules, so the override target is ambiguous`,
    );
  }

  const winnerRule = winner[0];
  const loserRule = loser[0];
  if (winnerRule === undefined || loserRule === undefined) {
    return reject('invalidRule', 'clause resolution failed');
  }
  if (winnerRule.id === loserRule.id) {
    return reject('invalidRule', `clause "${proposal.winnerClause}" cannot override itself`);
  }

  const span = { start: chosen, end: chosen + proposal.overridingQuote.length };
  const containing = deepestContaining(segments, span);
  const source: SourceRef = {
    docId: doc.id,
    clause: containing?.label ?? 'unlabelled',
    quote: proposal.overridingQuote,
    span,
  };

  return {
    ok: true,
    grounded: {
      precedence: { winner: winnerRule.id, loser: loserRule.id, source },
      requiresApproval: true,
      passCount,
    },
  };
}

export interface PrecedenceGroundAll {
  readonly grounded: readonly GroundedPrecedence[];
  readonly rejections: readonly Rejection[];
}

/**
 * Ground precedence proposals gathered across passes, deduplicating identical overrides.
 *
 * Pass counts are recorded but never used to skip approval. Three passes agreeing that a
 * clause overrides another is not evidence the document says so — it is evidence the model
 * finds the reading plausible, which is a different claim entirely.
 */
export function groundAllPrecedence(
  proposals: readonly ProposedPrecedence[],
  doc: PolicyDoc,
  segments: readonly Segment[],
  rules: readonly Rule[],
): PrecedenceGroundAll {
  const counts = new Map<string, number>();
  const ordered: ProposedPrecedence[] = [];

  for (const proposal of proposals) {
    const key = `${proposal.winnerClause}|${proposal.loserClause}|${proposal.overridingQuote}`;
    const seen = counts.get(key);
    if (seen === undefined) {
      counts.set(key, 1);
      ordered.push(proposal);
    } else {
      counts.set(key, seen + 1);
    }
  }

  const grounded: GroundedPrecedence[] = [];
  const rejections: Rejection[] = [];

  for (const proposal of ordered) {
    const key = `${proposal.winnerClause}|${proposal.loserClause}|${proposal.overridingQuote}`;
    const result = groundPrecedence(proposal, doc, segments, rules, counts.get(key) ?? 1);
    if (result.ok) grounded.push(result.grounded);
    else rejections.push(result.rejection);
  }

  return { grounded, rejections };
}

// --- shared helpers (kept local; grounding rules and precedence are separate concerns) ---

function findOccurrences(haystack: string, needle: string): readonly number[] {
  const out: number[] = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return out;
    out.push(at);
    from = at + 1;
  }
}

function resolveOccurrence(
  occurrences: readonly number[],
  claimedClause: string | undefined,
  segments: readonly Segment[],
): number | null {
  if (occurrences.length === 1) return occurrences[0] ?? null;
  if (claimedClause === undefined) return null;

  const claimed = segments.filter((s) => s.label === claimedClause);
  if (claimed.length === 0) return null;

  const inside = occurrences.filter((at) =>
    claimed.some((s) => at >= s.span.start && at < s.span.end),
  );
  return inside.length === 1 ? (inside[0] ?? null) : null;
}

function rulesForClause(rules: readonly Rule[], clause: string): readonly Rule[] {
  return rules.filter((r) => r.source.clause === clause);
}

function deepestContaining(
  segments: readonly Segment[],
  span: { readonly start: number; readonly end: number },
): Segment | null {
  const rank = (a: Segment, b: Segment): number =>
    b.level - a.level || (a.span.end - a.span.start) - (b.span.end - b.span.start);

  const full = segments
    .filter((s) => span.start >= s.span.start && span.end <= s.span.end)
    .sort(rank);
  if (full.length > 0) return full[0] ?? null;

  const partial = segments
    .filter((s) => span.start >= s.span.start && span.start < s.span.end)
    .sort(rank);
  return partial[0] ?? null;
}
