import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { groundAll } from '../src/extraction/ground.js';
import { parseRulesResponse, parseSchemaResponse } from '../src/extraction/protocol.js';
import { RateLimitError, withRetry, type CompletionProvider } from '../src/extraction/provider.js';
import { parseReplayFixture, replayProvider } from '../src/extraction/replay.js';
import { scoreProposals } from '../src/extraction/score.js';
import { coverageReport, segment } from '../src/extraction/segment.js';
import { validateModel } from '../src/core/ir/validate.js';
import { SCHEMA_VERSION, type PolicyDoc, type PolicyModel } from '../src/core/ir/types.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const text = readFileSync(
  join(ROOT, 'examples', 'uk-consumer-refunds', 'source', 'ccr-2013-reg-30.txt'),
  'utf8',
);
const doc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text };

function fixture() {
  const parsed = parseReplayFixture(
    readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json'), 'utf8'),
  );
  if (!parsed.ok) throw new Error(`fixture failed to parse: ${parsed.error.message}`);
  return parsed.value;
}

describe('parseReplayFixture', () => {
  it('parses the committed fixture', () => {
    const f = fixture();
    expect(f.rulePasses).toHaveLength(3);
  });

  it('rejects malformed fixtures', () => {
    expect(parseReplayFixture('{ not json').ok).toBe(false);
    expect(parseReplayFixture('[]').ok).toBe(false);
    expect(parseReplayFixture(JSON.stringify({ rulePasses: [] })).ok).toBe(false);
    expect(parseReplayFixture(JSON.stringify({ schema: {} })).ok).toBe(false);
  });
});

describe('replayProvider', () => {
  it('serves the schema response', async () => {
    const provider = replayProvider(fixture());
    const response = await provider.complete({ purpose: 'schema', prompt: 'ignored', passIndex: 0 });
    expect(parseSchemaResponse(response.json).ok).toBe(true);
  });

  it('serves each pass by index', async () => {
    const provider = replayProvider(fixture());
    for (const passIndex of [0, 1, 2]) {
      const response = await provider.complete({ purpose: 'rules', prompt: 'ignored', passIndex });
      expect(parseRulesResponse(response.json).ok).toBe(true);
    }
  });

  it('fails loudly when asked for a pass it does not have', async () => {
    // A silent empty response would let a test configured for more passes than the fixture
    // provides quietly measure the wrong thing.
    const provider = replayProvider(fixture());
    await expect(
      provider.complete({ purpose: 'rules', prompt: 'ignored', passIndex: 9 }),
    ).rejects.toThrow(/3 rule passes/);
  });

  it('ignores prompt text, so fixtures survive prompt rewording', async () => {
    const provider = replayProvider(fixture());
    const a = await provider.complete({ purpose: 'rules', prompt: 'one wording', passIndex: 0 });
    const b = await provider.complete({ purpose: 'rules', prompt: 'quite another', passIndex: 0 });
    expect(a.json).toEqual(b.json);
  });
});

describe('withRetry', () => {
  function flaky(failures: number): { provider: CompletionProvider; calls: () => number } {
    let calls = 0;
    return {
      calls: () => calls,
      provider: {
        name: 'flaky',
        complete(): Promise<{ json: unknown }> {
          calls += 1;
          if (calls <= failures) return Promise.reject(new RateLimitError('slow down'));
          return Promise.resolve({ json: { rules: [] } });
        },
      },
    };
  }

  const request = { purpose: 'rules' as const, prompt: 'p', passIndex: 0 };

  it('retries a rate limit and succeeds', async () => {
    const { provider, calls } = flaky(2);
    const waits: number[] = [];
    const wrapped = withRetry(provider, {
      baseDelayMs: 100,
      sleep: async (ms) => {
        waits.push(ms);
      },
      notify: () => {},
    });

    await wrapped.complete(request);
    expect(calls()).toBe(3);
    expect(waits).toEqual([100, 200]); // deterministic exponential backoff
  });

  it('announces every wait, so a pause is never mistaken for a hang', async () => {
    const { provider } = flaky(1);
    const messages: string[] = [];
    const wrapped = withRetry(provider, {
      baseDelayMs: 100,
      sleep: async () => {},
      notify: (m) => messages.push(m),
    });

    await wrapped.complete(request);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('rate limited');
    expect(messages[0]).toContain('waiting');
  });

  it('honours a provider-supplied retry delay over its own backoff', async () => {
    let calls = 0;
    const provider: CompletionProvider = {
      name: 'precise',
      complete(): Promise<{ json: unknown }> {
        calls += 1;
        if (calls === 1) return Promise.reject(new RateLimitError('wait', 4321));
        return Promise.resolve({ json: {} });
      },
    };
    const waits: number[] = [];
    await withRetry(provider, {
      baseDelayMs: 100,
      sleep: async (ms) => {
        waits.push(ms);
      },
      notify: () => {},
    }).complete(request);
    expect(waits).toEqual([4321]);
  });

  it('gives up after the attempt limit', async () => {
    const { provider, calls } = flaky(99);
    const wrapped = withRetry(provider, {
      maxAttempts: 3,
      baseDelayMs: 1,
      sleep: async () => {},
      notify: () => {},
    });
    await expect(wrapped.complete(request)).rejects.toThrow(/after 3 attempts/);
    expect(calls()).toBe(3);
  });

  it('does not retry errors that are not rate limits', async () => {
    let calls = 0;
    const provider: CompletionProvider = {
      name: 'broken',
      complete(): Promise<{ json: unknown }> {
        calls += 1;
        return Promise.reject(new Error('malformed response'));
      },
    };
    await expect(
      withRetry(provider, { sleep: async () => {}, notify: () => {} }).complete(request),
    ).rejects.toThrow('malformed response');
    expect(calls).toBe(1);
  });

  it('caps the delay', async () => {
    const { provider } = flaky(4);
    const waits: number[] = [];
    await withRetry(provider, {
      baseDelayMs: 1000,
      maxDelayMs: 1500,
      sleep: async (ms) => {
        waits.push(ms);
      },
      notify: () => {},
    }).complete(request);
    expect(Math.max(...waits)).toBe(1500);
  });
});

