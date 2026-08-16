import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { analyze } from '../src/core/analyzer/index.js';
import { deserialize } from '../src/core/ir/serialize.js';
import { validateModel, type ValidatedModel } from '../src/core/ir/validate.js';
import { renderReport } from '../src/report/render.js';
import type { PolicyModel } from '../src/core/ir/types.js';
import { atom, makeDoc, model, rule, v, validBaseline } from './helpers/model.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function validated(m: PolicyModel): ValidatedModel {
  const r = validateModel(m);
  if (!r.ok) throw new Error(`invalid: ${r.error.map((e) => e.code).join(', ')}`);
  return r.value;
}

function render(m: PolicyModel, options = {}): string {
  const val = validated(m);
  const report = analyze(val, options);
  return renderReport(val.model, report, report.findings.length, {});
}

describe('renderReport — the fixture report', () => {
  it('matches the committed snapshot', () => {
    const path = join(ROOT, 'examples', 'uk-consumer-refunds', 'ccr-reg-30.loophole.json');
    const parsed = deserialize(readFileSync(path, 'utf8'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(render(parsed.value)).toMatchSnapshot();
  });
});

describe('renderReport — structure', () => {
  const text = () => render(validBaseline().model);

  it('states the scenario in the policy’s own vocabulary, not variable names', () => {
    const out = text();
    // Descriptions come from the model, so a reader never sees an identifier.
    expect(out).toContain('CONTRADICTIONS (1)');
    expect(out).not.toContain('storeCredit"'); // no raw JSON in prose
  });

  it('shows what each clause says the outcome is', () => {
    const out = text();
    expect(out).toMatch(/says refund = grant/);
    expect(out).toMatch(/says refund = deny/);
  });

  it('quotes both clauses verbatim so a reader can check the finding', () => {
    const out = text();
    expect(out).toContain('Goods may be returned within 30 days');
    expect(out).toContain('Items purchased with store credit');
  });

  it('reports how much of the policy each finding affects', () => {
    expect(text()).toMatch(/Affects 60 of 160 scenarios \(38%\)/);
  });

  it('states search completeness explicitly', () => {
    const out = text();
    expect(out).toContain('Contradictions  exhaustive - no others exist in this model');
    expect(out).toContain('Gaps            exhaustive - 100% of the scenario space examined');
    expect(out).toContain('findings independently re-verified');
  });
});

describe('renderReport — honesty about incomplete searches', () => {
  it('never describes a truncated gap search as complete', () => {
    const { doc, ref } = makeDoc('t', { '1': 'Refunds are granted within five days.' });
    const m = model({
      docs: [doc],
      vars: [v.day('day', 1, 1000), v.int('price', 0, 1000)],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [rule('r1', atom('day', 'lte', 5), { refund: 'grant' }, ref('1'))],
    });
    const out = render(m, { gapBudget: 500 });

    expect(out).toContain('Gaps            PARTIAL');
    expect(out).toContain('findings are sound but others may exist');
    // Contradiction completeness is independent of the gap budget.
    expect(out).toContain('Contradictions  exhaustive');
  });
});

describe('renderReport — plain-language values', () => {
  it('renders day windows in day-relative language, and ranges as spans', () => {
    const out = render(validBaseline().model);
    expect(out).toMatch(/day: day 31 to 40/);
  });

  it('renders booleans as yes and no rather than true and false', () => {
    const { doc, ref } = makeDoc('t', {
      '1': 'Damaged goods are refunded.',
      '2': 'Sale items are not refunded.',
    });
    const m = model({
      docs: [doc],
      vars: [v.bool('damaged'), v.bool('onSale')],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('r1', atom('damaged', 'eq', true), { refund: 'grant' }, ref('1')),
        rule('r2', atom('onSale', 'eq', true), { refund: 'deny' }, ref('2')),
      ],
    });
    const out = render(m);
    expect(out).toMatch(/damaged: yes/);
    expect(out).not.toContain('= true');
  });
});

describe('renderReport — clean and review paths', () => {
  it('says so plainly when a policy is consistent and total', () => {
    const { doc, ref } = makeDoc('t', {
      '1': 'Card purchases are refunded.',
      '2': 'Store credit purchases are not refunded.',
    });
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('r1', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('1')),
        rule('r2', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('2')),
      ],
    });
    const out = render(m);
    expect(out).toContain('No contradictions and no gaps found.');
    expect(out).not.toContain('CONTRADICTIONS');
  });

  it('separates findings that depend on an unconfident clause, without hiding them', () => {
    const { model: base } = validBaseline();
    const flagged: PolicyModel = {
      ...base,
      rules: base.rules.map((r) => (r.id === 'r9' ? { ...r, needsReview: true, confidence: 0.4 } : r)),
    };
    const out = render(flagged);

    expect(out).toContain('NEEDS REVIEW');
    expect(out).toContain('40% confident');
    expect(out).toContain('Check the quoted text before acting on them.');
    // The contradiction is still reported, just not among the confident findings.
    expect(out).toContain('r9');
  });
});
