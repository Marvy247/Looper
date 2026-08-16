import { describe, expect, it } from 'vitest';

import { parseRulesResponse, parseSchemaResponse } from '../src/extraction/protocol.js';
import { validateModel } from '../src/core/ir/validate.js';
import { SCHEMA_VERSION, type Expr, type PolicyModel } from '../src/core/ir/types.js';
import { makeDoc, v } from './helpers/model.js';

const codes = (result: ReturnType<typeof parseSchemaResponse> | ReturnType<typeof parseRulesResponse>) =>
  result.ok ? [] : result.error.map((e) => e.code);

const paths = (result: ReturnType<typeof parseRulesResponse>) =>
  result.ok ? [] : result.error.map((e) => e.path);

describe('parseSchemaResponse', () => {
  const good = {
    vars: [{ name: 'damaged', type: { kind: 'bool' }, description: 'the goods arrived damaged' }],
    decisions: [
      { name: 'refund', type: { kind: 'enum', values: ['grant', 'deny'] }, description: 'the outcome' },
    ],
  };

  it('accepts a well-formed schema', () => {
    const result = parseSchemaResponse(good);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.vars).toHaveLength(1);
      expect(result.value.decisions[0]?.type).toEqual({ kind: 'enum', values: ['grant', 'deny'] });
    }
  });

  it('accepts every finite domain kind', () => {
    const result = parseSchemaResponse({
      vars: [
        { name: 'a', type: { kind: 'bool' }, description: 'a' },
        { name: 'b', type: { kind: 'enum', values: ['x'] }, description: 'b' },
        { name: 'c', type: { kind: 'int', min: 0, max: 10, step: 2 }, description: 'c' },
        { name: 'd', type: { kind: 'dayOffset', min: 1, max: 30 }, description: 'd' },
      ],
      decisions: good.decisions,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a non-object response', () => {
    expect(codes(parseSchemaResponse('nope'))).toContain('protocol.notAnObject');
    expect(codes(parseSchemaResponse(null))).toContain('protocol.notAnObject');
  });

  it('rejects an unknown variable kind, naming the constraint', () => {
    const result = parseSchemaResponse({
      vars: [{ name: 'amount', type: { kind: 'float' }, description: 'money' }],
      decisions: good.decisions,
    });
    expect(codes(result)).toContain('protocol.unknownType');
    if (!result.ok) expect(result.error[0]?.message).toContain('finite domains');
  });

  it('rejects a missing description, since reports render it', () => {
    const result = parseSchemaResponse({
      vars: [{ name: 'damaged', type: { kind: 'bool' } }],
      decisions: good.decisions,
    });
    expect(codes(result)).toContain('protocol.badSchema');
  });

  it('rejects an enum whose values are not strings', () => {
    const result = parseSchemaResponse({
      vars: [{ name: 'x', type: { kind: 'enum', values: [1, 2] }, description: 'x' }],
      decisions: good.decisions,
    });
    expect(codes(result)).toContain('protocol.badType');
  });

  it('rejects domains that could never be valid, at the schema gate', () => {
    // Caught here rather than deferred to model validation: this is the boundary a human
    // reviews, so a problem found now comes with context instead of failing later.
    const bad = (type: unknown) =>
      codes(
        parseSchemaResponse({
          vars: [{ name: 'x', type, description: 'x' }],
          decisions: good.decisions,
        }),
      );

    expect(bad({ kind: 'enum', values: [] })).toContain('protocol.badType');
    expect(bad({ kind: 'enum', values: ['a', 'a'] })).toContain('protocol.badType');
    expect(bad({ kind: 'int', min: 0, max: 10, step: 0 })).toContain('protocol.badType');
    expect(bad({ kind: 'int', min: 0, max: 10, step: -1 })).toContain('protocol.badType');
    expect(bad({ kind: 'int', min: 10, max: 0, step: 1 })).toContain('protocol.badType');
    expect(bad({ kind: 'dayOffset', min: 30, max: 1 })).toContain('protocol.badType');
  });

  it('rejects an int with non-finite bounds', () => {
    const result = parseSchemaResponse({
      vars: [{ name: 'x', type: { kind: 'int', min: 0, max: 'ten', step: 1 }, description: 'x' }],
      decisions: good.decisions,
    });
    expect(codes(result)).toContain('protocol.badType');
  });

  it('rejects an empty schema', () => {
    expect(codes(parseSchemaResponse({ vars: [], decisions: good.decisions }))).toContain(
      'protocol.emptySchema',
    );
    expect(codes(parseSchemaResponse({ vars: good.vars, decisions: [] }))).toContain(
      'protocol.emptySchema',
    );
  });

  it('reports every problem, not only the first', () => {
    const result = parseSchemaResponse({
      vars: [
        { name: 42, type: { kind: 'bool' }, description: 'a' },
        { name: 'b', type: { kind: 'mystery' }, description: 'b' },
      ],
      decisions: good.decisions,
    });
    expect(codes(result).length).toBeGreaterThanOrEqual(2);
  });
});

