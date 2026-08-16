import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  applySchemaDecision,
  extract,
  proposeRules,
  proposeSchema,
  type SchemaDecision,
} from '../src/extraction/extract.js';
import type { Schema } from '../src/extraction/ground.js';
import { buildRulesPrompt, buildSchemaPrompt } from '../src/extraction/prompts.js';
import { parseReplayFixture, replayProvider } from '../src/extraction/replay.js';
import { segment } from '../src/extraction/segment.js';
import type { CompletionProvider, CompletionRequest } from '../src/extraction/provider.js';
import { serialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';
import type { PolicyDoc } from '../src/core/ir/types.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const text = readFileSync(
  join(ROOT, 'examples', 'uk-consumer-refunds', 'source', 'ccr-2013-reg-30.txt'),
  'utf8',
);
const doc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text };
const segments = segment(text);

function fixture() {
  const parsed = parseReplayFixture(
    readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json'), 'utf8'),
  );
  if (!parsed.ok) throw new Error('fixture failed to parse');
  return parsed.value;
}

/** Wraps a provider to record every request it received. */
function recording(inner: CompletionProvider) {
  const requests: CompletionRequest[] = [];
  return {
    requests,
    provider: {
      name: inner.name,
      complete(request: CompletionRequest) {
        requests.push(request);
        return inner.complete(request);
      },
    } satisfies CompletionProvider,
  };
}

const accept = (): SchemaDecision => ({ kind: 'accept' });

describe('buildSchemaPrompt', () => {
  const prompt = buildSchemaPrompt(doc, segments);

  it('includes the document and its clause structure', () => {
    expect(prompt).toContain(text);
    expect(prompt).toContain('30(4)');
    expect(prompt).toContain('30(2)(a)');
  });

  it('states the finite-domain constraint and forbids open-ended types', () => {
    expect(prompt).toContain('finite, explicitly bounded domain');
    expect(prompt).toContain('Do not propose unbounded numbers');
    for (const kind of ['bool', 'enum', 'int', 'dayOffset']) {
      expect(prompt).toContain(`"kind": "${kind}"`);
    }
  });

  it('asks for descriptions written for readers', () => {
    expect(prompt).toContain('Reports are');
    expect(prompt).toContain('not as identifiers');
  });

  it('does not ask for rules', () => {
    expect(prompt).toContain('Do not write any rules yet');
  });
});

describe('buildRulesPrompt', () => {
  const schema: Schema = {
    vars: [
      { name: 'contractType', type: { kind: 'enum', values: ['service', 'sales'] }, description: 'the kind of contract' },
      { name: 'day', type: { kind: 'dayOffset', min: 1, max: 30 }, description: 'days since delivery' },
    ],
    decisions: [
      { name: 'periodRunsFrom', type: { kind: 'enum', values: ['a', 'b'] }, description: 'the reference event' },
    ],
  };
  const prompt = buildRulesPrompt(doc, segments, schema);

  it('presents the schema as a closed vocabulary, with permitted values spelled out', () => {
    expect(prompt).toContain('this is closed');
    expect(prompt).toContain('contractType');
    expect(prompt).toContain('"service", "sales"');
    expect(prompt).toContain('dayOffset 1..30');
    expect(prompt).toContain('the kind of contract');
  });

  it('demands character-for-character quotation and explains the consequence', () => {
    expect(prompt).toContain('character for character');
    expect(prompt).toContain('discarded');
    expect(prompt).toContain('Do not correct spelling');
  });

  it('forbids inventing precedence between clauses', () => {
    // The failure mode that would produce confident wrong answers.
    expect(prompt).toContain('Do not invent a priority between clauses');
  });

  it('tells the model that omitting non-decision clauses is correct', () => {
    expect(prompt).toContain('Omitting them is correct');
  });
});

