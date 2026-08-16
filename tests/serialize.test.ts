import { describe, expect, it } from 'vitest';
import { deserialize, hashModel, serialize } from '../src/core/ir/serialize.js';
import { validateModel } from '../src/core/ir/validate.js';
import { validBaseline } from './helpers/model.js';

describe('serialize', () => {
  it('sorts object keys lexicographically at every level', () => {
    const { model } = validBaseline();
    const json = serialize(model);
    const topLevel = [...json.matchAll(/^\{|"(\w+)":/g)].map((m) => m[1]).filter(Boolean);
    // First five top-level keys, in sorted order.
    expect(topLevel.slice(0, 5)).toEqual(['decisions', 'description', 'name', 'type', 'kind']);
    expect(json.startsWith('{"decisions":')).toBe(true);
  });

  it('preserves array order, which is semantic', () => {
    const { model } = validBaseline();
    const json = serialize(model);
    expect(json.indexOf('"r4"')).toBeLessThan(json.indexOf('"r9"'));

    // Scoped to the vars block: "storeCredit" also appears earlier inside a
    // rule's atom, so a global indexOf comparison would prove nothing about the
    // enum's declaration order — which is what defines odometer order.
    const vars = json.slice(json.indexOf('"vars":'));
    expect(vars.indexOf('"card"')).toBeLessThan(vars.indexOf('"storeCredit"'));
  });

  it('is byte-stable across repeated calls', () => {
    const { model } = validBaseline();
    expect(serialize(model)).toBe(serialize(model));
    expect(hashModel(model)).toBe(hashModel(model));
  });

  it('produces identical bytes for models built with different key insertion order', () => {
    const { model } = validBaseline();
    const reordered = {
      precedence: model.precedence,
      rules: model.rules,
      decisions: model.decisions,
      vars: model.vars,
      docs: model.docs,
      schemaVersion: model.schemaVersion,
    };
    expect(serialize(reordered as typeof model)).toBe(serialize(model));
  });

  it('writes numbers without exponent notation', () => {
    expect(serialize({ n: 1e-7 } as never)).toBe('{"n":0.0000001}');
    expect(serialize({ n: 0.85 } as never)).toBe('{"n":0.85}');
    expect(serialize({ n: -0.0000003 } as never)).toBe('{"n":-0.0000003}');
    expect(serialize({ n: 1200000 } as never)).toBe('{"n":1200000}');
    expect(serialize({ n: 0 } as never)).toBe('{"n":0}');
    expect(serialize({ n: -40 } as never)).toBe('{"n":-40}');
  });

  it('refuses to serialize non-finite numbers instead of writing null', () => {
    // JSON.stringify silently turns NaN into null. Losing a value that way in a
    // committed model would be invisible until an analysis produced nonsense.
    expect(() => serialize({ n: Number.NaN } as never)).toThrow(/non-finite/);
    expect(() => serialize({ n: Number.POSITIVE_INFINITY } as never)).toThrow(/non-finite/);
  });

  it('omits undefined-valued keys', () => {
    expect(serialize({ a: 1, b: undefined } as never)).toBe('{"a":1}');
  });
});

describe('deserialize', () => {
  it('round-trips a model', () => {
    const { model } = validBaseline();
    const r = deserialize(serialize(model));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toEqual(model);
      expect(serialize(r.value)).toBe(serialize(model));
    }
  });

  it('produces a model that still validates', () => {
    const { model } = validBaseline();
    const r = deserialize(serialize(model));
    expect(r.ok).toBe(true);
    if (r.ok) expect(validateModel(r.value).ok).toBe(true);
  });

  it('fails closed on an unknown schema version', () => {
    const { model } = validBaseline();
    const bumped = serialize({ ...model, schemaVersion: 99 } as never);
    const r = deserialize(bumped);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toHaveLength(1);
      expect(r.error[0]?.code).toBe('parse.unsupportedVersion');
    }
  });

  it('reports invalid JSON clearly', () => {
    const r = deserialize('{ not json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error[0]?.code).toBe('parse.invalidJson');
  });

  it('rejects a non-object top level', () => {
    const r = deserialize('[]');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error[0]?.code).toBe('parse.notAnObject');
  });

  it('reports every missing top-level collection', () => {
    const r = deserialize(JSON.stringify({ schemaVersion: 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toHaveLength(5);
      expect(r.error.map((e) => e.path)).toEqual([
        'docs',
        'vars',
        'decisions',
        'rules',
        'precedence',
      ]);
    }
  });

  it('rejects a malformed expression rather than crashing later', () => {
    const { model } = validBaseline();
    const corrupted = JSON.parse(serialize(model)) as Record<string, unknown>;
    const rules = corrupted['rules'] as Record<string, unknown>[];
    const first = rules[0];
    if (first !== undefined) first['when'] = { node: 'nonsense' };

    const r = deserialize(JSON.stringify(corrupted));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error[0]?.code).toBe('parse.badExpr');
      expect(r.error[0]?.path).toBe('rules[0].when');
    }
  });

  it('locates a malformed nested expression by path', () => {
    const bad = {
      schemaVersion: 1,
      docs: [],
      vars: [],
      decisions: [],
      precedence: [],
      rules: [
        {
          id: 'r',
          then: {},
          source: {},
          when: { node: 'and', of: [{ node: 'atom', atom: { var: 'x', op: 'eq', value: 1 } }, 42] },
        },
      ],
    };
    const r = deserialize(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error[0]?.path).toBe('rules[0].when.of[1]');
  });

  it('reports a rule that is not an object', () => {
    const bad = {
      schemaVersion: 1,
      docs: [],
      vars: [],
      decisions: [],
      precedence: [],
      rules: ['nope'],
    };
    const r = deserialize(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error[0]?.code).toBe('parse.badRule');
  });
});
