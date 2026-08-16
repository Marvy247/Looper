import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { analyze } from '../src/core/analyzer/index.js';
import { validateModel } from '../src/core/ir/validate.js';
import { extract, proposeRules, proposeSchema, unresolvedCollisions } from '../src/extraction/extract.js';
import { groundAllPrecedence, groundPrecedence } from '../src/extraction/precedence.js';
import { parsePrecedenceResponse, type ProposedPrecedence } from '../src/extraction/protocol.js';
import { replayProvider, type ReplayFixture } from '../src/extraction/replay.js';
import { segment } from '../src/extraction/segment.js';
import type { CompletionProvider } from '../src/extraction/provider.js';
import type { PolicyDoc, Rule } from '../src/core/ir/types.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const regText = readFileSync(
  join(ROOT, 'examples', 'uk-consumer-refunds', 'source', 'ccr-2013-reg-30.txt'),
  'utf8',
);

// A small synthetic policy that genuinely contains overriding language, since reg. 30
// contains none between (4), (5) and (6) — which is the whole point of that fixture.
const OVERRIDE_TEXT = [
  '(1) Goods may be returned within 30 days for a full refund.',
  '(2) Notwithstanding paragraph (1), bespoke goods may not be returned.',
].join('\n');

const doc: PolicyDoc = { id: 'terms', title: 'Returns policy', text: OVERRIDE_TEXT };
const segments = segment(OVERRIDE_TEXT);

/** Compute a span by locating the text, rather than hardcoding offsets that drift. */
function spanOf(quote: string): { start: number; end: number } {
  const start = OVERRIDE_TEXT.indexOf(quote);
  if (start === -1) throw new Error(`test fixture quote not found: ${quote}`);
  return { start, end: start + quote.length };
}

const QUOTE_1 = '(1) Goods may be returned within 30 days for a full refund.';
const QUOTE_2 = '(2) Notwithstanding paragraph (1), bespoke goods may not be returned.';

const rules: readonly Rule[] = [
  {
    id: 'one',
    when: { node: 'atom', atom: { var: 'bespoke', op: 'eq', value: false } },
    then: { refund: 'grant' },
    source: { docId: 'terms', clause: '(1)', quote: QUOTE_1, span: spanOf(QUOTE_1) },
    needsReview: false,
    confidence: 1,
  },
  {
    id: 'two',
    when: { node: 'atom', atom: { var: 'bespoke', op: 'eq', value: true } },
    then: { refund: 'deny' },
    source: { docId: 'terms', clause: '(2)', quote: QUOTE_2, span: spanOf(QUOTE_2) },
    needsReview: false,
    confidence: 1,
  },
];

const proposal = (over: Partial<ProposedPrecedence> = {}): ProposedPrecedence => ({
  winnerClause: '(2)',
  loserClause: '(1)',
  overridingQuote: 'Notwithstanding paragraph (1)',
  ...over,
});