describe('parseRulesResponse', () => {
  const atom: Expr = { node: 'atom', atom: { var: 'damaged', op: 'eq', value: true } };
  const good = { rules: [{ quote: 'some text', when: atom, then: { refund: 'grant' } }] };

  it('accepts a well-formed response', () => {
    const result = parseRulesResponse(good);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toHaveLength(1);
  });

  it('preserves an optional claimedClause and omits it when absent', () => {
    const withClause = parseRulesResponse({
      rules: [{ ...good.rules[0], claimedClause: '4.2' }],
    });
    expect(withClause.ok).toBe(true);
    if (withClause.ok) expect(withClause.value[0]?.claimedClause).toBe('4.2');

    const without = parseRulesResponse(good);
    if (without.ok) expect(without.value[0]?.claimedClause).toBeUndefined();
  });

  it('rejects a missing rules array', () => {
    expect(codes(parseRulesResponse({}))).toContain('protocol.missingRules');
  });

  it('rejects an empty or non-string quote', () => {
    expect(codes(parseRulesResponse({ rules: [{ ...good.rules[0], quote: '' }] }))).toContain(
      'protocol.badRule',
    );
    expect(codes(parseRulesResponse({ rules: [{ ...good.rules[0], quote: 7 }] }))).toContain(
      'protocol.badRule',
    );
  });

  it('rejects an unknown expression node and locates it', () => {
    // The reason this validation exists. An unrecognised node reaching the IR would be a
    // rule the analyzer silently treats as never firing.
    const result = parseRulesResponse({
      rules: [{ ...good.rules[0], when: { node: 'implies', of: [atom, atom] } }],
    });
    expect(codes(result)).toContain('protocol.unknownExprNode');
    expect(paths(result)).toContain('rules[0].when');
  });

  it('locates a malformed node deep in a nested expression', () => {
    const result = parseRulesResponse({
      rules: [
        {
          ...good.rules[0],
          when: { node: 'and', of: [atom, { node: 'not', of: { node: 'bogus' } }] },
        },
      ],
    });
    expect(paths(result)).toContain('rules[0].when.of[1].of');
  });

  it('rejects an unknown operator', () => {
    const result = parseRulesResponse({
      rules: [
        { ...good.rules[0], when: { node: 'atom', atom: { var: 'x', op: 'matches', value: 'y' } } },
      ],
    });
    expect(codes(result)).toContain('protocol.badExpr');
    expect(paths(result)).toContain('rules[0].when.atom.op');
  });

  it('rejects a non-literal atom value', () => {
    const result = parseRulesResponse({
      rules: [
        {
          ...good.rules[0],
          when: { node: 'atom', atom: { var: 'x', op: 'eq', value: { nested: true } } },
        },
      ],
    });
    expect(paths(result)).toContain('rules[0].when.atom.value');
  });

  it('accepts an array literal for in', () => {
    const result = parseRulesResponse({
      rules: [
        {
          ...good.rules[0],
          when: { node: 'atom', atom: { var: 'x', op: 'in', value: ['a', 'b'] } },
        },
      ],
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a non-literal outcome value', () => {
    const result = parseRulesResponse({
      rules: [{ ...good.rules[0], then: { refund: { nested: true } } }],
    });
    expect(codes(result)).toContain('protocol.badOutcome');
    expect(paths(result)).toContain('rules[0].then.refund');
  });

  it('rejects NaN and Infinity, which JSON round-trips as null', () => {
    expect(
      codes(
        parseRulesResponse({
          rules: [
            {
              ...good.rules[0],
              when: { node: 'atom', atom: { var: 'x', op: 'gt', value: Number.NaN } },
            },
          ],
        }),
      ),
    ).toContain('protocol.badExpr');
  });
});

describe('the validator now rejects unknown expression nodes', () => {
  it('reports an unrecognised node rather than ignoring it', () => {
    // Closing this hole is why protocol validation and validator validation both exist:
    // the walk over expression kinds previously fell through silently.
    const { doc, ref } = makeDoc('t', { '1': 'Damaged goods are refunded.' });
    const model = {
      schemaVersion: SCHEMA_VERSION,
      docs: [doc],
      vars: [v.bool('damaged')],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        {
          id: 'r1',
          when: { node: 'implies', of: [] } as unknown as Expr,
          then: { refund: 'grant' },
          source: ref('1'),
          needsReview: false,
          confidence: 1,
        },
      ],
      precedence: [],
    } as PolicyModel;

    const result = validateModel(model);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.map((e) => e.code)).toContain('expr.unknownNode');
  });
});
