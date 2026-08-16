import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evalExpr, mentionedVars } from '../src/core/ir/eval.js';
import { InvariantViolation } from '../src/core/ir/result.js';
import type { Assignment, Expr } from '../src/core/ir/types.js';

import type { CompareOp, Literal } from '../src/core/ir/types.js';

function atom(v: string, op: CompareOp, value: Literal | readonly Literal[]): Expr {
  return { node: 'atom', atom: { var: v, op, value } };
}

const A: Assignment = { damaged: true, method: 'storeCredit', day: 31 };

describe('evalExpr atoms', () => {
  it('eq and neq work across all literal types', () => {
    expect(evalExpr(atom('damaged', 'eq', true), A)).toBe(true);
    expect(evalExpr(atom('damaged', 'eq', false), A)).toBe(false);
    expect(evalExpr(atom('method', 'eq', 'storeCredit'), A)).toBe(true);
    expect(evalExpr(atom('method', 'neq', 'card'), A)).toBe(true);
    expect(evalExpr(atom('day', 'eq', 31), A)).toBe(true);
    expect(evalExpr(atom('day', 'neq', 31), A)).toBe(false);
  });

  it('handles ordering operators at their boundaries', () => {
    // day = 31, so the 30-day boundary is the interesting case
    expect(evalExpr(atom('day', 'gt', 30), A)).toBe(true);
    expect(evalExpr(atom('day', 'gt', 31), A)).toBe(false);
    expect(evalExpr(atom('day', 'gte', 31), A)).toBe(true);
    expect(evalExpr(atom('day', 'lt', 31), A)).toBe(false);
    expect(evalExpr(atom('day', 'lte', 31), A)).toBe(true);
    expect(evalExpr(atom('day', 'lt', 32), A)).toBe(true);
  });

  it('tests membership with in', () => {
    expect(evalExpr(atom('method', 'in', ['card', 'storeCredit']), A)).toBe(true);
    expect(evalExpr(atom('method', 'in', ['card', 'cash']), A)).toBe(false);
    expect(evalExpr(atom('method', 'in', []), A)).toBe(false);
  });

  it('throws rather than guessing when the assignment is missing a variable', () => {
    expect(() => evalExpr(atom('absent', 'eq', 1), A)).toThrow(InvariantViolation);
  });

  it('throws rather than coercing when ordering non-numbers', () => {
    expect(() => evalExpr(atom('method', 'lt', 5), A)).toThrow(InvariantViolation);
    expect(() => evalExpr(atom('day', 'lt', 'x' as never), A)).toThrow(InvariantViolation);
  });

  it('throws when in is given a scalar', () => {
    expect(() => evalExpr(atom('method', 'in', 'card'), A)).toThrow(InvariantViolation);
  });
});

describe('evalExpr connectives', () => {
  const T = atom('damaged', 'eq', true);
  const F = atom('damaged', 'eq', false);

  it('evaluates and/or/not', () => {
    expect(evalExpr({ node: 'and', of: [T, T] }, A)).toBe(true);
    expect(evalExpr({ node: 'and', of: [T, F] }, A)).toBe(false);
    expect(evalExpr({ node: 'or', of: [F, T] }, A)).toBe(true);
    expect(evalExpr({ node: 'or', of: [F, F] }, A)).toBe(false);
    expect(evalExpr({ node: 'not', of: F }, A)).toBe(true);
  });

  it('treats empty and as true and empty or as false', () => {
    expect(evalExpr({ node: 'and', of: [] }, A)).toBe(true);
    expect(evalExpr({ node: 'or', of: [] }, A)).toBe(false);
  });
});

// A generator over expressions restricted to the variables present in `A`, so
// that every generated expression is evaluable against it.
const exprArb: fc.Arbitrary<Expr> = fc.letrec<{ e: Expr }>((tie) => ({
  e: fc.oneof(
    { depthSize: 'small' },
    fc.oneof(
      fc.constant(atom('damaged', 'eq', true)),
      fc.constant(atom('damaged', 'eq', false)),
      fc.constant(atom('method', 'in', ['card', 'storeCredit'])),
      fc.integer({ min: 28, max: 34 }).map((n) => atom('day', 'gt', n)),
      fc.integer({ min: 28, max: 34 }).map((n) => atom('day', 'lte', n)),
    ),
    fc.array(tie('e'), { maxLength: 3 }).map((of): Expr => ({ node: 'and', of })),
    fc.array(tie('e'), { maxLength: 3 }).map((of): Expr => ({ node: 'or', of })),
    tie('e').map((of): Expr => ({ node: 'not', of })),
  ),
})).e;

describe('evalExpr properties', () => {
  it('always terminates and returns a boolean', () => {
    fc.assert(
      fc.property(exprArb, (e) => {
        expect(typeof evalExpr(e, A)).toBe('boolean');
      }),
    );
  });

  it('double negation is equivalent to the original', () => {
    fc.assert(
      fc.property(exprArb, (e) => {
        const dn: Expr = { node: 'not', of: { node: 'not', of: e } };
        expect(evalExpr(dn, A)).toBe(evalExpr(e, A));
      }),
    );
  });

  it('de Morgan holds for not(and) and or(not)', () => {
    fc.assert(
      fc.property(exprArb, exprArb, (x, y) => {
        const lhs: Expr = { node: 'not', of: { node: 'and', of: [x, y] } };
        const rhs: Expr = {
          node: 'or',
          of: [
            { node: 'not', of: x },
            { node: 'not', of: y },
          ],
        };
        expect(evalExpr(lhs, A)).toBe(evalExpr(rhs, A));
      }),
    );
  });
});

describe('mentionedVars', () => {
  it('collects variables through nested connectives, without duplicates', () => {
    const e: Expr = {
      node: 'and',
      of: [
        atom('damaged', 'eq', true),
        { node: 'not', of: { node: 'or', of: [atom('day', 'gt', 30), atom('damaged', 'eq', false)] } },
      ],
    };
    expect(mentionedVars(e)).toEqual(['damaged', 'day']);
  });

  it('returns nothing for an empty connective', () => {
    expect(mentionedVars({ node: 'and', of: [] })).toEqual([]);
  });
});
