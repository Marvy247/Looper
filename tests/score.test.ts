import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { groundAll, type ProposedRule, type Schema } from '../src/extraction/ground.js';
import { proposalKey, scoreProposals } from '../src/extraction/score.js';
import { segment } from '../src/extraction/segment.js';
import type { PolicyDoc, VarDecl } from '../src/core/ir/types.js';

const SOURCE = join(
  fileURLToPath(new URL('..', import.meta.url)),
  'examples',
  'uk-consumer-refunds',
  'source',
);

const text = readFileSync(join(SOURCE, 'ccr-2013-reg-30.txt'), 'utf8');
const doc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text };
const segments = segment(text);

const v = (name: string, type: VarDecl['type']): VarDecl => ({ name, type, description: name });

const schema: Schema = {
  vars: [
    v('contractType', { kind: 'enum', values: ['service', 'sales'] }),
    v('multipleGoodsDifferentDays', { kind: 'bool' }),
  ],
  decisions: [
    v('periodRunsFrom', {
      kind: 'enum',
      values: ['contractEntered', 'lastGoodsPossession', 'firstGoodsPossession'],
    }),
  ],
};

const QUOTE_4 = '(4) If the contract is a sales contract';
const QUOTE_6 = '(6) If the contract is a sales contract for regular delivery of goods';

const isSales = { node: 'atom' as const, atom: { var: 'contractType', op: 'eq' as const, value: 'sales' } };
const isMultiple = {
  node: 'atom' as const,
  atom: { var: 'multipleGoodsDifferentDays', op: 'eq' as const, value: true },
};

const rule4 = (over: Partial<ProposedRule> = {}): ProposedRule => ({
  quote: QUOTE_4,
  when: isSales,
  then: { periodRunsFrom: 'lastGoodsPossession' },
  ...over,
});

const rule6 = (over: Partial<ProposedRule> = {}): ProposedRule => ({
  quote: QUOTE_6,
  when: isSales,
  then: { periodRunsFrom: 'firstGoodsPossession' },
  ...over,
});

/** Ground a pass, asserting nothing was rejected so tests fail loudly on setup errors. */
function pass(proposals: readonly ProposedRule[]) {
  const result = groundAll(proposals, doc, segments, schema);
  expect(result.rejections).toEqual([]);
  return result.grounded;
}

describe('scoreProposals — confidence from agreement', () => {
  it('scores a unanimously proposed rule at full confidence', () => {
    const { rules, passes } = scoreProposals([pass([rule4()]), pass([rule4()]), pass([rule4()])]);
    expect(passes).toBe(3);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.confidence).toBe(1);
    expect(rules[0]?.needsReview).toBe(false);
  });

  it('scores a rule found in two of three passes at two thirds, and flags it', () => {
    const { rules } = scoreProposals([pass([rule4()]), pass([rule4()]), pass([])]);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.confidence).toBeCloseTo(2 / 3);
    expect(rules[0]?.needsReview).toBe(true);
  });

  it('counts passes, not repetitions within a pass', () => {
    // A model repeating itself inside one pass is not extra evidence of consistency.
    const { rules } = scoreProposals([pass([rule4(), rule4(), rule4()]), pass([]), pass([])]);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.confidence).toBeCloseTo(1 / 3);
  });

  it('flags everything when there is only one pass', () => {
    const { rules } = scoreProposals([pass([rule4(), rule6()])]);
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => r.needsReview)).toBe(true);
    // Confidence is 1 arithmetically, but a single sample is not confirmation.
    expect(rules.every((r) => r.confidence === 1)).toBe(true);
  });

  it('returns nothing for no passes', () => {
    expect(scoreProposals([])).toEqual({ rules: [], passes: 0 });
  });
});

