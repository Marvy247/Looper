import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ground, groundAll, type ProposedRule, type Schema } from '../src/extraction/ground.js';
import { segment } from '../src/extraction/segment.js';
import type { Expr, PolicyDoc, VarDecl } from '../src/core/ir/types.js';

const SOURCE = join(
  fileURLToPath(new URL('..', import.meta.url)),
  'examples',
  'uk-consumer-refunds',
  'source',
);

const text = readFileSync(join(SOURCE, 'ccr-2013-reg-30.txt'), 'utf8');
const doc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text };
const segments = segment(text);

const v = (name: string, type: VarDecl['type'], description = name): VarDecl => ({
  name,
  type,
  description,
});

const schema: Schema = {
  vars: [
    v('contractType', { kind: 'enum', values: ['service', 'digitalContentNonTangible', 'sales'] }),
    v('reg31Applies', { kind: 'bool' }),
    v('multipleGoodsDifferentDays', { kind: 'bool' }),
    v('deliveryDay', { kind: 'dayOffset', min: 1, max: 40 }),
  ],
  decisions: [
    v('periodRunsFrom', {
      kind: 'enum',
      values: ['contractEntered', 'goodsPossession', 'lastGoodsPossession', 'firstGoodsPossession'],
    }),
  ],
};

const isSales: Expr = {
  node: 'atom',
  atom: { var: 'contractType', op: 'eq', value: 'sales' },
};

const proposal = (over: Partial<ProposedRule>): ProposedRule => ({
  quote: '(4) If the contract is a sales contract',
  when: isSales,
  then: { periodRunsFrom: 'lastGoodsPossession' },
  ...over,
});