describe('proposeSchema', () => {
  it('parses a replayed schema response', async () => {
    const result = await proposeSchema(doc, segments, replayProvider(fixture()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schema.vars.map((v) => v.name)).toContain('contractType');
    expect(result.value.schema.decisions.map((d) => d.name)).toEqual(['periodRunsFrom']);
  });

  it('reports a malformed schema with the underlying problems', async () => {
    const broken: CompletionProvider = {
      name: 'broken',
      complete: () => Promise.resolve({ json: { vars: 'not an array', decisions: [] } }),
    };
    const result = await proposeSchema(doc, segments, broken);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('extract.malformedSchema');
      expect(result.error.details?.length).toBeGreaterThan(0);
    }
  });

  it('surfaces a provider failure rather than throwing', async () => {
    const failing: CompletionProvider = {
      name: 'failing',
      complete: () => Promise.reject(new Error('connection reset')),
    };
    const result = await proposeSchema(doc, segments, failing);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('extract.providerFailed');
      expect(result.error.message).toContain('connection reset');
    }
  });
});

describe('applySchemaDecision', () => {
  const proposed: Schema = {
    vars: [{ name: 'damaged', type: { kind: 'bool' }, description: 'arrived damaged' }],
    decisions: [
      { name: 'refund', type: { kind: 'enum', values: ['grant', 'deny'] }, description: 'outcome' },
    ],
  };

  it('accepts', () => {
    const result = applySchemaDecision(proposed, accept());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(proposed);
  });

  it('rejects with the reason', () => {
    const result = applySchemaDecision(proposed, { kind: 'reject', reason: 'misses the digital case' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('extract.schemaRejected');
      expect(result.error.message).toContain('misses the digital case');
    }
  });

  it('accepts a valid edit', () => {
    const edited: Schema = {
      ...proposed,
      vars: [
        ...proposed.vars,
        { name: 'onSale', type: { kind: 'bool' }, description: 'bought in a sale' },
      ],
    };
    const result = applySchemaDecision(proposed, { kind: 'edit', schema: edited });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.vars).toHaveLength(2);
  });

  it('re-validates an edited schema rather than trusting the human', () => {
    // The analyzer's invariants have to hold regardless of who wrote the schema.
    const broken = {
      vars: [{ name: 'x', type: { kind: 'enum', values: [] }, description: 'x' }],
      decisions: proposed.decisions,
    } as Schema;
    const result = applySchemaDecision(proposed, { kind: 'edit', schema: broken });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('extract.editedSchemaInvalid');
  });
});

