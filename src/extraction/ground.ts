/**
 * Grounding: turning a proposal into a rule anchored in the document, or rejecting it.
 *
 * This is the mechanical guarantee the whole extraction design rests on. A proposed rule
 * is not accepted because a language model produced it; it is accepted because its
 * quotation was located verbatim in the source document, at a span **we** computed, and
 * because the resulting rule passes the IR's own validator unmodified.
 *
 * Two consequences worth stating plainly. A paraphrase cannot survive grounding, so a
 * report can never attribute invented words to a policy. And validation is delegated to
 * `validateModel` rather than reimplemented here, which means requirement R1.5 — every
 * emitted rule validates — holds by construction rather than by diligence.
 */

import { SCHEMA_VERSION } from '../core/ir/types.js';
import type {
  Expr,
  Literal,
  PolicyDoc,
  PolicyModel,
  SourceRef,
  VarDecl,
} from '../core/ir/types.js';
import { validateModel } from '../core/ir/validate.js';
import type { Segment } from './segment.js';

/** What a language model is permitted to propose. Note the absence of a span field. */
export interface ProposedRule {
  /** Must appear verbatim in the document. */
  readonly quote: string;
  readonly when: Expr;
  readonly then: Readonly<Record<string, Literal>>;
  /**
   * The clause the model believes this came from. Advisory only: used to disambiguate
   * between genuine repeated occurrences of the quote, never to label the result.
   */
  readonly claimedClause?: string;
}

export interface Schema {
  readonly vars: readonly VarDecl[];
  readonly decisions: readonly VarDecl[];
}

export type RejectionCode = 'quoteNotFound' | 'quoteAmbiguous' | 'quoteEmpty' | 'invalidRule';

export interface Rejection {
  readonly code: RejectionCode;
  readonly message: string;
  /** The proposed quote, so a reader can see what was thrown away and why. */
  readonly quote: string;
  /** Underlying validator codes, when the rule was structurally invalid. */
  readonly details?: readonly string[];
}

/** A proposal that survived grounding. The id is assigned later, after scoring. */
export interface GroundedRule {
  readonly when: Expr;
  readonly then: Readonly<Record<string, Literal>>;
  readonly source: SourceRef;
  /** Deepest clause containing the quote, for deterministic id assignment. */
  readonly segmentLabel: string;
}

export type GroundResult =
  | { readonly ok: true; readonly rule: GroundedRule }
  | { readonly ok: false; readonly rejection: Rejection };

const UNLABELLED = 'unlabelled';

export function ground(
  proposal: ProposedRule,
  doc: PolicyDoc,
  segments: readonly Segment[],
  schema: Schema,
): GroundResult {
  const reject = (
    code: RejectionCode,
    message: string,
    details?: readonly string[],
  ): GroundResult => ({
    ok: false,
    rejection:
      details === undefined
        ? { code, message, quote: proposal.quote }
        : { code, message, quote: proposal.quote, details },
  });

  if (proposal.quote.trim() === '') {
    return reject('quoteEmpty', 'proposal has an empty quote');
  }

  const occurrences = findOccurrences(doc.text, proposal.quote);

  if (occurrences.length === 0) {
    return reject(
      'quoteNotFound',
      'quote does not appear verbatim in the document; a paraphrase cannot be grounded',
    );
  }

  const chosen = disambiguate(occurrences, proposal.claimedClause, segments);
  if (chosen === null) {
    return reject(
      'quoteAmbiguous',
      `quote appears ${occurrences.length} times and clause locality does not resolve which was meant`,
    );
  }

  const span = { start: chosen, end: chosen + proposal.quote.length };
  const containing = deepestContaining(segments, span);

  const source: SourceRef = {
    docId: doc.id,
    clause: containing?.label ?? UNLABELLED,
    quote: proposal.quote,
    span,
  };

  // Delegate every structural and semantic check to the IR validator, so a grounded
  // rule is guaranteed to load. Reimplementing those checks here would eventually
  // diverge from them, and a divergence would mean emitting models that fail to load.
  const probe: PolicyModel = {
    schemaVersion: SCHEMA_VERSION,
    docs: [doc],
    vars: schema.vars,
    decisions: schema.decisions,
    rules: [
      {
        id: 'probe',
        when: proposal.when,
        then: proposal.then,
        source,
        needsReview: true,
        confidence: 0,
      },
    ],
    precedence: [],
  };

  const validation = validateModel(probe);
  if (!validation.ok) {
    return reject(
      'invalidRule',
      validation.error.map((e) => e.message).join('; '),
      validation.error.map((e) => e.code),
    );
  }

  return {
    ok: true,
    rule: {
      when: proposal.when,
      then: proposal.then,
      source,
      segmentLabel: source.clause,
    },
  };
}

export interface GroundAllResult {
  readonly grounded: readonly GroundedRule[];
  readonly rejections: readonly Rejection[];
}

/**
 * Ground every proposal, keeping rejections rather than discarding them.
 *
 * A high rejection rate is diagnostic — it usually means the approved schema is wrong,
 * which is actionable. Silently dropping proposals would hide that signal.
 */
export function groundAll(
  proposals: readonly ProposedRule[],
  doc: PolicyDoc,
  segments: readonly Segment[],
  schema: Schema,
): GroundAllResult {
  const grounded: GroundedRule[] = [];
  const rejections: Rejection[] = [];

  for (const proposal of proposals) {
    const result = ground(proposal, doc, segments, schema);
    if (result.ok) grounded.push(result.rule);
    else rejections.push(result.rejection);
  }

  return { grounded, rejections };
}

// --- internals -------------------------------------------------------------

/** Every start offset at which `needle` occurs, including overlapping occurrences. */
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

/**
 * Choose between repeated occurrences using the claimed clause, or give up.
 *
 * Selecting the wrong occurrence of identical text would still quote the policy
 * accurately, but it would misattribute the clause, so an unresolved tie is rejected
 * rather than guessed (R1.3).
 */
function disambiguate(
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

/**
 * The most specific clause containing the quote.
 *
 * Prefers a clause that fully contains the span; falls back to whichever clause the
 * quote begins in, so a quotation crossing a clause boundary is still attributed.
 */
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
