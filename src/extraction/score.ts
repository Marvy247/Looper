/**
 * Self-consistency scoring.
 *
 * Confidence comes from behaviour, not from self-assessment. Asking a language model how
 * sure it is measures fluency; running it several times independently and comparing the
 * results measures consistency, which is a signal we can compute exactly.
 *
 * Agreement is an exact byte comparison of canonical form. That is only possible because
 * canonical serialization is already byte-stable, and it is why "did two passes agree?"
 * needs no fuzzy matching.
 *
 * Disagreement is preserved rather than resolved. A clause modelled three different ways
 * yields three rules at one third confidence each, all flagged for review — which is
 * exactly the signal a reviewer needs. A majority vote would produce a tidier model and
 * hide the very thing most worth seeing.
 */

import { canonicalize } from '../core/ir/serialize.js';
import type { Rule } from '../core/ir/types.js';
import type { GroundedRule } from './ground.js';

export interface ScoredModelRules {
  readonly rules: readonly Rule[];
  /** Number of independent passes the score is based on. */
  readonly passes: number;
}

/**
 * Score grounded proposals from independent passes.
 *
 * Each pass is deduplicated before counting, so `confidence` is the fraction of *passes*
 * that produced a rule, never the number of times it happened to be repeated.
 */
export function scoreProposals(passes: readonly (readonly GroundedRule[])[]): ScoredModelRules {
  const n = passes.length;
  if (n === 0) return { rules: [], passes: 0 };

  interface Group {
    readonly rule: GroundedRule;
    readonly key: string;
    passCount: number;
  }

  const groups = new Map<string, Group>();

  for (const pass of passes) {
    const seenInPass = new Set<string>();

    for (const rule of pass) {
      const key = proposalKey(rule);
      if (seenInPass.has(key)) continue; // a repeat within one pass is not extra evidence
      seenInPass.add(key);

      const existing = groups.get(key);
      if (existing === undefined) groups.set(key, { rule, key, passCount: 1 });
      else existing.passCount += 1;
    }
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      a.rule.source.span.start - b.rule.source.span.start ||
      a.rule.source.span.end - b.rule.source.span.end ||
      a.key.localeCompare(b.key),
  );

  const usedIds = new Map<string, number>();

  const rules: Rule[] = ordered.map((group) => {
    const confidence = group.passCount / n;
    // A single pass provides no consistency evidence, so nothing may claim to be
    // confirmed by it (R2.6).
    const needsReview = n === 1 || confidence < 1;

    return {
      id: assignId(group.rule.segmentLabel, usedIds),
      when: group.rule.when,
      then: group.rule.then,
      source: group.rule.source,
      needsReview,
      confidence,
    };
  });

  return { rules, passes: n };
}

/**
 * The identity of a proposal for agreement purposes.
 *
 * Deviates from the design by including `span` alongside `when`, `then` and `quote`. The
 * same quotation can ground to different offsets across passes when the passes claim
 * different clauses; excluding the span would merge two genuinely different anchors and
 * leave which one survived dependent on iteration order, losing determinism.
 */
export function proposalKey(rule: GroundedRule): string {
  return canonicalize({
    when: rule.when,
    then: rule.then,
    quote: rule.source.quote,
    span: rule.source.span,
  });
}

/**
 * Derive a stable rule id from the clause label.
 *
 * Ids are computed rather than taken from the model: a model-chosen id would drift
 * between passes and make agreement comparison meaningless. Because proposals are sorted
 * by span before assignment, ids are a pure function of the document and the proposal set.
 */
function assignId(segmentLabel: string, used: Map<string, number>): string {
  const base = segmentLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const stem = base === '' ? 'clause' : base;

  const seen = used.get(stem) ?? 0;
  used.set(stem, seen + 1);
  return seen === 0 ? stem : `${stem}-${seen + 1}`;
}
