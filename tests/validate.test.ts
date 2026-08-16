import { describe, expect, it } from 'vitest';
import { validateModel } from '../src/core/ir/validate.js';
import type { PolicyModel, SourceRef } from '../src/core/ir/types.js';
import { atom, makeDoc, model, rule, v, validBaseline } from './helpers/model.js';

function codesOf(m: PolicyModel): readonly string[] {
  const r = validateModel(m);
  return r.ok ? [] : r.error.map((e) => e.code);
}

const { doc, ref } = makeDoc('terms', {
  '4': 'Goods may be returned within 30 days of delivery for a full refund.',
  '9': 'Items purchased with store credit are not eligible for a refund.',
});

/** A valid single-rule model, used as a base for targeted perturbations. */
function base(parts: Partial<Parameters<typeof model>[0]> = {}): PolicyModel {
  return model({
    docs: [doc],
    vars: [v.day('day', 1, 40), v.enum('method', ['card', 'storeCredit'])],
    decisions: [v.enum('refund', ['grant', 'deny'])],
    rules: [rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4'))],
    ...parts,
  });
}

describe('validateModel — accepts valid models', () => {
  it('passes the baseline and computes the exact scenario space', () => {
    const { model: m } = validBaseline();
    const r = validateModel(m);
    expect(r.ok).toBe(true);
    // day 1..40 (40) x method (2) x damaged (2)
    if (r.ok) expect(r.value.spaceSize).toBe(160);
  });

  it('exposes a usable precedence closure after validation', () => {
    const m = base({
      rules: [
        rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('r9', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
      precedence: [{ winner: 'r9', loser: 'r4', source: ref('9') }],
    });
    const r = validateModel(m);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.closure.overrides('r9', 'r4')).toBe(true);
  });

  it('allows ordering thresholds that fall outside the modelled window', () => {
    // "more than 60 days" is meaningful even when the model only spans 40 days.
    expect(codesOf(base({ rules: [rule('r', atom('day', 'gt', 60), { refund: 'deny' }, ref('4'))] }))).toEqual([]);
  });
});

describe('validateModel — schema and documents', () => {
  it('rejects an unsupported schema version', () => {
    const m = { ...base(), schemaVersion: 2 } as unknown as PolicyModel;
    expect(codesOf(m)).toContain('schema.version');
  });

  it('rejects duplicate document ids', () => {
    expect(codesOf(base({ docs: [doc, doc] }))).toContain('doc.duplicateId');
  });
});

describe('validateModel — declarations', () => {
  it('rejects a malformed variable name', () => {
    expect(codesOf(base({ vars: [v.bool('Day')] }))).toContain('var.badName');
  });

  it('rejects duplicate variable names', () => {
    expect(codesOf(base({ vars: [v.bool('day'), v.bool('day')] }))).toContain('var.duplicateName');
  });

  it('rejects a missing description', () => {
    const bad = { name: 'day', type: { kind: 'bool' } as const, description: '  ' };
    expect(codesOf(base({ vars: [bad] }))).toContain('var.missingDescription');
  });

  it('rejects an empty enum', () => {
    expect(codesOf(base({ vars: [v.enum('method', [])] }))).toContain('var.emptyEnum');
  });

  it('rejects duplicate enum values', () => {
    expect(codesOf(base({ vars: [v.enum('method', ['card', 'card'])] }))).toContain(
      'var.duplicateEnumValue',
    );
  });

  it('rejects a non-positive step', () => {
    expect(codesOf(base({ vars: [v.int('n', 0, 10, 0)] }))).toContain('var.badStep');
  });

  it('rejects an inverted range for int and dayOffset', () => {
    expect(codesOf(base({ vars: [v.int('n', 10, 0)] }))).toContain('var.badRange');
    expect(codesOf(base({ vars: [v.day('d', 10, 0)] }))).toContain('var.badRange');
  });

  it('rejects a decision field that shadows a scenario variable', () => {
    expect(
      codesOf(base({ decisions: [v.enum('day', ['grant', 'deny']), v.enum('refund', ['grant'])] })),
    ).toContain('decision.shadowsVariable');
  });
});

describe('validateModel — rules', () => {
  it('rejects duplicate rule ids', () => {
    const r = rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4'));
    expect(codesOf(base({ rules: [r, r] }))).toContain('rule.duplicateId');
  });

  it('rejects a reference to an undeclared variable', () => {
    expect(
      codesOf(base({ rules: [rule('r', atom('nope', 'eq', true), { refund: 'grant' }, ref('4'))] })),
    ).toContain('atom.unknownVariable');
  });

  it('rejects a rule that assigns nothing', () => {
    expect(codesOf(base({ rules: [rule('r', atom('day', 'lte', 30), {}, ref('4'))] }))).toContain(
      'rule.emptyOutcome',
    );
  });

  it('rejects an undeclared decision field', () => {
    expect(
      codesOf(base({ rules: [rule('r', atom('day', 'lte', 30), { nope: 'grant' }, ref('4'))] })),
    ).toContain('rule.unknownDecisionField');
  });

  it('rejects an outcome outside the decision domain', () => {
    expect(
      codesOf(base({ rules: [rule('r', atom('day', 'lte', 30), { refund: 'maybe' }, ref('4'))] })),
    ).toContain('rule.outcomeOutOfDomain');
  });

  it('rejects confidence outside 0..1', () => {
    const mk = (confidence: number): PolicyModel =>
      base({ rules: [rule('r', atom('day', 'lte', 30), { refund: 'grant' }, ref('4'), { confidence })] });
    expect(codesOf(mk(1.5))).toContain('rule.confidenceRange');
    expect(codesOf(mk(-0.1))).toContain('rule.confidenceRange');
    expect(codesOf(mk(Number.NaN))).toContain('rule.confidenceRange');
  });
});

describe('validateModel — atoms', () => {
  const withAtom = (a: ReturnType<typeof atom>): PolicyModel =>
    base({ rules: [rule('r', a, { refund: 'grant' }, ref('4'))] });

  it("rejects 'in' with a scalar", () => {
    expect(codesOf(withAtom(atom('method', 'in', 'card')))).toContain('atom.inRequiresArray');
  });

  it("rejects 'in' on a non-enum variable", () => {
    expect(codesOf(withAtom(atom('day', 'in', [1, 2])))).toContain('atom.inRequiresEnum');
  });

  it('rejects an array with a scalar operator', () => {
    expect(codesOf(withAtom(atom('method', 'eq', ['card'])))).toContain('atom.arrayRequiresIn');
  });

  it('rejects a literal outside the domain for eq and for in', () => {
    expect(codesOf(withAtom(atom('method', 'eq', 'crypto')))).toContain('atom.literalOutOfDomain');
    expect(codesOf(withAtom(atom('method', 'in', ['card', 'crypto'])))).toContain(
      'atom.literalOutOfDomain',
    );
    expect(codesOf(withAtom(atom('day', 'eq', 99)))).toContain('atom.literalOutOfDomain');
  });

  it('rejects ordering on a non-numeric variable', () => {
    expect(codesOf(withAtom(atom('method', 'gt', 3)))).toContain('atom.orderingRequiresNumeric');
  });

  it('rejects ordering against a non-number', () => {
    expect(codesOf(withAtom(atom('day', 'gt', 'soon')))).toContain('atom.orderingRequiresNumber');
  });

  it('walks nested expressions', () => {
    const nested = {
      node: 'and' as const,
      of: [atom('day', 'lte', 30), { node: 'not' as const, of: atom('nope', 'eq', true) }],
    };
    expect(codesOf(withAtom(nested))).toContain('atom.unknownVariable');
  });
});

describe('validateModel — source references', () => {
  const withSource = (s: SourceRef): PolicyModel =>
    base({ rules: [rule('r', atom('day', 'lte', 30), { refund: 'grant' }, s)] });

  it('rejects an unknown document', () => {
    expect(codesOf(withSource({ ...ref('4'), docId: 'other' }))).toContain('source.unknownDoc');
  });

  it('rejects an empty quote', () => {
    expect(codesOf(withSource({ ...ref('4'), quote: '   ' }))).toContain('source.emptyQuote');
  });

  it('rejects a span outside the document', () => {
    expect(codesOf(withSource({ ...ref('4'), span: { start: 0, end: 10_000 } }))).toContain(
      'source.badSpan',
    );
    expect(codesOf(withSource({ ...ref('4'), span: { start: 5, end: 5 } }))).toContain(
      'source.badSpan',
    );
    expect(codesOf(withSource({ ...ref('4'), span: { start: -1, end: 4 } }))).toContain(
      'source.badSpan',
    );
  });

  it('rejects a quote that does not match the document at its span', () => {
    // The credibility-critical check: a paraphrase must not pass as a quotation.
    const tampered = { ...ref('4'), quote: 'Refunds are always granted.' };
    expect(codesOf(withSource(tampered))).toContain('source.quoteMismatch');
  });

  it('rejects a quote whose span is off by one character', () => {
    const r = ref('4');
    const shifted = { ...r, span: { start: r.span.start + 1, end: r.span.end } };
    expect(codesOf(withSource(shifted))).toContain('source.quoteMismatch');
  });

  it('validates precedence source references too', () => {
    const m = base({
      rules: [
        rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('r9', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
      precedence: [
        { winner: 'r9', loser: 'r4', source: { ...ref('9'), quote: 'invented override language' } },
      ],
    });
    expect(codesOf(m)).toContain('source.quoteMismatch');
  });
});

describe('validateModel — precedence', () => {
  it('rejects references to unknown rules', () => {
    expect(codesOf(base({ precedence: [{ winner: 'ghost', loser: 'r4', source: ref('9') }] }))).toContain(
      'precedence.unknownRule',
    );
  });

  it('rejects a rule overriding itself', () => {
    expect(codesOf(base({ precedence: [{ winner: 'r4', loser: 'r4', source: ref('9') }] }))).toContain(
      'precedence.selfOverride',
    );
  });

  it('rejects a cycle and names its members', () => {
    const m = base({
      rules: [
        rule('r4', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('r9', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
      precedence: [
        { winner: 'r4', loser: 'r9', source: ref('4') },
        { winner: 'r9', loser: 'r4', source: ref('9') },
      ],
    });
    const r = validateModel(m);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const cycle = r.error.find((e) => e.code === 'precedence.cycle');
      expect(cycle?.message).toContain('r4');
      expect(cycle?.message).toContain('r9');
    }
  });
});

describe('validateModel — reports every violation', () => {
  it('accumulates independent violations rather than stopping at the first', () => {
    const m = base({
      vars: [v.bool('Day'), v.enum('method', [])],
      rules: [rule('r', atom('nope', 'eq', true), { refund: 'maybe' }, ref('4'), { confidence: 2 })],
    });
    const codes = codesOf(m);
    expect(codes).toContain('var.badName');
    expect(codes).toContain('var.emptyEnum');
    expect(codes).toContain('atom.unknownVariable');
    expect(codes).toContain('rule.outcomeOutOfDomain');
    expect(codes).toContain('rule.confidenceRange');
    expect(codes.length).toBeGreaterThanOrEqual(5);
  });

  it('attaches identifiers to violations for locating them', () => {
    const m = base({ rules: [rule('r7', atom('nope', 'eq', true), { refund: 'grant' }, ref('4'))] });
    const r = validateModel(m);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const e = r.error.find((x) => x.code === 'atom.unknownVariable');
      expect(e?.ruleId).toBe('r7');
      expect(e?.varName).toBe('nope');
    }
  });
});

describe('validateModel — space size', () => {
  it('records null rather than an approximate size when the space overflows', () => {
    const many = Array.from({ length: 60 }, (_, i) => v.bool(`b${i}`));
    const r = validateModel(base({ vars: many, rules: [rule('r', atom('b0', 'eq', true), { refund: 'grant' }, ref('4'))] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.spaceSize).toBeNull();
  });
});
