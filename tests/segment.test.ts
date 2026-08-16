import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { coverageReport, segment, spansIntersect } from '../src/extraction/segment.js';
import { deserialize } from '../src/core/ir/serialize.js';

const SOURCE = join(
  fileURLToPath(new URL('..', import.meta.url)),
  'examples',
  'uk-consumer-refunds',
  'source',
);

const read = (name: string): string => readFileSync(join(SOURCE, name), 'utf8');

describe('segment — real statutory text', () => {
  it('segments CCR reg. 30 into six paragraphs and their lettered items', () => {
    const segs = segment(read('ccr-2013-reg-30.txt'));
    expect(segs).toHaveLength(16);

    const level1 = segs.filter((s) => s.level === 1);
    expect(level1.map((s) => s.label)).toEqual([
      '30(1)',
      '30(2)',
      '30(3)',
      '30(4)',
      '30(5)',
      '30(6)',
    ]);
    expect(segs.filter((s) => s.level === 2)).toHaveLength(10);
  });

  it('carries the regulation number into bare paragraph labels', () => {
    // "(4)" in the source becomes "30(4)", matching how the clause is actually cited.
    const segs = segment(read('ccr-2013-reg-30.txt'));
    expect(segs.some((s) => s.label === '30(4)')).toBe(true);
    expect(segs.some((s) => s.label === '(4)')).toBe(false);
  });

  it('spans a paragraph over its own sub-items and continuation text', () => {
    const text = read('ccr-2013-reg-30.txt');
    const segs = segment(text);
    const para2 = segs.find((s) => s.label === '30(2)');
    const itemA = segs.find((s) => s.label === '30(2)(a)');
    expect(para2).toBeDefined();
    expect(itemA).toBeDefined();
    if (para2 === undefined || itemA === undefined) return;

    // (a) sits inside (2)'s span...
    expect(itemA.span.start).toBeGreaterThan(para2.span.start);
    expect(itemA.span.end).toBeLessThanOrEqual(para2.span.end);
    // ...and (2) also covers the unlabelled line that completes the sentence.
    expect(para2.text).toContain('the cancellation period ends at the end of 14 days');
  });

  it('spans are exact slices of the document with no trailing whitespace', () => {
    const text = read('ccr-2013-reg-30.txt');
    for (const s of segment(text)) {
      expect(text.slice(s.span.start, s.span.end)).toBe(s.text);
      expect(s.text).toBe(s.text.trimEnd());
    }
  });

  it('distinguishes roman sub-items from lettered items by sequence', () => {
    // In reg. 28, "(a)" is followed by "(i)" and "(ii)" — romans nested under (a) —
    // while the lettered list itself runs (a) through (h) at level 2.
    const segs = segment(read('ccr-2013-reg-28.txt'));
    expect(segs).toHaveLength(21);

    expect(segs.find((s) => s.label === '28(1)(a)')?.level).toBe(2);
    expect(segs.find((s) => s.label === '28(1)(a)(i)')?.level).toBe(3);
    expect(segs.find((s) => s.label === '28(1)(a)(ii)')?.level).toBe(3);
    expect(segs.find((s) => s.label === '28(1)(d)(iii)')?.level).toBe(3);
    expect(segs.find((s) => s.label === '28(1)(h)')?.level).toBe(2);
  });

  it('treats "(i)" as the ninth letter when a lettered list reaches it', () => {
    // The mirror image of the previous case: sequence position decides, not the token.
    const text =
      '(1) The following apply—\n(a)first, or\n(b)second, or\n(c)third, or\n(d)fourth, or\n' +
      '(e)fifth, or\n(f)sixth, or\n(g)seventh, or\n(h)eighth, or\n(i)ninth.\n';
    const ninth = segment(text).find((s) => s.label === '(1)(i)');
    expect(ninth?.level).toBe(2);
  });

  it('segments the other committed provisions to stable counts', () => {
    expect(segment(read('ccr-2013-reg-29.txt'))).toHaveLength(7);
    expect(segment(read('ccr-2013-reg-34.txt'))).toHaveLength(17);
    expect(segment(read('cra-2015-s-20.txt'))).toHaveLength(31);
  });

  it('leaves labels unprefixed when the document does not open with a provision number', () => {
    // CRA s.20 as extracted begins at "(1)", with no "20.—(1)" opening.
    const segs = segment(read('cra-2015-s-20.txt'));
    expect(segs[0]?.label).toBe('(1)');
  });

  it('accepts an explicit prefix for documents that lack one', () => {
    const segs = segment(read('cra-2015-s-20.txt'), { labelPrefix: 's20' });
    expect(segs[0]?.label).toBe('s20(1)');
  });
});

