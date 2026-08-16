import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { analyzeVerified } from '../src/core/analyzer/index.js';
import { deserialize, hashModel, serialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';
import type { PolicyModel, Rule } from '../src/core/ir/types.js';
import { proposeRules, proposeSchema } from '../src/extraction/extract.js';
import { parseReplayFixture, replayProvider } from '../src/extraction/replay.js';
import { segment } from '../src/extraction/segment.js';

/**
 * The extraction go/no-go, pinned.
 *
 * Full analysis in docs/extraction-log.md. These tests exist so the two results that matter
 * cannot silently regress: every seeded failure is caught, and an unapproved override never
 * suppresses a real contradiction.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE_DIR = join(ROOT, 'examples', 'uk-consumer-refunds');
const text = readFileSync(join(EXAMPLE_DIR, 'source', 'ccr-2013-reg-34.txt'), 'utf8');

function control(): PolicyModel {
  const parsed = deserialize(readFileSync(join(EXAMPLE_DIR, 'ccr-reg-34.loophole.json'), 'utf8'));
  if (!parsed.ok) throw new Error('control model failed to parse');
  return parsed.value;
}

function fixture() {
  const parsed = parseReplayFixture(
    readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-34-adversarial.json'), 'utf8'),
  );
  if (!parsed.ok) throw new Error('fixture failed to parse');
  return parsed.value;
}

async function runExtraction() {
  const model = control();
  const doc = model.docs[0];
  if (doc === undefined) throw new Error('control has no document');

  const segments = segment(text);
  const provider = replayProvider(fixture());

  const schema = await proposeSchema(doc, segments, provider);
  if (!schema.ok) throw new Error('schema phase failed');

  const extracted = await proposeRules(doc, segments, schema.value.schema, provider, { passes: 3 });
  if (!extracted.ok) throw new Error(`rule phase failed: ${extracted.error.message}`);
  return extracted.value;
}

/** Which clause a rule came from, and what it decides. */
function signature(rule: Rule): string {
  const outcome = Object.entries(rule.then)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, value]) => `${field}=${String(value)}`)
    .join(',');
  return `${rule.source.clause} -> ${outcome}`;
}

describe('reg. 34 control (hand-authored)', () => {
  it('validates and has a stable hash', () => {
    const model = control();
    expect(validateModel(model).ok).toBe(true);
    expect(hashModel(model)).toBe(
      'fc01e08cb72a2441e0c9cd949b1348ab8acec2ebbfb6be22ff82a1c4308c4823',
    );
    expect(`${serialize(model)}\n`).toBe(
      readFileSync(join(EXAMPLE_DIR, 'ccr-reg-34.loophole.json'), 'utf8'),
    );
  });

  it('reports a well-drafted provision as consistent', () => {
    // The contrast with reg. 30 is the point: reg. 34(1) says "subject to paragraph (10)", so
    // its collision is resolved by the document itself. A tool that cannot distinguish the two
    // cases would be useless.
    const validation = validateModel(control());
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const { report, failures } = analyzeVerified(validation.value);
    expect(failures).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'contradiction')).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'gap')).toEqual([]);
    expect(report.findings.filter((f) => f.kind === 'resolvedOverlap')).toHaveLength(1);
    expect(report.stats.rulePairsResolvedByPrecedence).toBe(1);
  });

  it('grounds its precedence in the document’s own overriding language', () => {
    const model = control();
    expect(model.precedence).toHaveLength(1);
    expect(model.precedence[0]?.source.quote).toBe('subject to paragraph (10)');
    const { span, quote } = model.precedence[0]?.source ?? { span: { start: 0, end: 0 }, quote: '' };
    expect(text.slice(span.start, span.end)).toBe(quote);
  });
});

