import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import { deserialize, hashModel, serialize } from '../src/core/ir/serialize.js';
import { validateModel, type ValidatedModel } from '../src/core/ir/validate.js';
import { coverageReport, segment } from '../src/extraction/segment.js';
import { renderReport } from '../src/report/render.js';

/**
 * The synthetic retailer fixture, pinned.
 *
 * A fictional policy (see examples/retailer-returns/NOTICE.md) standing in for the everyday case:
 * a few short clauses written at different times that quietly disagree. The statutory fixtures
 * carry the evidential weight; this one exists to show what the tool finds in an ordinary returns
 * page, and to keep that output from regressing.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR = join(ROOT, 'examples', 'retailer-returns');
const MODEL_PATH = join(DIR, 'northwind-returns.loophole.json');
const SOURCE_PATH = join(DIR, 'source', 'northwind-returns-policy.txt');

function load(): ValidatedModel {
  const parsed = deserialize(readFileSync(MODEL_PATH, 'utf8'));
  if (!parsed.ok) throw new Error(`fixture failed to parse: ${parsed.error[0]?.message}`);
  const validation = validateModel(parsed.value);
  if (!validation.ok) {
    throw new Error(`fixture failed validation: ${validation.error.map((e) => e.code).join(', ')}`);
  }
  return validation.value;
}

describe('retailer fixture — integrity', () => {
  it('loads offline from the committed model, with a stable hash', () => {
    const validated = load();
    expect(validated.model.rules).toHaveLength(8);
    expect(validated.spaceSize).toBe(360);
    expect(hashModel(validated.model)).toBe(
      '4500f735dff3443b81cf7cca23158f2391185b251bba0f0dee63bae36755e9b8',
    );
    expect(`${serialize(validated.model)}\n`).toBe(readFileSync(MODEL_PATH, 'utf8'));
  });

  it('quotes the policy verbatim at every recorded span', () => {
    const validated = load();
    const doc = validated.model.docs[0];
    expect(doc).toBeDefined();
    for (const rule of validated.model.rules) {
      const { start, end } = rule.source.span;
      expect(doc?.text.slice(start, end)).toBe(rule.source.quote);
    }
  });

  it('asserts no precedence, because the policy states none', () => {
    // Retailer policies rarely say which clause wins. Inventing one would suppress the collisions
    // this fixture exists to show.
    expect(load().model.precedence).toEqual([]);
  });

  it('passes independent re-verification', () => {
    expect(analyzeVerified(load()).failures).toEqual([]);
  });
});

describe('retailer fixture — the findings a customer would hit', () => {
  const findings = () => analyzeVerified(load()).report.findings;

  const pair = (a: string, b: string) =>
    findings().find(
      (f) => f.kind === 'contradiction' && f.ruleIds.join() === [a, b].sort().join(),
    );

  it('finds exactly five contradictions and one gap', () => {
    const report = analyzeVerified(load()).report;
    expect(report.findings.filter((f) => f.kind === 'contradiction')).toHaveLength(5);
    expect(report.findings.filter((f) => f.kind === 'gap')).toHaveLength(1);
    expect(report.stats.contradictionSearchComplete).toBe(true);
    expect(report.stats.gapSearchComplete).toBe(true);
  });

  it('a gift is promised two different refund methods, in every scenario', () => {
    // The widest collision here: clause 2.2 is unconditional, so it applies to every gift.
    const finding = pair('c2-2', 'c5-1');
    expect(finding).toBeDefined();
    expect(finding?.decisionField).toBe('refundMethod');
    expect(finding?.scenario).toEqual([{ var: 'purchaseType', kind: 'eq', value: 'gift' }]);
    expect(finding?.witnessCount).toBe(90);
  });

  it('a faulty sale item is both accepted and refused between day 15 and day 30', () => {
    // The most common shape of real returns dispute: a shorter sale window colliding with the
    // fault window, in the overlap neither clause mentions.
    const finding = pair('c3-2', 'c4-1');
    expect(finding).toBeDefined();
    expect(finding?.decisionField).toBe('returnAccepted');
    expect(finding?.scenario).toEqual([
      { var: 'itemCondition', kind: 'eq', value: 'faulty' },
      { var: 'purchaseType', kind: 'eq', value: 'sale' },
      { var: 'daysSinceDelivery', kind: 'range', min: 15, max: 30 },
    ]);
  });

  it('a faulty final-sale item is both accepted and refused', () => {
    const finding = pair('c4-1', 'c6-1');
    expect(finding).toBeDefined();
    expect(finding?.scenario).toEqual([
      { var: 'itemCondition', kind: 'eq', value: 'faulty' },
      { var: 'purchaseType', kind: 'eq', value: 'finalSale' },
      { var: 'daysSinceDelivery', kind: 'range', min: 1, max: 30 },
    ]);
  });

  it('reports the silence after day 30 as a gap, widened across purchase types', () => {
    // Invisible under the original gap definition, because clause 2.2 fires unconditionally. The
    // minimizer widens `purchaseType` to the set it holds for, rather than emitting two findings.
    const gap = findings().find((f) => f.kind === 'gap');
    expect(gap).toBeDefined();
    expect(gap?.decisionField).toBe('returnAccepted');
    expect(gap?.scenario).toEqual([
      { var: 'purchaseType', kind: 'oneOf', values: ['regular', 'gift'] },
      { var: 'daysSinceDelivery', kind: 'range', min: 31, max: 45 },
    ]);
    expect(gap?.witnessCount).toBe(60);
  });

  it('does not report postage as conflicting, since those clauses are mutually exclusive', () => {
    // Clauses 2.3 and 4.2 both assign postage but cannot co-fire. A tool that flagged them would
    // be unusable on real policies.
    const postage = findings().filter(
      (f) => f.kind === 'contradiction' && f.decisionField === 'returnPostagePaidBy',
    );
    expect(postage).toEqual([]);
  });
});

describe('retailer fixture — the report reads for a non-expert', () => {
  const rendered = () => {
    const validated = load();
    const { report } = analyzeVerified(validated);
    const doc = validated.model.docs[0];
    const segments = doc === undefined ? [] : segment(doc.text);
    return renderReport(
      validated.model,
      report,
      report.findings.length,
      {},
      {
        coverage: coverageReport(
          segments,
          validated.model.rules.map((r) => r.source.span),
        ),
      },
    );
  };

  it('names the clauses and the decision in plain language', () => {
    const out = rendered();
    expect(out).toContain('Clauses 2.2 and 5.1 disagree on how the refund is issued.');
    expect(out).toContain('Clauses 3.2 and 4.1 disagree on whether the return is accepted.');
  });

  it('quotes both clauses in full, since they are short enough to need no elision', () => {
    const out = rendered();
    expect(out).toContain('"2.2 Refunds are issued to the original payment method."');
    expect(out).toContain('"5.1 Purchases marked as a gift are refunded as store credit."');
  });

  it('renders the day window in day-relative language and the set as "or"', () => {
    const out = rendered();
    expect(out).toContain('days since delivery: day 15 to 30');
    expect(out).toContain('how the item was purchased: regular or gift');
  });

  it('states the gap as a missing determination, naming the decision', () => {
    expect(rendered()).toContain('Nothing determines whether the return is accepted when:');
  });

  it('reports clause coverage, since half the document assigns no outcome', () => {
    // Headings and the scope clause are correctly unmodelled: they decide nothing. Clause 3.1
    // states a customer obligation rather than an outcome, and coverage flags it so a reviewer can
    // judge that call rather than having it hidden.
    const out = rendered();
    expect(out).toContain('Clause coverage 8 of 16 clauses modelled');
    expect(out).toContain('3.1');
  });

  it('matches the committed snapshot', () => {
    expect(rendered()).toMatchSnapshot();
  });
});

describe('retailer fixture — segmentation of a prose contract', () => {
  it('nests decimal sub-clauses under their headings', () => {
    const segments = segment(readFileSync(SOURCE_PATH, 'utf8'));
    const byLabel = new Map(segments.map((s) => [s.label, s.level]));
    expect(byLabel.get('2')).toBe(1);
    expect(byLabel.get('2.1')).toBe(2);
    expect(byLabel.get('6.1')).toBe(2);
  });
});

describe('the amended policy — the same document, fixed', () => {
  const AMENDED_PATH = join(DIR, 'northwind-returns-amended.loophole.json');

  function loadAmended(): ValidatedModel {
    const parsed = deserialize(readFileSync(AMENDED_PATH, 'utf8'));
    if (!parsed.ok) throw new Error('amended fixture failed to parse');
    const validation = validateModel(parsed.value);
    if (!validation.ok) {
      throw new Error(`amended fixture invalid: ${validation.error.map((e) => e.code).join(', ')}`);
    }
    return validation.value;
  }

  it('loads with a stable hash', () => {
    expect(hashModel(loadAmended().model)).toBe(
      '63b79bb0f543228308373d3799c5b600a5e62d7d91df7b8b4462139141e0cfc7',
    );
  });

  it('turns every contradiction into a resolved overlap, and closes the gap', () => {
    // The whole point of the pair: the tool must reward a fix, not merely complain. Same scenario
    // space, same collisions — but the amended text says which clause wins, so none are defects.
    const { report, failures } = analyzeVerified(loadAmended());
    expect(failures).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'contradiction')).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'gap')).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'resolvedOverlap')).toHaveLength(5);
  });

  it('resolves exactly the collisions the original reports as defects', () => {
    const broken = analyzeVerified(load())
      .report.findings.filter((f) => f.kind === 'contradiction')
      .map((f) => f.ruleIds.join())
      .sort();
    const resolved = analyzeVerified(loadAmended())
      .report.findings.filter((f) => f.kind === 'resolvedOverlap')
      .map((f) => f.ruleIds.join())
      .sort();
    expect(resolved).toEqual(broken);
  });

  it('grounds every override in the amended text, quoting the language that grants it', () => {
    // Precedence is only ever asserted where the document says so. The amended clauses carry
    // "Notwithstanding ..."; the validator checks each quote against its span.
    const validated = loadAmended();
    const doc = validated.model.docs[0];
    expect(validated.model.precedence).toHaveLength(5);
    for (const p of validated.model.precedence) {
      expect(p.source.quote).toContain('Notwithstanding');
      const { start, end } = p.source.span;
      expect(doc?.text.slice(start, end)).toBe(p.source.quote);
    }
  });

  it('closes the post-30-day silence with a clause that says so', () => {
    const validated = loadAmended();
    const closing = validated.model.rules.find((r) => r.id === 'c2-4');
    expect(closing).toBeDefined();
    expect(closing?.source.quote).toContain('No return is accepted more than 30 days');
    expect(closing?.then).toEqual({ returnAccepted: 'no' });
  });
});
