import { describe, expect, it } from 'vitest';
import { buildClosure, findPrecedenceCycles } from '../src/core/ir/precedence.js';
import type { Precedence, SourceRef } from '../src/core/ir/types.js';

const src: SourceRef = {
  docId: 'terms',
  clause: 'x',
  quote: 'q',
  span: { start: 0, end: 1 },
};

const edge = (winner: string, loser: string): Precedence => ({ winner, loser, source: src });

describe('buildClosure', () => {
  it('reports direct overrides', () => {
    const c = buildClosure([edge('a', 'b')]);
    expect(c.overrides('a', 'b')).toBe(true);
    expect(c.overrides('b', 'a')).toBe(false);
  });

  it('reports transitive overrides', () => {
    const c = buildClosure([edge('a', 'b'), edge('b', 'c'), edge('c', 'd')]);
    expect(c.overrides('a', 'd')).toBe(true);
    expect(c.overrides('b', 'd')).toBe(true);
    expect(c.overrides('d', 'a')).toBe(false);
  });

  it('does not relate unconnected rules', () => {
    const c = buildClosure([edge('a', 'b'), edge('c', 'd')]);
    expect(c.overrides('a', 'd')).toBe(false);
    expect(c.overrides('a', 'c')).toBe(false);
  });

  it('treats rules absent from the relation as unordered', () => {
    const c = buildClosure([edge('a', 'b')]);
    expect(c.overrides('z', 'a')).toBe(false);
    expect(c.overrides('a', 'z')).toBe(false);
  });

  it('handles a diamond without double-counting', () => {
    const c = buildClosure([edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')]);
    expect(c.overrides('a', 'd')).toBe(true);
    expect(c.nodes).toEqual(['a', 'b', 'c', 'd']);
  });

  it('is empty for an empty relation', () => {
    const c = buildClosure([]);
    expect(c.nodes).toEqual([]);
    expect(c.overrides('a', 'b')).toBe(false);
  });
});

describe('findPrecedenceCycles', () => {
  it('finds nothing in a DAG', () => {
    expect(findPrecedenceCycles([edge('a', 'b'), edge('b', 'c'), edge('a', 'c')])).toEqual([]);
  });

  it('detects a two-node cycle and names its members', () => {
    const cycles = findPrecedenceCycles([edge('a', 'b'), edge('b', 'a')]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.cycle).toEqual(['a', 'b', 'a']);
  });

  it('detects a longer cycle', () => {
    const cycles = findPrecedenceCycles([edge('a', 'b'), edge('b', 'c'), edge('c', 'a')]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.cycle).toEqual(['a', 'b', 'c', 'a']);
  });

  it('detects a self-loop', () => {
    const cycles = findPrecedenceCycles([edge('a', 'a')]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.cycle).toEqual(['a', 'a']);
  });

  it('finds a cycle that is only reachable through acyclic edges', () => {
    const cycles = findPrecedenceCycles([edge('a', 'b'), edge('b', 'c'), edge('c', 'b')]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.cycle).toEqual(['b', 'c', 'b']);
  });

  it('is deterministic across repeated runs', () => {
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('d', 'e'), edge('e', 'd')];
    const once = JSON.stringify(findPrecedenceCycles(edges));
    expect(JSON.stringify(findPrecedenceCycles(edges))).toBe(once);
    expect(findPrecedenceCycles(edges)).toHaveLength(2);
  });

  it('ignores duplicate edges rather than reporting a false cycle', () => {
    expect(findPrecedenceCycles([edge('a', 'b'), edge('a', 'b')])).toEqual([]);
  });
});