describe('the pipeline, end to end against the replay provider', () => {
  it('runs with no network and no API key', async () => {
    // Deliberately not asserting on the environment: nothing in this path reads one.
    const provider = replayProvider(fixture());
    const segments = segment(text);

    const schemaResponse = await provider.complete({ purpose: 'schema', prompt: '', passIndex: 0 });
    const schema = parseSchemaResponse(schemaResponse.json);
    expect(schema.ok).toBe(true);
    if (!schema.ok) return;

    const passes = [];
    const allRejections = [];
    for (const passIndex of [0, 1, 2]) {
      const response = await provider.complete({ purpose: 'rules', prompt: '', passIndex });
      const proposals = parseRulesResponse(response.json);
      expect(proposals.ok).toBe(true);
      if (!proposals.ok) return;

      const { grounded, rejections } = groundAll(proposals.value, doc, segments, schema.value);
      passes.push(grounded);
      allRejections.push(...rejections);
    }

    // The paraphrase in pass 3 must have been rejected, not quietly accepted.
    expect(allRejections).toHaveLength(1);
    expect(allRejections[0]?.code).toBe('quoteNotFound');

    const { rules, passes: n } = scoreProposals(passes);
    expect(n).toBe(3);

    // Paragraph (4) was proposed identically three times; (6) was modelled two different
    // ways, so both variants survive with fractional confidence.
    const byConfidence = [...rules].sort((a, b) => b.confidence - a.confidence);
    expect(byConfidence[0]?.confidence).toBe(1);
    expect(byConfidence[0]?.needsReview).toBe(false);
    expect(rules.filter((r) => r.needsReview)).toHaveLength(2);
    expect(rules.filter((r) => r.confidence === 2 / 3)).toHaveLength(1);
    expect(rules.filter((r) => r.confidence === 1 / 3)).toHaveLength(1);

    // The emitted model must load without modification.
    const model: PolicyModel = {
      schemaVersion: SCHEMA_VERSION,
      docs: [doc],
      vars: schema.value.vars,
      decisions: schema.value.decisions,
      rules,
      precedence: [],
    };
    const validation = validateModel(model);
    expect(validation.ok).toBe(true);

    // Coverage is reported against the same document, deterministically.
    const coverage = coverageReport(
      segments,
      rules.map((r) => r.source.span),
    );
    expect(coverage.covered).toBeGreaterThan(0);
    expect(coverage.unmodelled.map((u) => u.label)).toContain('30(1)');
  });

  it('is deterministic across repeated runs', async () => {
    const run = async (): Promise<string> => {
      const provider = replayProvider(fixture());
      const segments = segment(text);
      const schemaResponse = await provider.complete({ purpose: 'schema', prompt: '', passIndex: 0 });
      const schema = parseSchemaResponse(schemaResponse.json);
      if (!schema.ok) throw new Error('schema failed');

      const passes = [];
      for (const passIndex of [0, 1, 2]) {
        const response = await provider.complete({ purpose: 'rules', prompt: '', passIndex });
        const proposals = parseRulesResponse(response.json);
        if (!proposals.ok) throw new Error('proposals failed');
        passes.push(groundAll(proposals.value, doc, segments, schema.value).grounded);
      }
      return JSON.stringify(scoreProposals(passes).rules);
    };

    expect(await run()).toBe(await run());
  });
});
