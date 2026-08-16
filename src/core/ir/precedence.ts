/**
 * Precedence: explicit, source-backed overrides between rules.
 *
 * Real policies override themselves constantly ("notwithstanding Clause 4"), so
 * a tool that ignored precedence would report resolved collisions as
 * contradictions and drown the user in false positives. Precedence is therefore
 * consulted before any conflict is reported.
 *
 * The relation must be acyclic. A cyclic override is not something to resolve —
 * it is itself a defect in the policy, so the validator rejects it and names the
 * cycle rather than silently picking a winner.
 */

import type { Precedence } from './types.js';

export interface PrecedenceCycle {
  /** Rule ids forming the cycle, in traversal order, first id repeated at the end. */
  readonly cycle: readonly string[];
}

export interface PrecedenceClosure {
  /** True when `winner` beats `loser`, directly or transitively. */
  overrides(winner: string, loser: string): boolean;
  /** Rule ids appearing anywhere in the relation, in first-encounter order. */
  readonly nodes: readonly string[];
}

/**
 * Find cycles in the override relation, including self-loops.
 *
 * Standard three-colour depth-first search. Nodes are visited in the order edges
 * were declared, so the reported cycle is a function of the input alone — which
 * matters because the validator's output is compared in tests.
 */
export function findPrecedenceCycles(precedence: readonly Precedence[]): readonly PrecedenceCycle[] {
  const adjacency = buildAdjacency(precedence);
  const nodes = orderedNodes(precedence);

  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const colour = new Map<string, number>(nodes.map((n) => [n, WHITE]));

  const cycles: PrecedenceCycle[] = [];
  const seen = new Set<string>();
  const stack: string[] = [];

  const visit = (node: string): void => {
    colour.set(node, GREY);
    stack.push(node);

    for (const next of adjacency.get(node) ?? []) {
      const c = colour.get(next) ?? WHITE;
      if (c === GREY) {
        // Back edge: the cycle is the stack from `next` onward.
        const from = stack.indexOf(next);
        const cycle = [...stack.slice(from), next];
        const key = cycle.join('->');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push({ cycle });
        }
      } else if (c === WHITE) {
        visit(next);
      }
    }

    stack.pop();
    colour.set(node, BLACK);
  };

  for (const node of nodes) {
    if ((colour.get(node) ?? WHITE) === WHITE) visit(node);
  }

  return cycles;
}

/**
 * Transitive closure of the override relation, computed once at load.
 *
 * Assumes acyclicity, which the validator guarantees. Callers get O(1) lookups,
 * which is what lets contradiction search cheaply skip resolved rule pairs
 * before doing any searching at all.
 */
export function buildClosure(precedence: readonly Precedence[]): PrecedenceClosure {
  const adjacency = buildAdjacency(precedence);
  const nodes = orderedNodes(precedence);
  const reachable = new Map<string, Set<string>>();

  const resolve = (node: string): Set<string> => {
    const cached = reachable.get(node);
    if (cached !== undefined) return cached;

    // Seed before recursing so that an unexpected cycle degrades into a
    // truncated answer rather than unbounded recursion.
    const out = new Set<string>();
    reachable.set(node, out);

    for (const next of adjacency.get(node) ?? []) {
      out.add(next);
      for (const further of resolve(next)) out.add(further);
    }
    return out;
  };

  for (const node of nodes) resolve(node);

  return {
    overrides(winner: string, loser: string): boolean {
      return reachable.get(winner)?.has(loser) ?? false;
    },
    nodes,
  };
}

function buildAdjacency(precedence: readonly Precedence[]): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const p of precedence) {
    const existing = adjacency.get(p.winner);
    if (existing === undefined) adjacency.set(p.winner, [p.loser]);
    else if (!existing.includes(p.loser)) existing.push(p.loser);
  }
  return adjacency;
}

function orderedNodes(precedence: readonly Precedence[]): readonly string[] {
  const nodes = new Set<string>();
  for (const p of precedence) {
    nodes.add(p.winner);
    nodes.add(p.loser);
  }
  return [...nodes];
}
