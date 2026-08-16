import type {
  Expr,
  Literal,
  PolicyDoc,
  PolicyModel,
  Precedence,
  Rule,
  SourceRef,
  VarDecl,
} from '../../src/core/ir/types.js';
import { SCHEMA_VERSION } from '../../src/core/ir/types.js';

/**
 * Test helpers for building models whose source references are genuinely
 * correct.
 *
 * `makeDoc` assembles document text from labelled clauses and computes each
 * span, so fixtures satisfy the quote-matches-span invariant by construction.
 * Hand-writing offsets would make every fixture fragile and would tempt us to
 * weaken the check that the product's credibility rests on.
 */
export function makeDoc(
  id: string,
  clauses: Readonly<Record<string, string>>,
): { readonly doc: PolicyDoc; readonly ref: (clause: string) => SourceRef } {
  const spans = new Map<string, { start: number; end: number }>();
  let text = '';

  for (const [clause, body] of Object.entries(clauses)) {
    if (text !== '') text += '\n\n';
    const start = text.length;
    text += body;
    spans.set(clause, { start, end: text.length });
  }

  return {
    doc: { id, title: `Document ${id}`, text },
    ref: (clause: string): SourceRef => {
      const span = spans.get(clause);
      if (span === undefined) throw new Error(`test fixture has no clause "${clause}"`);
      const body = clauses[clause];
      if (body === undefined) throw new Error(`test fixture has no clause "${clause}"`);
      return { docId: id, clause, quote: body, span };
    },
  };
}

export const v = {
  bool: (name: string): VarDecl => ({ name, type: { kind: 'bool' }, description: name }),
  enum: (name: string, values: readonly string[]): VarDecl => ({
    name,
    type: { kind: 'enum', values },
    description: name,
  }),
  int: (name: string, min: number, max: number, step = 1): VarDecl => ({
    name,
    type: { kind: 'int', min, max, step },
    description: name,
  }),
  day: (name: string, min: number, max: number): VarDecl => ({
    name,
    type: { kind: 'dayOffset', min, max },
    description: name,
  }),
};

export function atom(
  varName: string,
  op: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in',
  value: Literal | readonly Literal[],
): Expr {
  return { node: 'atom', atom: { var: varName, op, value } };
}

export function rule(
  id: string,
  when: Expr,
  then: Readonly<Record<string, Literal>>,
  source: SourceRef,
  extra?: { readonly needsReview?: boolean; readonly confidence?: number },
): Rule {
  return {
    id,
    when,
    then,
    source,
    needsReview: extra?.needsReview ?? false,
    confidence: extra?.confidence ?? 1,
  };
}

export function model(parts: {
  readonly docs: readonly PolicyDoc[];
  readonly vars: readonly VarDecl[];
  readonly decisions: readonly VarDecl[];
  readonly rules: readonly Rule[];
  readonly precedence?: readonly Precedence[];
}): PolicyModel {
  return {
    schemaVersion: SCHEMA_VERSION,
    docs: parts.docs,
    vars: parts.vars,
    decisions: parts.decisions,
    rules: parts.rules,
    precedence: parts.precedence ?? [],
  };
}

/**
 * A small, valid refund model used as the baseline for validator tests: each
 * test perturbs one thing and asserts the specific violation.
 */
export function validBaseline(): { readonly model: PolicyModel; readonly ref: (c: string) => SourceRef } {
  const { doc, ref } = makeDoc('terms', {
    '4': 'Goods may be returned within 30 days of delivery for a full refund.',
    '9': 'Items purchased with store credit are not eligible for a refund.',
  });

  return {
    model: model({
      docs: [doc],
      vars: [v.day('day', 1, 40), v.enum('method', ['card', 'storeCredit']), v.bool('damaged')],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('r9', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
    }),
    ref,
  };
}
