/**
 * The extraction pipeline.
 *
 * Two phases, with a mandatory human gate between them. Phase one proposes the variable
 * schema; a human approves or edits it; phase two proposes rules against that approved
 * vocabulary, several times independently, and the results are grounded and scored.
 *
 * Nothing here decides anything on a model's behalf. Every output is either mechanically
 * verified against the source document or explicitly flagged for review.
 */

import { SCHEMA_VERSION, type PolicyDoc, type PolicyModel, type Rule } from '../core/ir/types.js';
import { err, ok, type Result } from '../core/ir/result.js';
import { validateModel } from '../core/ir/validate.js';
import type { AnalysisReport } from '../core/analyzer/findings.js';
import { groundAll, type Rejection, type Schema } from './ground.js';
import { groundAllPrecedence, type GroundedPrecedence } from './precedence.js';
import {
  parsePrecedenceResponse,
  parseRulesResponse,
  parseSchemaResponse,
  type ProposedPrecedence,
  type ProtocolError,
} from './protocol.js';
import { buildRulesPrompt, buildSchemaPrompt } from './prompts.js';
import type { CompletionProvider } from './provider.js';
import { scoreProposals } from './score.js';
import { coverageReport, segment, type CoverageReport, type Segment } from './segment.js';

export const DEFAULT_PASSES = 3;

export interface ExtractionError {
  readonly code: string;
  readonly message: string;
  readonly details?: readonly ProtocolError[];
}

export interface TokenUsage {
  readonly in: number;
  readonly out: number;
}

// --- phase one: schema -----------------------------------------------------

export interface SchemaProposal {
  readonly schema: Schema;
  readonly usage: TokenUsage;
}