describe('segment — prose contracts', () => {
  const contract =
    'Clause 4. Returns\n' +
    '4.1 Goods may be returned within 30 days of delivery for a full refund.\n' +
    '4.2 Items purchased with store credit are not eligible for a refund.\n' +
    'Clause 9. Exclusions\n' +
    '9.1 Bespoke goods may not be returned.\n';

  it('nests decimal clause numbers under their headings', () => {
    const segs = segment(contract);
    expect(segs.map((s) => [s.label, s.level])).toEqual([
      ['4', 1],
      ['4.1', 2],
      ['4.2', 2],
      ['9', 1],
      ['9.1', 2],
    ]);
  });

  it('returns nothing for a document with no clause labels', () => {
    expect(segment('This policy is written as one unbroken paragraph.\n')).toEqual([]);
  });
});

describe('spansIntersect', () => {
  it('is true for overlap and false for adjacency', () => {
    expect(spansIntersect({ start: 0, end: 10 }, { start: 5, end: 15 })).toBe(true);
    expect(spansIntersect({ start: 0, end: 10 }, { start: 10, end: 20 })).toBe(false);
    expect(spansIntersect({ start: 10, end: 20 }, { start: 0, end: 10 })).toBe(false);
    expect(spansIntersect({ start: 0, end: 10 }, { start: 2, end: 4 })).toBe(true);
  });
});

describe('coverageReport', () => {
  const text = read('ccr-2013-reg-30.txt');
  const segs = segment(text);

  it('counts every clause that has text of its own', () => {
    // All 16 segments qualify: each paragraph has an operative lead-in of its own, and
    // each lettered item has its own words.
    const report = coverageReport(segs, []);
    expect(report.segments).toBe(16);
    expect(report.covered).toBe(0);
    expect(report.unmodelled).toHaveLength(16);
  });

  it('attributes a paragraph’s lead-in to the paragraph, not to its sub-items', () => {
    // Regression: counting only leaf clauses discarded this text entirely, which is
    // where reg. 30(4)'s operative rule actually lives.
    const quote = '(4) If the contract is a sales contract';
    const start = text.indexOf(quote);
    expect(start).toBeGreaterThanOrEqual(0);

    const report = coverageReport(segs, [{ start, end: start + quote.length }]);
    expect(report.covered).toBe(1);
    expect(report.unmodelled.map((u) => u.label)).not.toContain('30(4)');
    // Its sub-items remain unmodelled: covering a parent does not cover a child.
    expect(report.unmodelled.map((u) => u.label)).toContain('30(4)(a)');
  });

  it('does not mark a parent covered because one of its sub-items was modelled', () => {
    const quote = '(a)a service contract, or';
    const start = text.indexOf(quote);
    expect(start).toBeGreaterThanOrEqual(0);

    const report = coverageReport(segs, [{ start, end: start + quote.length }]);
    const unmodelled = report.unmodelled.map((u) => u.label);
    expect(unmodelled).not.toContain('30(2)(a)');
    expect(unmodelled).toContain('30(2)');
  });

  it('attributes a rule by where its text was found, not by any claimed label', () => {
    // The property that makes coverage auditing trustworthy: a proposal could claim
    // any clause it likes, and the report would still be correct.
    const quote = 'the first of the goods';
    const start = text.indexOf(quote);
    expect(start).toBeGreaterThanOrEqual(0);

    const report = coverageReport(segs, [{ start, end: start + quote.length }]);
    const unmodelled = report.unmodelled.map((u) => u.label);
    // That phrase is unique to paragraph (6).
    expect(unmodelled).not.toContain('30(6)');
    expect(unmodelled).toContain('30(4)');
    expect(report.covered).toBe(1);
  });

  it('includes clause text so a reader can judge whether an omission matters', () => {
    const report = coverageReport(segs, []);
    const first = report.unmodelled.find((u) => u.label === '30(1)');
    expect(first?.text).toContain('The cancellation period ends as follows');
  });

  it('reports full coverage when every clause is intersected', () => {
    const report = coverageReport(segs, [{ start: 0, end: text.length }]);
    expect(report.covered).toBe(report.segments);
    expect(report.unmodelled).toEqual([]);
  });

  it('flags the unmodelled regulation 31 carve-out in the committed fixture', () => {
    // Corroboration from an independent direction: segmentation reports that reg. 30(1)
    // — "unless regulation 31 applies" — was never modelled, which is the same
    // boundary the analyzer reports as a gap. Two unrelated mechanisms agreeing.
    const parsed = deserialize(
      readFileSync(join(SOURCE, '..', 'ccr-reg-30.loophole.json'), 'utf8'),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const report = coverageReport(
      segs,
      parsed.value.rules.map((r) => r.source.span),
    );
    expect(report.covered).toBe(5);
    expect(report.segments).toBe(16);
    expect(report.unmodelled.map((u) => u.label)).toContain('30(1)');
  });
});