describe('parsePrecedenceResponse', () => {
  it('treats an absent precedence key as no proposals', () => {
    const result = parsePrecedenceResponse({ rules: [] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual([]);
  });

  it('parses well-formed entries', () => {
    const result = parsePrecedenceResponse({
      precedence: [
        { winnerClause: '(2)', loserClause: '(1)', overridingQuote: 'Notwithstanding paragraph (1)' },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toHaveLength(1);
  });

  it('requires overriding language to be present', () => {
    const result = parsePrecedenceResponse({
      precedence: [{ winnerClause: '(2)', loserClause: '(1)' }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.map((e) => e.path)).toContain('precedence[0].overridingQuote');
    }
  });

  it('rejects a non-array precedence value', () => {
    expect(parsePrecedenceResponse({ precedence: 'none' }).ok).toBe(false);
  });
});

describe('groundPrecedence', () => {
  it('grounds an override backed by verbatim language', () => {
    const result = groundPrecedence(proposal(), doc, segments, rules);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.grounded.precedence.winner).toBe('two');
    expect(result.grounded.precedence.loser).toBe('one');
    const { span, quote } = result.grounded.precedence.source;
    expect(OVERRIDE_TEXT.slice(span.start, span.end)).toBe(quote);
  });

  it('always requires approval, whatever the pass count', () => {
    // Three passes agreeing is evidence the reading is plausible, not evidence the document
    // says it. Approval is therefore unconditional.
    for (const passCount of [1, 3, 99]) {
      const result = groundPrecedence(proposal(), doc, segments, rules, passCount);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.grounded.requiresApproval).toBe(true);
        expect(result.grounded.passCount).toBe(passCount);
      }
    }
  });

  it('rejects an override whose language is not in the document', () => {
    const result = groundPrecedence(
      proposal({ overridingQuote: 'Clause (2) takes priority over clause (1)' }),
      doc,
      segments,
      rules,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.code).toBe('quoteNotFound');
      expect(result.rejection.message).toContain('never inferred');
    }
  });

  it('rejects a paraphrased override', () => {
    const result = groundPrecedence(
      proposal({ overridingQuote: 'Despite paragraph (1)' }),
      doc,
      segments,
      rules,
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a reference to a clause that produced no rule', () => {
    const result = groundPrecedence(proposal({ loserClause: '(9)' }), doc, segments, rules);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.message).toContain('no rule was extracted');
  });

  it('rejects an override when a clause produced several rules', () => {
    const twoFromOneClause: readonly Rule[] = [
      ...rules,
      { ...rules[0], id: 'one-b' } as Rule,
    ];
    const result = groundPrecedence(proposal(), doc, segments, twoFromOneClause);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.message).toContain('ambiguous');
  });

  it('rejects a self-override', () => {
    const result = groundPrecedence(
      proposal({ winnerClause: '(1)', loserClause: '(1)' }),
      doc,
      segments,
      rules,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejection.message).toContain('cannot override itself');
  });

  it('produces a precedence entry the IR validator accepts', () => {
    const result = groundPrecedence(proposal(), doc, segments, rules);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const model = {
      schemaVersion: 1 as const,
      docs: [doc],
      vars: [{ name: 'bespoke', type: { kind: 'bool' as const }, description: 'made to order' }],
      decisions: [
        {
          name: 'refund',
          type: { kind: 'enum' as const, values: ['grant', 'deny'] },
          description: 'the outcome',
        },
      ],
      rules,
      precedence: [result.grounded.precedence],
    };
    expect(validateModel(model).ok).toBe(true);
  });
});

describe('groundAllPrecedence', () => {
  it('deduplicates identical overrides and counts the passes', () => {
    const result = groundAllPrecedence(
      [proposal(), proposal(), proposal()],
      doc,
      segments,
      rules,
    );
    expect(result.grounded).toHaveLength(1);
    expect(result.grounded[0]?.passCount).toBe(3);
  });

  it('keeps rejections alongside survivors', () => {
    const result = groundAllPrecedence(
      [proposal(), proposal({ overridingQuote: 'invented priority language' })],
      doc,
      segments,
      rules,
    );
    expect(result.grounded).toHaveLength(1);
    expect(result.rejections).toHaveLength(1);
  });
});

describe('precedence in the pipeline', () => {
  /** The committed fixture with a precedence proposal added to one pass. */
  function fixtureWithPrecedence(quote: string): ReplayFixture {
    const parsed = JSON.parse(
      readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json'), 'utf8'),
    ) as { schema: unknown; rulePasses: Record<string, unknown>[] };

    const first = parsed.rulePasses[0];
    if (first !== undefined) {
      first['precedence'] = [
        { winnerClause: '30(6)', loserClause: '30(4)', overridingQuote: quote },
      ];
    }
    return { schema: parsed.schema, rulePasses: parsed.rulePasses };
  }

  const regDoc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text: regText };
  const regSegments = segment(regText);

  async function run(provider: CompletionProvider, passes = 3) {
    const schema = await proposeSchema(regDoc, regSegments, provider);
    if (!schema.ok) throw new Error('schema failed');
    const result = await proposeRules(regDoc, regSegments, schema.value.schema, provider, {
      passes,
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  it('never places precedence in the emitted model', async () => {
    // Reg. 30 contains no overriding language, so an invented one must be rejected — and
    // even a valid one would stay out of the model until approved.
    const result = await run(replayProvider(fixtureWithPrecedence('paragraph (6) prevails')));
    expect(result.model.precedence).toEqual([]);
    expect(result.proposedPrecedence).toEqual([]);
    expect(result.rejections.some((r) => r.code === 'quoteNotFound')).toBe(true);
  });

  it('rejects an override when the target clause yielded several variant rules', async () => {
    // Across three passes, clause 30(6) is modelled two different ways, so "the rule from
    // 30(6)" is genuinely ambiguous. Guessing which variant to subordinate would risk
    // suppressing a real contradiction.
    const result = await run(replayProvider(fixtureWithPrecedence('unless regulation 31 applies')), 3);
    expect(result.proposedPrecedence).toEqual([]);
    expect(result.rejections.some((r) => r.message.includes('ambiguous'))).toBe(true);
  });

  it('keeps a grounded override out of the model, pending approval', async () => {
    // Two passes, which agree, so each clause yields exactly one rule. The quoted text is
    // real text from reg. 30(1) but is not genuine overriding language between (4) and (6) —
    // which is precisely why a human has to decide. This is the case the gate exists for.
    const result = await run(replayProvider(fixtureWithPrecedence('unless regulation 31 applies')), 2);
    expect(result.proposedPrecedence).toHaveLength(1);
    expect(result.proposedPrecedence[0]?.requiresApproval).toBe(true);
    expect(result.proposedPrecedence[0]?.precedence.winner).toBe('30-6');
    expect(result.proposedPrecedence[0]?.precedence.loser).toBe('30-4');
    expect(result.model.precedence).toEqual([]);
    expect(validateModel(result.model).ok).toBe(true);
  });

  it('records unusable precedence as a rejection without failing the pass', async () => {
    const parsed = JSON.parse(
      readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json'), 'utf8'),
    ) as { schema: unknown; rulePasses: Record<string, unknown>[] };
    const first = parsed.rulePasses[0];
    if (first !== undefined) first['precedence'] = 'nonsense';

    const result = await run(replayProvider({ schema: parsed.schema, rulePasses: parsed.rulePasses }));
    // Rules still came through.
    expect(result.model.rules.length).toBeGreaterThan(0);
    expect(result.rejections.some((r) => r.message.includes('unusable precedence'))).toBe(true);
  });
});

describe('unresolvedCollisions', () => {
  it('surfaces contradicting rule pairs with their clause labels', async () => {
    const regDoc: PolicyDoc = { id: 'ccr-2013-reg-30', title: 'CCR 2013 reg. 30', text: regText };
    const regSegments = segment(regText);
    const provider = replayProvider(
      (() => {
        const parsed = JSON.parse(
          readFileSync(join(ROOT, 'tests', 'fixtures', 'replay-ccr-reg-30.json'), 'utf8'),
        ) as ReplayFixture;
        return parsed;
      })(),
    );

    const schema = await proposeSchema(regDoc, regSegments, provider);
    if (!schema.ok) return;
    const extracted = await proposeRules(regDoc, regSegments, schema.value.schema, provider, {
      passes: 3,
    });
    if (!extracted.ok) return;

    const validation = validateModel(extracted.value.model);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    const collisions = unresolvedCollisions(analyze(validation.value));
    expect(collisions.length).toBeGreaterThan(0);
    for (const collision of collisions) {
      expect(collision.ruleIds).toHaveLength(2);
      expect(collision.clauses).toHaveLength(2);
    }
  });

  it('reports nothing for a policy with no contradictions', async () => {
    const inlineSchema = {
      vars: [{ name: 'bespoke', type: { kind: 'bool' }, description: 'made to order' }],
      decisions: [
        {
          name: 'refund',
          type: { kind: 'enum', values: ['grant', 'deny'] },
          description: 'the outcome',
        },
      ],
    };

    const inlineRules = {
      rules: [
        {
          quote: '(1) Goods may be returned within 30 days for a full refund.',
          claimedClause: '(1)',
          when: { node: 'atom', atom: { var: 'bespoke', op: 'eq', value: false } },
          then: { refund: 'grant' },
        },
        {
          quote: '(2) Notwithstanding paragraph (1), bespoke goods may not be returned.',
          claimedClause: '(2)',
          when: { node: 'atom', atom: { var: 'bespoke', op: 'eq', value: true } },
          then: { refund: 'deny' },
        },
      ],
    };

    const inline: CompletionProvider = {
      name: 'inline',
      complete: (request) =>
        Promise.resolve({ json: request.purpose === 'schema' ? inlineSchema : inlineRules }),
    };

    const result = await extract(OVERRIDE_TEXT, 'terms', 'Returns policy', {
      provider: inline,
      decideSchema: () => ({ kind: 'accept' }),
      passes: 1,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const validation = validateModel(result.value.model);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    // The two clauses are mutually exclusive, so there is no collision to resolve — which is
    // also why the override language in (2) is not needed for consistency here.
    expect(unresolvedCollisions(analyze(validation.value))).toEqual([]);
  });
});