describe('scoreProposals — disagreement is retained, not resolved', () => {
  it('keeps every variant of a clause modelled three different ways', () => {
    const variantA = rule4();
    const variantB = rule4({ when: isMultiple });
    const variantC = rule4({ then: { periodRunsFrom: 'contractEntered' } });

    const { rules } = scoreProposals([pass([variantA]), pass([variantB]), pass([variantC])]);

    expect(rules).toHaveLength(3);
    for (const rule of rules) {
      expect(rule.confidence).toBeCloseTo(1 / 3);
      expect(rule.needsReview).toBe(true);
    }
  });

  it('does not let a majority suppress a minority variant', () => {
    const { rules } = scoreProposals([
      pass([rule4()]),
      pass([rule4()]),
      pass([rule4({ then: { periodRunsFrom: 'contractEntered' } })]),
    ]);
    expect(rules).toHaveLength(2);
    const confidences = rules.map((r) => r.confidence).sort();
    expect(confidences[0]).toBeCloseTo(1 / 3);
    expect(confidences[1]).toBeCloseTo(2 / 3);
  });

  it('treats a differing condition as a different rule', () => {
    const { rules } = scoreProposals([pass([rule4()]), pass([rule4({ when: isMultiple })])]);
    expect(rules).toHaveLength(2);
  });
});

describe('scoreProposals — deterministic ids', () => {
  it('derives ids from clause labels', () => {
    const { rules } = scoreProposals([pass([rule4(), rule6()])]);
    expect(rules.map((r) => r.id)).toEqual(['30-4', '30-6']);
  });

  it('suffixes ids when one clause yields several rules', () => {
    const { rules } = scoreProposals([
      pass([rule4(), rule4({ when: isMultiple })]),
    ]);
    expect(rules.map((r) => r.id)).toEqual(['30-4', '30-4-2']);
  });

  it('orders rules by position in the document, not by pass order', () => {
    const forwards = scoreProposals([pass([rule4(), rule6()])]).rules.map((r) => r.id);
    const backwards = scoreProposals([pass([rule6(), rule4()])]).rules.map((r) => r.id);
    expect(forwards).toEqual(backwards);
    expect(forwards).toEqual(['30-4', '30-6']);
  });

  it('produces identical output when pass order is shuffled', () => {
    const a = scoreProposals([pass([rule4()]), pass([rule4(), rule6()])]);
    const b = scoreProposals([pass([rule4(), rule6()]), pass([rule4()])]);
    expect(JSON.stringify(a.rules)).toBe(JSON.stringify(b.rules));
  });

  it('produces byte-identical output across repeated runs', () => {
    const run = () => JSON.stringify(scoreProposals([pass([rule4(), rule6()]), pass([rule4()])]));
    expect(run()).toBe(run());
  });
});

describe('proposalKey', () => {
  it('is equal for identical proposals and differs on any change', () => {
    const [a] = pass([rule4()]);
    const [b] = pass([rule4()]);
    const [c] = pass([rule4({ then: { periodRunsFrom: 'contractEntered' } })]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(c).toBeDefined();
    if (a === undefined || b === undefined || c === undefined) return;

    expect(proposalKey(a)).toBe(proposalKey(b));
    expect(proposalKey(a)).not.toBe(proposalKey(c));
  });

  it('distinguishes the same logic anchored at different offsets', () => {
    // Why span is part of the key: identical wording elsewhere in the document is a
    // different rule, and merging the two would make the surviving span depend on
    // iteration order.
    const repeated = 'the consumer, or';
    const first = groundAll(
      [{ ...rule4(), quote: repeated, claimedClause: '30(4)(a)' }],
      doc,
      segments,
      schema,
    ).grounded[0];
    const second = groundAll(
      [{ ...rule4(), quote: repeated, claimedClause: '30(6)(a)' }],
      doc,
      segments,
      schema,
    ).grounded[0];

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;

    expect(first.source.span.start).not.toBe(second.source.span.start);
    expect(proposalKey(first)).not.toBe(proposalKey(second));
  });
});

describe('scoreProposals — output is usable as IR', () => {
  it('emits rules carrying the grounded source reference unchanged', () => {
    const { rules } = scoreProposals([pass([rule4()])]);
    const rule = rules[0];
    expect(rule).toBeDefined();
    if (rule === undefined) return;

    expect(rule.source.docId).toBe(doc.id);
    expect(rule.source.clause).toBe('30(4)');
    expect(text.slice(rule.source.span.start, rule.source.span.end)).toBe(rule.source.quote);
  });

  it('keeps confidence within the range the IR validator accepts', () => {
    const { rules } = scoreProposals([pass([rule4()]), pass([]), pass([])]);
    for (const rule of rules) {
      expect(rule.confidence).toBeGreaterThan(0);
      expect(rule.confidence).toBeLessThanOrEqual(1);
    }
  });
});