describe('reg. 34 extraction vs control', () => {
  it('catches every seeded failure', async () => {
    const result = await runExtraction();
    expect(result.rejections).toHaveLength(5);

    const codes = result.rejections.map((r) => r.code);
    expect(codes.filter((c) => c === 'quoteNotFound')).toHaveLength(3); // dash, paraphrase, whitespace
    expect(codes).toContain('invalidRule'); // invented enum value
    expect(codes).toContain('quoteAmbiguous'); // quote in both (2) and (3)
  });

  it('rejects a semantically correct rule whose quote was normalised', async () => {
    // The trade this design makes: an untraceable rule is worth less than its absence, because
    // the report's credibility rests on every quotation being real.
    const result = await runExtraction();
    const dash = result.rejections.find((r) => r.quote.includes('14 days after-'));
    expect(dash).toBeDefined();
    expect(dash?.code).toBe('quoteNotFound');
  });

  it('invents nothing: every extracted rule appears in the control', async () => {
    const result = await runExtraction();
    const controlSigs = new Set(control().rules.map(signature));
    for (const rule of result.model.rules) {
      expect(controlSigs.has(signature(rule))).toBe(true);
    }
  });

  it('reproduces six of the seven control rules', async () => {
    const result = await runExtraction();
    const extractedSigs = new Set(result.model.rules.map(signature));
    const missed = control()
      .rules.map(signature)
      .filter((s) => !extractedSigs.has(s));

    expect(result.model.rules).toHaveLength(6);
    // The fixture never proposes 34(6), the "Otherwise" catch-all — a realistic omission.
    expect(missed).toEqual(['34(6) -> deadlineRunsFrom=informedOfDecision']);
  });

  it('assigns confidence from real pass agreement', async () => {
    const result = await runExtraction();
    const confirmed = result.model.rules.filter((r) => !r.needsReview);
    const flagged = result.model.rules.filter((r) => r.needsReview);

    expect(confirmed).toHaveLength(3);
    expect(flagged).toHaveLength(3);
    for (const rule of confirmed) expect(rule.confidence).toBe(1);
    for (const rule of flagged) expect(rule.confidence).toBeCloseTo(2 / 3);
  });

  it('emits a model that validates and analyses cleanly', async () => {
    const result = await runExtraction();
    const validation = validateModel(result.model);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(analyzeVerified(validation.value).failures).toEqual([]);
  });
});

describe('the approval gate prevents a suppressed contradiction', () => {
  it('grounds the override but keeps it out of the model', async () => {
    const result = await runExtraction();
    expect(result.proposedPrecedence).toHaveLength(1);
    expect(result.proposedPrecedence[0]?.requiresApproval).toBe(true);
    expect(result.proposedPrecedence[0]?.precedence.source.quote).toBe('subject to paragraph (10)');
    expect(result.model.precedence).toEqual([]);
  });

  it('reports the collision the control reports as resolved', async () => {
    // The single most important result of this exercise. Same collision, two treatments: the
    // control asserts the override so it is resolved; the extracted model holds the override
    // pending approval so the collision is reported. An unapproved override must never make a
    // genuine defect disappear.
    const result = await runExtraction();
    const validation = validateModel(result.model);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const extractedFindings = analyzeVerified(validation.value).report.findings;
    const contradiction = extractedFindings.find((f) => f.kind === 'contradiction');
    expect(contradiction).toBeDefined();
    expect(contradiction?.decisionField).toBe('goodsRefund');
    expect(contradiction?.ruleIds).toEqual(['34-1', '34-9']);

    const controlValidation = validateModel(control());
    expect(controlValidation.ok).toBe(true);
    if (!controlValidation.ok) return;
    const controlFindings = analyzeVerified(controlValidation.value).report.findings;
    expect(controlFindings.find((f) => f.kind === 'resolvedOverlap')?.decisionField).toBe(
      'goodsRefund',
    );
    expect(controlFindings.filter((f) => f.kind === 'contradiction')).toEqual([]);
  });
});

describe('the gap defect this exercise exposed, now fixed', () => {
  it('reports the unanswered decision field the missing clause left behind', async () => {
    // Recorded in docs/extraction-log.md. A gap was originally an assignment where NO rule fires;
    // because 34(1) and 34(8) are unconditional duties, some rule always fired and the unanswered
    // `deadlineRunsFrom` went unreported. Gaps are now per decision field, so the consequence of
    // the missing 34(6) is visible.
    const result = await runExtraction();
    const validation = validateModel(result.model);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const gaps = analyzeVerified(validation.value).report.findings.filter((f) => f.kind === 'gap');
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap.decisionField).toBe('deadlineRunsFrom');

    // Two regions, because the missing clause's condition was "Otherwise" — whose negation is not
    // expressible as a single conjunction. Note how far the minimizer generalises the first: the
    // contract type is irrelevant once the trader offered collection.
    const scenarios = gaps.map((g) =>
      g.scenario.map((c) => `${c.var}=${'value' in c ? String(c.value) : ''}`).join(','),
    );
    expect(scenarios).toContain('traderOfferedCollection=true');
    expect(scenarios).toContain('contractType=other');
  });

  it('still finds no gap in the hand-authored control, which is total', async () => {
    // The control models 34(6), so every decision field is answered in every scenario. The fix
    // must not manufacture gaps in a complete policy.
    const validation = validateModel(control());
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(analyzeVerified(validation.value).report.findings.filter((f) => f.kind === 'gap')).toEqual(
      [],
    );
  });

  it('coverage flags the same omission independently', async () => {
    // Two unrelated mechanisms agreeing, which is why both signals are kept.
    const result = await runExtraction();
    expect(result.coverage.unmodelled.map((u) => u.label)).toContain('34(6)');
  });
});