export async function proposeSchema(
  doc: PolicyDoc,
  segments: readonly Segment[],
  provider: CompletionProvider,
): Promise<Result<SchemaProposal, ExtractionError>> {
  const prompt = buildSchemaPrompt(doc, segments);

  let response;
  try {
    response = await provider.complete({ purpose: 'schema', prompt, passIndex: 0 });
  } catch (cause) {
    return err({
      code: 'extract.providerFailed',
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }

  const parsed = parseSchemaResponse(response.json);
  if (!parsed.ok) {
    return err({
      code: 'extract.malformedSchema',
      message: `provider returned an unusable schema (${parsed.error.length} problems)`,
      details: parsed.error,
    });
  }

  return ok({
    schema: parsed.value,
    usage: { in: response.tokensIn ?? 0, out: response.tokensOut ?? 0 },
  });
}

export type SchemaDecision =
  | { readonly kind: 'accept' }
  | { readonly kind: 'edit'; readonly schema: Schema }
  | { readonly kind: 'reject'; readonly reason: string };

/**
 * Apply a human decision to a proposed schema.
 *
 * This gate is unconditional and has no confidence threshold that could skip it. An error
 * in the schema silently distorts every rule and every finding downstream, and reviewing a
 * handful of variables is cheap — so it is always worth a human's attention.
 *
 * An edited schema is re-validated. A human is more trustworthy than a model but not
 * infallible, and the invariants the analyzer depends on hold regardless of who wrote them.
 */
export function applySchemaDecision(
  proposed: Schema,
  decision: SchemaDecision,
): Result<Schema, ExtractionError> {
  switch (decision.kind) {
    case 'accept':
      return ok(proposed);

    case 'reject':
      return err({
        code: 'extract.schemaRejected',
        message: `schema rejected: ${decision.reason}`,
      });

    case 'edit': {
      const revalidated = parseSchemaResponse(decision.schema);
      if (!revalidated.ok) {
        return err({
          code: 'extract.editedSchemaInvalid',
          message: `edited schema is not usable (${revalidated.error.length} problems)`,
          details: revalidated.error,
        });
      }
      return ok(revalidated.value);
    }
  }
}

// --- phase two: rules ------------------------------------------------------

export interface ExtractionResult {
  /** A model that passes `validateModel` unmodified. Never contains precedence. */
  readonly model: PolicyModel;
  /**
   * Grounded overrides awaiting human approval. Deliberately kept out of `model`: a wrongly
   * asserted override silently suppresses a real contradiction, so nothing may apply one
   * without a person saying so.
   */
  readonly proposedPrecedence: readonly GroundedPrecedence[];
  readonly rejections: readonly Rejection[];
  readonly coverage: CoverageReport;
  readonly passes: number;
  readonly usage: TokenUsage;
  /** Prompts sent, in order, so a caller can show exactly what was transmitted. */
  readonly prompts: readonly string[];
}

export interface ProposeRulesOptions {
  readonly passes?: number;
}

/**
 * Run N independent rule-proposal passes and assemble a model.
 *
 * The passes are genuinely independent: each receives the identical prompt and none sees
 * another's output. That is what makes agreement between them evidence of consistency
 * rather than evidence of suggestibility — if a later pass could see an earlier answer,
 * agreement would measure nothing.
 */
export async function proposeRules(
  doc: PolicyDoc,
  segments: readonly Segment[],
  schema: Schema,
  provider: CompletionProvider,
  options: ProposeRulesOptions = {},
): Promise<Result<ExtractionResult, ExtractionError>> {
  const passCount = options.passes ?? DEFAULT_PASSES;
  if (!Number.isInteger(passCount) || passCount < 1) {
    return err({
      code: 'extract.badPassCount',
      message: `passes must be a positive integer, got ${String(passCount)}`,
    });
  }

  const prompt = buildRulesPrompt(doc, segments, schema);
  const passes = [];
  const rejections: Rejection[] = [];
  const precedenceProposals: ProposedPrecedence[] = [];
  const prompts: string[] = [];
  let tokensIn = 0;
  let tokensOut = 0;

  for (let passIndex = 0; passIndex < passCount; passIndex += 1) {
    let response;
    try {
      response = await provider.complete({ purpose: 'rules', prompt, passIndex });
    } catch (cause) {
      return err({
        code: 'extract.providerFailed',
        message: `pass ${passIndex + 1} of ${passCount} failed: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      });
    }

    prompts.push(prompt);
    tokensIn += response.tokensIn ?? 0;
    tokensOut += response.tokensOut ?? 0;

    const parsed = parseRulesResponse(response.json);
    if (!parsed.ok) {
      return err({
        code: 'extract.malformedRules',
        message: `pass ${passIndex + 1} returned unusable rules (${parsed.error.length} problems)`,
        details: parsed.error,
      });
    }

    // Unusable precedence must not invalidate usable rules, so a malformed precedence block
    // is recorded as a rejection rather than failing the pass.
    const proposedPrecedence = parsePrecedenceResponse(response.json);
    if (proposedPrecedence.ok) {
      precedenceProposals.push(...proposedPrecedence.value);
    } else {
      rejections.push({
        code: 'invalidRule',
        message: `pass ${passIndex + 1} returned unusable precedence: ${proposedPrecedence.error
          .map((e) => e.message)
          .join('; ')}`,
        quote: '',
      });
    }

    const grounded = groundAll(parsed.value, doc, segments, schema);
    passes.push(grounded.grounded);
    rejections.push(...grounded.rejections);
  }

  const scored = scoreProposals(passes);
  const model = assembleModel(doc, schema, scored.rules);

  // Precedence is grounded against the finished rule set, since it references rules by the
  // clause they came from and ids do not exist until scoring has run.
  const precedence = groundAllPrecedence(precedenceProposals, doc, segments, scored.rules);

  // Guaranteed by grounding, but asserted here because emitting a model that cannot load
  // would be a silent, downstream failure rather than an obvious one.
  const validation = validateModel(model);
  if (!validation.ok) {
    return err({
      code: 'extract.assembledModelInvalid',
      message: `assembled model failed validation: ${validation.error
        .map((e) => e.code)
        .join(', ')}`,
    });
  }

  return ok({
    model,
    proposedPrecedence: precedence.grounded,
    rejections: [...rejections, ...precedence.rejections],
    coverage: coverageReport(
      segments,
      scored.rules.map((r) => r.source.span),
    ),
    passes: scored.passes,
    usage: { in: tokensIn, out: tokensOut },
    prompts,
  });
}

/**
 * Rule pairs that collide with nothing in the document resolving them.
 *
 * These are the analyzer's contradictions, surfaced during extraction as a prompt for a
 * human: either the policy genuinely fails to state a priority, or it states one that
 * extraction did not find. Both are worth knowing, and only a person can tell them apart.
 */
export function unresolvedCollisions(
  report: AnalysisReport,
): readonly { readonly ruleIds: readonly string[]; readonly clauses: readonly string[] }[] {
  const seen = new Set<string>();
  const out: { ruleIds: readonly string[]; clauses: readonly string[] }[] = [];

  for (const finding of report.findings) {
    if (finding.kind !== 'contradiction') continue;
    const key = finding.ruleIds.join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ruleIds: finding.ruleIds, clauses: finding.quotes.map((q) => q.clause) });
  }

  return out;
}

function assembleModel(doc: PolicyDoc, schema: Schema, rules: readonly Rule[]): PolicyModel {
  return {
    schemaVersion: SCHEMA_VERSION,
    docs: [doc],
    vars: schema.vars,
    decisions: schema.decisions,
    rules,
    // Precedence is never inferred from extraction. It is proposed separately and always
    // requires explicit human approval.
    precedence: [],
  };
}

// --- convenience -----------------------------------------------------------

export interface ExtractOptions extends ProposeRulesOptions {
  readonly provider: CompletionProvider;
  /** Decides what to do with the proposed schema. Required: there is no default accept. */
  readonly decideSchema: (proposed: Schema) => SchemaDecision | Promise<SchemaDecision>;
}

/**
 * Run both phases.
 *
 * `decideSchema` has no default. Making the caller supply it means the approval gate cannot
 * be skipped by omission — the type system enforces that a human, or something acting for
 * one, made a decision.
 */
export async function extract(
  text: string,
  docId: string,
  title: string,
  options: ExtractOptions,
): Promise<Result<ExtractionResult, ExtractionError>> {
  const doc: PolicyDoc = { id: docId, title, text };
  const segments = segment(text);

  const proposal = await proposeSchema(doc, segments, options.provider);
  if (!proposal.ok) return proposal;

  const decision = await options.decideSchema(proposal.value.schema);
  const approved = applySchemaDecision(proposal.value.schema, decision);
  if (!approved.ok) return approved;

  const passes = options.passes;
  const extracted = await proposeRules(
    doc,
    segments,
    approved.value,
    options.provider,
    passes === undefined ? {} : { passes },
  );
  if (!extracted.ok) return extracted;

  // Fold in the schema request's token usage. Dropping it would understate what the run actually
  // cost, and a tool that discloses cost before spending has to report it accurately afterwards.
  return ok({
    ...extracted.value,
    usage: {
      in: extracted.value.usage.in + proposal.value.usage.in,
      out: extracted.value.usage.out + proposal.value.usage.out,
    },
  });
}