describe('ground — verbatim anchoring', () => {
  it('grounds a proposal whose quote appears verbatim, computing the span itself', () => {
    const result = ground(proposal({}), doc, segments, schema);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { span, quote } = result.rule.source;
    expect(text.slice(span.start, span.end)).toBe(quote);
    expect(result.rule.source.clause).toBe('30(4)');
  });

  it('rejects a paraphrase', () => {
    // The central guarantee: invented wording cannot be attributed to the policy.
    const result = ground(
      proposal({ quote: 'If the contract involves several goods sent separately' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejection.code).toBe('quoteNotFound');
    expect(result.rejection.message).toContain('paraphrase');
  });

  it('rejects a quote differing only in whitespace', () => {
    const result = ground(
      proposal({ quote: '(4)  If the contract is a sales contract' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.code).toBe('quoteNotFound');
  });

  it('rejects a quote differing only in letter case', () => {
    const result = ground(
      proposal({ quote: '(4) If the Contract is a Sales Contract' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.code).toBe('quoteNotFound');
  });

  it('rejects an empty quote', () => {
    const result = ground(proposal({ quote: '   ' }), doc, segments, schema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.code).toBe('quoteEmpty');
  });

  it('ignores any span the model tries to supply', () => {
    // `ProposedRule` has no span field, so this is the strongest form of "ignored":
    // even smuggled through as an extra property it cannot influence the result.
    const smuggled = { ...proposal({}), span: { start: 0, end: 5 } } as ProposedRule;
    const result = ground(smuggled, doc, segments, schema);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rule.source.span.start).toBe(text.indexOf(proposal({}).quote));
    expect(result.rule.source.span.start).not.toBe(0);
  });
});

describe('ground — repeated quotes', () => {
  // "the consumer, or" appears once per lettered item in reg. 30 — five times over.
  const repeated = 'the consumer, or';

  it('rejects an ambiguous quote when no clause is claimed', () => {
    const result = ground(proposal({ quote: repeated }), doc, segments, schema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.code).toBe('quoteAmbiguous');
      expect(result.rejection.message).toMatch(/appears \d+ times/);
    }
  });

  it('resolves an ambiguous quote using the claimed clause', () => {
    const result = ground(
      proposal({ quote: repeated, claimedClause: '30(5)(a)' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const chosen = segments.find((s) => s.label === '30(5)(a)');
    expect(chosen).toBeDefined();
    expect(result.rule.source.span.start).toBeGreaterThanOrEqual(chosen?.span.start ?? -1);
    expect(result.rule.source.span.start).toBeLessThan(chosen?.span.end ?? -1);
  });

  it('rejects when the claimed clause does not exist', () => {
    const result = ground(
      proposal({ quote: repeated, claimedClause: '30(99)' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.code).toBe('quoteAmbiguous');
  });

  it('resolves using a parent clause when that clause holds only one occurrence', () => {
    // 30(5) contains exactly one copy of the phrase, inside its item (a).
    const result = ground(
      proposal({ quote: repeated, claimedClause: '30(5)' }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const parent = segments.find((s) => s.label === '30(5)');
    expect(parent).toBeDefined();
    expect(result.rule.source.span.start).toBeGreaterThanOrEqual(parent?.span.start ?? -1);
    expect(result.rule.source.span.start).toBeLessThan(parent?.span.end ?? -1);
    // Attribution still resolves to the most specific clause, not the parent.
    expect(result.rule.source.clause).toBe('30(5)(a)');
  });

  it('rejects when the claimed clause itself contains the quote twice', () => {
    // Locality must narrow to exactly one occurrence. A clause containing two copies
    // does not, so the proposal is rejected rather than assigned to the first.
    const twiceText = '(1) The trader must refund the price.\nThe trader must refund the price.\n';
    const twiceDoc: PolicyDoc = { id: 'synthetic', title: 'Synthetic', text: twiceText };
    const twiceSegments = segment(twiceText);

    const result = ground(
      proposal({ quote: 'The trader must refund the price.', claimedClause: '(1)' }),
      twiceDoc,
      twiceSegments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.code).toBe('quoteAmbiguous');
  });
});

describe('ground — schema conformance', () => {
  it('rejects a condition referencing an undeclared variable', () => {
    const result = ground(
      proposal({ when: { node: 'atom', atom: { var: 'nonsense', op: 'eq', value: true } } }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.code).toBe('invalidRule');
      expect(result.rejection.details).toContain('atom.unknownVariable');
    }
  });

  it('rejects a literal outside a variable’s domain', () => {
    const result = ground(
      proposal({ when: { node: 'atom', atom: { var: 'contractType', op: 'eq', value: 'barter' } } }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.details).toContain('atom.literalOutOfDomain');
  });

  it('rejects an outcome on an undeclared decision field', () => {
    const result = ground(proposal({ then: { refund: 'grant' } }), doc, segments, schema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.details).toContain('rule.unknownDecisionField');
  });

  it('rejects an outcome value outside the decision domain', () => {
    const result = ground(
      proposal({ then: { periodRunsFrom: 'whenever' } }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.details).toContain('rule.outcomeOutOfDomain');
  });

  it('rejects a rule that assigns nothing', () => {
    const result = ground(proposal({ then: {} }), doc, segments, schema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.details).toContain('rule.emptyOutcome');
  });

  it('rejects ordering comparison on a non-numeric variable', () => {
    const result = ground(
      proposal({ when: { node: 'atom', atom: { var: 'contractType', op: 'gt', value: 3 } } }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.details).toContain('atom.orderingRequiresNumeric');
  });

  it('accepts an ordering threshold outside the modelled window', () => {
    // Consistent with the IR: "more than 60 days" is meaningful in a 40-day model.
    const result = ground(
      proposal({ when: { node: 'atom', atom: { var: 'deliveryDay', op: 'gt', value: 60 } } }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(true);
  });

  it('reports every validation problem, not only the first', () => {
    const result = ground(
      proposal({
        when: { node: 'atom', atom: { var: 'ghost', op: 'eq', value: true } },
        then: { alsoGhost: 'x' },
      }),
      doc,
      segments,
      schema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.details).toContain('atom.unknownVariable');
      expect(result.rejection.details).toContain('rule.unknownDecisionField');
    }
  });
});

describe('groundAll', () => {
  it('separates survivors from rejections and keeps both', () => {
    const result = groundAll(
      [
        proposal({}),
        proposal({ quote: 'invented wording that is not in the document' }),
        proposal({
          quote: '(6) If the contract is a sales contract for regular delivery of goods',
          then: { periodRunsFrom: 'firstGoodsPossession' },
        }),
      ],
      doc,
      segments,
      schema,
    );

    expect(result.grounded).toHaveLength(2);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0]?.code).toBe('quoteNotFound');
    // Rejections carry the offending text, so a high rejection rate is diagnosable.
    expect(result.rejections[0]?.quote).toContain('invented wording');
  });

  it('attributes each survivor to the clause its text came from', () => {
    const result = groundAll(
      [
        proposal({}),
        proposal({
          quote: '(6) If the contract is a sales contract for regular delivery of goods',
          then: { periodRunsFrom: 'firstGoodsPossession' },
        }),
      ],
      doc,
      segments,
      schema,
    );
    expect(result.grounded.map((r) => r.segmentLabel)).toEqual(['30(4)', '30(6)']);
  });
});
