import { describe, expect, it } from 'vitest';
import { domainOf, domainSize, iterateAssignments, spaceSize } from '../src/core/ir/domain.js';
import type { VarDecl, VarType } from '../src/core/ir/types.js';

const decl = (name: string, type: VarType): VarDecl => ({ name, type, description: name });

describe('domainOf', () => {
  it('orders booleans false then true', () => {
    expect(domainOf({ kind: 'bool' })).toEqual([false, true]);
  });

  it('preserves enum declaration order', () => {
    expect(domainOf({ kind: 'enum', values: ['card', 'storeCredit', 'cash'] })).toEqual([
      'card',
      'storeCredit',
      'cash',
    ]);
  });

  it('walks int ranges by step, inclusive of min and stopping at max', () => {
    expect(domainOf({ kind: 'int', min: 0, max: 10, step: 5 })).toEqual([0, 5, 10]);
    // max is not on a step boundary, so it is not reached
    expect(domainOf({ kind: 'int', min: 0, max: 9, step: 5 })).toEqual([0, 5]);
  });

  it('walks dayOffset ranges one day at a time', () => {
    expect(domainOf({ kind: 'dayOffset', min: 29, max: 32 })).toEqual([29, 30, 31, 32]);
  });
});

describe('domainSize', () => {
  it('agrees with the materialized domain length for every type', () => {
    const types: VarType[] = [
      { kind: 'bool' },
      { kind: 'enum', values: ['a', 'b', 'c'] },
      { kind: 'int', min: 0, max: 10, step: 5 },
      { kind: 'int', min: 0, max: 9, step: 5 },
      { kind: 'int', min: -4, max: 4, step: 2 },
      { kind: 'dayOffset', min: 1, max: 30 },
    ];
    for (const t of types) {
      expect(domainSize(t)).toBe(domainOf(t).length);
    }
  });

  it('reports zero for an inverted range', () => {
    expect(domainSize({ kind: 'int', min: 5, max: 1, step: 1 })).toBe(0);
    expect(domainSize({ kind: 'dayOffset', min: 5, max: 1 })).toBe(0);
  });
});

describe('spaceSize', () => {
  it('multiplies domain sizes', () => {
    const vars = [
      decl('damaged', { kind: 'bool' }),
      decl('method', { kind: 'enum', values: ['card', 'storeCredit'] }),
      decl('day', { kind: 'dayOffset', min: 1, max: 31 }),
    ];
    const r = spaceSize(vars);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(2 * 2 * 31);
  });

  it('is one for an empty variable set', () => {
    const r = spaceSize([]);
    expect(r.ok && r.value).toBe(1);
  });

  it('collapses to zero when any domain is empty', () => {
    const r = spaceSize([decl('bad', { kind: 'int', min: 5, max: 1, step: 1 })]);
    expect(r.ok && r.value).toBe(0);
  });

  it('fails rather than losing precision past MAX_SAFE_INTEGER', () => {
    const big = Array.from({ length: 60 }, (_, i) => decl(`v${i}`, { kind: 'bool' }));
    const r = spaceSize(big);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('spaceOverflow');
  });
});

describe('iterateAssignments', () => {
  const vars = [
    decl('damaged', { kind: 'bool' }),
    decl('method', { kind: 'enum', values: ['card', 'storeCredit'] }),
    decl('day', { kind: 'dayOffset', min: 1, max: 3 }),
  ];

  it('visits every assignment exactly once', () => {
    const seen = new Set<string>();
    let count = 0;
    for (const a of iterateAssignments(vars, { copy: true })) {
      seen.add(JSON.stringify(a));
      count += 1;
    }
    expect(count).toBe(2 * 2 * 3);
    expect(seen.size).toBe(count);
  });

  it('varies the last variable fastest', () => {
    const first4 = [...take(iterateAssignments(vars, { copy: true }), 4)];
    expect(first4.map((a) => a['day'])).toEqual([1, 2, 3, 1]);
    expect(first4.map((a) => a['method'])).toEqual(['card', 'card', 'card', 'storeCredit']);
    expect(first4.every((a) => a['damaged'] === false)).toBe(true);
  });

  it('produces a stable order across runs', () => {
    const run = () => [...iterateAssignments(vars, { copy: true })].map((a) => JSON.stringify(a));
    expect(run()).toEqual(run());
  });

  it('yields exactly one empty assignment when there are no variables', () => {
    const all = [...iterateAssignments([], { copy: true })];
    expect(all).toEqual([{}]);
  });

  it('yields nothing when a domain is empty', () => {
    const all = [...iterateAssignments([decl('bad', { kind: 'enum', values: [] })], { copy: true })];
    expect(all).toEqual([]);
  });

  it('reuses one object unless copy is requested', () => {
    const it = iterateAssignments(vars);
    const a = it.next().value;
    const b = it.next().value;
    expect(a).toBe(b); // documented aliasing: callers must clone to retain
  });
});

function* take<T>(gen: Generator<T>, n: number): Generator<T> {
  let i = 0;
  for (const v of gen) {
    if (i >= n) return;
    yield v;
    i += 1;
  }
}