describe('proposeRules', () => {
  async function run(passes: number) {
    const schema = await proposeSchema(doc, segments, replayProvider(fixture()));
    if (!schema.ok) throw new Error('schema failed');
    const result = await proposeRules(doc, segments, schema.value.schema, replayProvider(fixture()), {
      passes,
    });
    if (!result.ok) throw new Error(`extraction failed: ${result.error.message}`);
    return result.value;
  }

  it('emits a model that validates unmodified', async () => {
    const result = await run(3);
    expect(validateModel(result.model).ok).toBe(true);
  });

  it('is structurally indistinguishable from a hand-authored model', async () => {
    const result = await run(3);
    const parsed = JSON.parse(serialize(result.model)) as Record<string, unknown>;

    // Same top-level shape as the committed hand-authored fixture: no extra provenance
    // fields, no timestamps, nothing that marks it as machine-produced.
    expect(Object.keys(parsed).sort()).toEqual([
      'decisions',
      'docs',
      'precedence',
      'rules',
      'schemaVersion',
      'vars',
    ]);
    for (const rule of result.model.rules) {
      expect(Object.keys(rule).sort()).toEqual([
        'confidence',
        'id',
        'needsReview',
        'source',
        'then',
        'when',
      ]);
    }
  });

  it('records rejections rather than dropping them', async () => {
    const result = await run(3);
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0]?.code).toBe('quoteNotFound');
  });

  it('reports coverage against the document', async () => {
    const result = await run(3);
    expect(result.coverage.segments).toBe(16);
    expect(result.coverage.unmodelled.map((u) => u.label)).toContain('30(1)');
  });

  it('never emits precedence, because it is never inferred', async () => {
    const result = await run(3);
    expect(result.model.precedence).toEqual([]);
  });

  it('sends an identical prompt to every pass, so passes cannot influence each other', async () => {
    const schema = await proposeSchema(doc, segments, replayProvider(fixture()));
    if (!schema.ok) return;

    const { provider, requests } = recording(replayProvider(fixture()));
    await proposeRules(doc, segments, schema.value.schema, provider, { passes: 3 });

    const rulePrompts = requests.filter((r) => r.purpose === 'rules').map((r) => r.prompt);
    expect(rulePrompts).toHaveLength(3);
    expect(new Set(rulePrompts).size).toBe(1);

    // Stronger than "identical to each other": identical to the prompt built purely from
    // the inputs. That proves no response could have leaked into it.
    const expected = buildRulesPrompt(doc, segments, schema.value.schema);
    for (const prompt of rulePrompts) expect(prompt).toBe(expected);
  });

  it('flags everything when run with a single pass', async () => {
    const result = await run(1);
    expect(result.passes).toBe(1);
    expect(result.model.rules.every((r) => r.needsReview)).toBe(true);
  });

  it('rejects a non-positive pass count', async () => {
    const schema = await proposeSchema(doc, segments, replayProvider(fixture()));
    if (!schema.ok) return;
    const result = await proposeRules(doc, segments, schema.value.schema, replayProvider(fixture()), {
      passes: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('extract.badPassCount');
  });

  it('reports which pass failed when the provider gives up', async () => {
    const schema = await proposeSchema(doc, segments, replayProvider(fixture()));
    if (!schema.ok) return;

    let calls = 0;
    const flaky: CompletionProvider = {
      name: 'flaky',
      complete(request) {
        calls += 1;
        if (request.purpose === 'rules' && calls > 1) return Promise.reject(new Error('boom'));
        return replayProvider(fixture()).complete(request);
      },
    };
    const result = await proposeRules(doc, segments, schema.value.schema, flaky, { passes: 3 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('pass 2 of 3');
  });
});

describe('extract', () => {
  it('runs both phases through the approval gate', async () => {
    const result = await extract(text, doc.id, doc.title, {
      provider: replayProvider(fixture()),
      decideSchema: accept,
      passes: 3,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(validateModel(result.value.model).ok).toBe(true);
    expect(result.value.model.rules.length).toBeGreaterThan(0);
  });

  it('stops when the schema is rejected, before any rule pass runs', async () => {
    const { provider, requests } = recording(replayProvider(fixture()));
    const result = await extract(text, doc.id, doc.title, {
      provider,
      decideSchema: () => ({ kind: 'reject', reason: 'wrong shape' }),
    });
    expect(result.ok).toBe(false);
    expect(requests.filter((r) => r.purpose === 'rules')).toHaveLength(0);
  });

  it('uses an edited schema for the rule phase', async () => {
    const result = await extract(text, doc.id, doc.title, {
      provider: replayProvider(fixture()),
      passes: 1,
      decideSchema: (proposed) => ({
        kind: 'edit',
        schema: {
          ...proposed,
          vars: proposed.vars.filter((v) => v.name !== 'regularDeliveryDefinedPeriod'),
        },
      }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.model.vars.map((v) => v.name)).not.toContain('regularDeliveryDefinedPeriod');
    // Rules referring to the removed variable can no longer be grounded, and are rejected
    // rather than silently repaired.
    expect(
      result.value.rejections.some((r) => r.details?.includes('atom.unknownVariable')),
    ).toBe(true);
  });

  it('is deterministic', async () => {
    const run = async () => {
      const result = await extract(text, doc.id, doc.title, {
        provider: replayProvider(fixture()),
        decideSchema: accept,
        passes: 3,
      });
      if (!result.ok) throw new Error('failed');
      return serialize(result.value.model);
    };
    expect(await run()).toBe(await run());
  });
});
