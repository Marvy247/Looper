import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { analyze, analyzeVerified } from '../src/core/analyzer/index.js';
import { conflictFields } from '../src/core/analyzer/search.js';
import { minimizeScenario, matchesScenario } from '../src/core/analyzer/minimize.js';
import { verifyFinding } from '../src/core/analyzer/verify.js';
import { evalExpr } from '../src/core/ir/eval.js';
import { validateModel, type ValidatedModel } from '../src/core/ir/validate.js';
import type { Assignment, PolicyModel } from '../src/core/ir/types.js';
import { atom, makeDoc, model, rule, v, validBaseline } from './helpers/model.js';

const { doc, ref } = makeDoc('terms', {
  '4': 'Goods may be returned within 30 days of delivery for a full refund.',
  '9': 'Items purchased with store credit are not eligible for a refund.',
  '12': 'Damaged goods are always eligible for a refund.',
});

function validated(m: PolicyModel): ValidatedModel {
  const r = validateModel(m);
  if (!r.ok) throw new Error(`fixture is invalid: ${r.error.map((e) => e.code).join(', ')}`);
  return r.value;
}

describe('conflictFields', () => {
  const mk = (then: Record<string, string>) => rule('r', atom('day', 'lte', 30), then, ref('4'));

  it('finds nothing when outcomes agree', () => {
    expect(conflictFields(mk({ refund: 'grant' }), mk({ refund: 'grant' }))).toEqual([]);
  });

  it('finds nothing when the rules touch different fields', () => {
    expect(conflictFields(mk({ refund: 'grant' }), mk({ shipping: 'payer' }))).toEqual([]);
  });

  it('finds a shared field with differing outcomes', () => {
    expect(conflictFields(mk({ refund: 'grant' }), mk({ refund: 'deny' }))).toEqual(['refund']);
  });

  it('finds every differing shared field, sorted', () => {
    const a = mk({ refund: 'grant', shipping: 'trader' });
    const b = mk({ refund: 'deny', shipping: 'consumer' });
    expect(conflictFields(a, b)).toEqual(['refund', 'shipping']);
  });
});

describe('contradiction search', () => {
  it('reports one contradiction for a genuinely conflicting pair', () => {
    const report = analyze(validated(validBaseline().model));
    const contradictions = report.findings.filter((f) => f.kind === 'contradiction');
    expect(contradictions).toHaveLength(1);

    const finding = contradictions[0];
    expect(finding?.ruleIds).toEqual(['r4', 'r9']);
    expect(finding?.decisionField).toBe('refund');
    // 30 qualifying days x storeCredit x 2 values of the irrelevant `damaged`.
    expect(finding?.witnessCount).toBe(60);
  });

  it('drops variables that are irrelevant and keeps ones that are not', () => {
    const finding = analyze(validated(validBaseline().model)).findings[0];
    const vars = finding?.scenario.map((c) => c.var) ?? [];
    expect(vars).toContain('method'); // relevant: only storeCredit conflicts
    expect(vars).not.toContain('damaged'); // never mentioned by either rule
  });

  it('reclassifies as a resolved overlap when precedence orders the pair', () => {
    const { model: base } = validBaseline();
    const withPrecedence: PolicyModel = {
      ...base,
      precedence: [{ winner: 'r9', loser: 'r4', source: ref('9') }],
    };
    const report = analyze(validated(withPrecedence));
    expect(report.findings.filter((f) => f.kind === 'contradiction')).toHaveLength(0);
    expect(report.findings.filter((f) => f.kind === 'resolvedOverlap')).toHaveLength(1);
    expect(report.stats.rulePairsResolvedByPrecedence).toBe(1);
  });

  it('reports nothing when rules cannot both fire', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('a', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('4')),
        rule('b', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
    });
    expect(analyze(validated(m)).findings.filter((f) => f.kind === 'contradiction')).toEqual([]);
    expect(analyze(validated(m)).stats.rulePairsSearched).toBe(1);
  });

  it('skips pairs that cannot disagree, without searching them', () => {
    const m = model({
      docs: [doc],
      vars: [v.day('day', 1, 40)],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('a', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('b', atom('day', 'lte', 20), { refund: 'grant' }, ref('9')),
      ],
    });
    const stats = analyze(validated(m)).stats;
    expect(stats.rulePairsWithoutConflictFields).toBe(1);
    expect(stats.rulePairsSearched).toBe(0);
  });

  it('emits one finding per conflicting decision field', () => {
    const m = model({
      docs: [doc],
      vars: [v.day('day', 1, 40)],
      decisions: [v.enum('refund', ['grant', 'deny']), v.enum('shipping', ['trader', 'consumer'])],
      rules: [
        rule('a', atom('day', 'lte', 30), { refund: 'grant', shipping: 'trader' }, ref('4')),
        rule('b', atom('day', 'gte', 10), { refund: 'deny', shipping: 'consumer' }, ref('9')),
      ],
    });
    const fields = analyze(validated(m))
      .findings.filter((f) => f.kind === 'contradiction')
      .map((f) => f.decisionField);
    expect(fields).toEqual(['refund', 'shipping']);
  });

  it('reports contradiction search as complete', () => {
    expect(analyze(validated(validBaseline().model)).stats.contradictionSearchComplete).toBe(true);
  });
});

describe('gap search', () => {
  it('finds no gaps in a total policy', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('a', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('4')),
        rule('b', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
    });
    expect(analyze(validated(m)).findings.filter((f) => f.kind === 'gap')).toEqual([]);
  });

  it('names the uncovered branch as a single region', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit']), v.bool('damaged')],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [rule('a', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('4'))],
    });
    const gaps = analyze(validated(m)).findings.filter((f) => f.kind === 'gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.decisionField).toBe('refund');
    expect(gaps[0]?.scenario).toEqual([{ var: 'method', kind: 'eq', value: 'storeCredit' }]);
    // Both values of the irrelevant `damaged` are folded into the region.
    expect(gaps[0]?.witnessCount).toBe(2);
  });

  it('finds a field left unanswered even while another rule fires', () => {
    // The defect the reg. 34 exercise exposed. Under the original definition — "no rule fires at
    // all" — the unconditional `feeOnRefund` rule masked the unanswered `refund` field entirely.
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny']), v.enum('feeOnRefund', ['prohibited'])],
      rules: [
        rule('a', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('4')),
        // Unconditional: some rule now fires on every scenario.
        rule('b', { node: 'and', of: [] }, { feeOnRefund: 'prohibited' }, ref('9')),
      ],
    });

    const gaps = analyze(validated(m)).findings.filter((f) => f.kind === 'gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.decisionField).toBe('refund');
    expect(gaps[0]?.scenario).toEqual([{ var: 'method', kind: 'eq', value: 'storeCredit' }]);
  });

  it('reports a decision field no rule assigns at all, without enumerating', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny']), v.enum('shipping', ['trader', 'consumer'])],
      rules: [rule('a', { node: 'and', of: [] }, { refund: 'grant' }, ref('4'))],
    });

    const gaps = analyze(validated(m)).findings.filter((f) => f.kind === 'gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.decisionField).toBe('shipping');
    // Unconditional omission: no scenario conditions, because none narrow it.
    expect(gaps[0]?.scenario).toEqual([]);
    expect(gaps[0]?.witnessCount).toBe(2);
  });

  it('reports one gap per unanswered field, not one merged finding', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit'])],
      decisions: [v.enum('refund', ['grant', 'deny']), v.enum('shipping', ['trader', 'consumer'])],
      rules: [
        rule('a', atom('method', 'eq', 'card'), { refund: 'grant' }, ref('4')),
        rule('b', atom('method', 'eq', 'card'), { shipping: 'trader' }, ref('9')),
      ],
    });

    const gaps = analyze(validated(m)).findings.filter((f) => f.kind === 'gap');
    expect(gaps.map((g) => g.decisionField).sort()).toEqual(['refund', 'shipping']);
  });

  it('merges a contiguous uncovered range into one finding, not one per value', () => {
    // Regression: with equality-only scenarios this produced ten findings for
    // days 31-40. One defect must read as one finding.
    const gaps = analyze(validated(validBaseline().model)).findings.filter((f) => f.kind === 'gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.scenario).toEqual([
      { var: 'day', kind: 'range', min: 31, max: 40 },
      { var: 'method', kind: 'eq', value: 'card' },
    ]);
    // 10 days x 1 payment method x 2 values of the irrelevant `damaged`.
    expect(gaps[0]?.witnessCount).toBe(20);
  });

  it('reports the explored fraction and marks a truncated gap search incomplete', () => {
    const m = model({
      docs: [doc],
      vars: [v.day('day', 1, 1000), v.int('price', 0, 1000)],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [rule('a', atom('day', 'lte', 5), { refund: 'grant' }, ref('4'))],
    });
    const stats = analyze(validated(m), { gapBudget: 500 }).stats;
    expect(stats.gapSearchComplete).toBe(false);
    expect(stats.gapFractionExplored).toBeLessThan(1);
    expect(stats.gapFractionExplored).toBeGreaterThan(0);
    // Contradiction completeness is independent of the gap budget.
    expect(stats.contradictionSearchComplete).toBe(true);
  });
});

describe('minimizer', () => {
  it('is deterministic across repeated runs', () => {
    const first = JSON.stringify(analyze(validated(validBaseline().model)).findings);
    expect(JSON.stringify(analyze(validated(validBaseline().model)).findings)).toBe(first);
  });

  it('leaves a variable fixed rather than making an unverified claim past the cap', () => {
    const m = model({
      docs: [doc],
      vars: [v.int('a', 0, 200), v.int('b', 0, 200)],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('x', atom('a', 'gte', 0), { refund: 'grant' }, ref('4')),
        rule('y', atom('b', 'gte', 0), { refund: 'deny' }, ref('9')),
      ],
    });
    // Both conditions are tautologies, so with a generous cap everything is
    // released; with a tiny cap the variables must stay fixed instead.
    const generous = analyze(validated(m), { wideningCap: 1_000_000 }).findings[0];
    const tiny = analyze(validated(m), { wideningCap: 2 }).findings[0];
    expect(generous?.scenario).toEqual([]);
    expect(tiny?.scenario.length).toBeGreaterThan(0);
  });

  it('proves omitted variables do not matter, for every value they can take', () => {
    // The core soundness property of minimization (requirement R4.2).
    const condition = (a: Assignment): boolean => a['x'] === true;
    const vars = [v.bool('x'), v.bool('y'), v.bool('z')];
    const witness: Assignment = { x: true, y: false, z: true };
    const { scenario } = minimizeScenario(condition, witness, vars);

    expect(scenario).toEqual([{ var: 'x', kind: 'eq', value: true }]);
    for (const y of [false, true]) {
      for (const z of [false, true]) {
        expect(condition({ x: true, y, z })).toBe(true);
      }
    }
  });
});

describe('grouping, confidence and ordering', () => {
  it('marks findings that depend on an unconfident rule, without suppressing them', () => {
    const { model: base } = validBaseline();
    const flagged: PolicyModel = {
      ...base,
      rules: base.rules.map((r) =>
        r.id === 'r9' ? { ...r, needsReview: true, confidence: 0.4 } : r,
      ),
    };
    const finding = analyze(validated(flagged)).findings[0];
    expect(finding?.needsReview).toBe(true);
    expect(finding?.unconfidentRules).toEqual([{ id: 'r9', confidence: 0.4 }]);
  });

  it('produces identical output when the input rule order is shuffled', () => {
    const { model: base } = validBaseline();
    const shuffled: PolicyModel = { ...base, rules: [...base.rules].reverse() };
    expect(JSON.stringify(analyze(validated(shuffled)).findings)).toBe(
      JSON.stringify(analyze(validated(base)).findings),
    );
  });

  it('orders contradictions before gaps', () => {
    const m = model({
      docs: [doc],
      vars: [v.enum('method', ['card', 'storeCredit', 'cash']), v.day('day', 1, 40)],
      decisions: [v.enum('refund', ['grant', 'deny'])],
      rules: [
        rule('a', atom('day', 'lte', 30), { refund: 'grant' }, ref('4')),
        rule('b', atom('method', 'eq', 'storeCredit'), { refund: 'deny' }, ref('9')),
      ],
    });
    const kinds = analyze(validated(m)).findings.map((f) => f.kind);
    expect(kinds.indexOf('contradiction')).toBeLessThan(kinds.indexOf('gap'));
  });
});

describe('independent verification', () => {
  it('verifies every finding produced for the baseline', () => {
    const { report, failures } = analyzeVerified(validated(validBaseline().model));
    expect(report.findings.length).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  it('rejects a finding whose scenario does not actually trigger the rules', () => {
    const { model: m } = validBaseline();
    const finding = analyze(validated(m)).findings[0];
    if (finding === undefined) throw new Error('expected a finding');

    const tampered = {
      ...finding,
      scenario: [{ var: 'method', kind: 'eq' as const, value: 'card' as const }],
    };
    const failure = verifyFinding(m, tampered);
    expect(failure).not.toBeNull();
    expect(failure?.reason).toMatch(/does not fire/);
  });

  it('rejects a gap finding that names rules', () => {
    const { model: m } = validBaseline();
    const failure = verifyFinding(m, {
      kind: 'gap',
      ruleIds: ['r4'],
      decisionField: null,
      scenario: [],
      witnessCount: 1,
      needsReview: false,
      unconfidentRules: [],
      quotes: [],
    });
    expect(failure?.reason).toMatch(/must not name any rules/);
  });

  it('rejects a finding that omits an involved rule’s source reference', () => {
    const { model: m } = validBaseline();
    const finding = analyze(validated(m)).findings[0];
    if (finding === undefined) throw new Error('expected a finding');
    const failure = verifyFinding(m, { ...finding, quotes: [] });
    expect(failure?.reason).toMatch(/omits the source reference/);
  });

  it('rejects a scenario referencing an undeclared variable', () => {
    const { model: m } = validBaseline();
    const finding = analyze(validated(m)).findings[0];
    if (finding === undefined) throw new Error('expected a finding');
    const failure = verifyFinding(m, {
      ...finding,
      scenario: [{ var: 'ghost', kind: 'eq', value: 1 }],
    });
    expect(failure?.reason).toMatch(/undeclared variable/);
  });
});

describe('soundness properties', () => {
  // Requirement R1.1 and R1.2, stated as a universally quantified property over
  // randomly generated policies rather than hand-picked examples.
  it('every reported contradiction has a real witness and is unordered by precedence', () => {
    const thresholds = fc.integer({ min: 1, max: 40 });
    const outcomes = fc.constantFrom('grant', 'deny');

    fc.assert(
      fc.property(
        fc.array(fc.tuple(thresholds, outcomes, fc.boolean()), { minLength: 2, maxLength: 5 }),
        (specs) => {
          const m = model({
            docs: [doc],
            vars: [v.day('day', 1, 40), v.enum('method', ['card', 'storeCredit'])],
            decisions: [v.enum('refund', ['grant', 'deny'])],
            rules: specs.map(([threshold, outcome, useLte], i) =>
              rule(
                `r${i}`,
                atom('day', useLte ? 'lte' : 'gte', threshold),
                { refund: outcome },
                ref('4'),
              ),
            ),
          });

          const val = validateModel(m);
          if (!val.ok) return; // duplicate ids are impossible here, but stay safe
          const report = analyze(val.value);

          for (const finding of report.findings) {
            if (finding.kind !== 'contradiction') continue;

            // A witness must exist that fires both rules with differing outcomes.
            const [idA, idB] = finding.ruleIds;
            const a = m.rules.find((r) => r.id === idA);
            const b = m.rules.find((r) => r.id === idB);
            expect(a).toBeDefined();
            expect(b).toBeDefined();
            if (a === undefined || b === undefined) return;

            expect(val.value.closure.overrides(a.id, b.id)).toBe(false);
            expect(val.value.closure.overrides(b.id, a.id)).toBe(false);

            let witnessed = false;
            for (let day = 1; day <= 40 && !witnessed; day += 1) {
              for (const method of ['card', 'storeCredit']) {
                const assignment: Assignment = { day, method };
                if (
                  evalExpr(a.when, assignment) &&
                  evalExpr(b.when, assignment) &&
                  matchesScenario(finding.scenario, assignment)
                ) {
                  witnessed = true;
                  break;
                }
              }
            }
            expect(witnessed).toBe(true);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it('never emits a finding that fails independent verification', () => {
    const thresholds = fc.integer({ min: 1, max: 40 });
    fc.assert(
      fc.property(
        fc.array(fc.tuple(thresholds, fc.constantFrom('grant', 'deny')), {
          minLength: 1,
          maxLength: 4,
        }),
        (specs) => {
          const m = model({
            docs: [doc],
            vars: [v.day('day', 1, 40), v.bool('damaged')],
            decisions: [v.enum('refund', ['grant', 'deny'])],
            rules: specs.map(([threshold, outcome], i) =>
              rule(`r${i}`, atom('day', 'lte', threshold), { refund: outcome }, ref('4')),
            ),
          });
          const val = validateModel(m);
          if (!val.ok) return;
          expect(analyzeVerified(val.value).failures).toEqual([]);
        },
      ),
      { numRuns: 60 },
    );
  });
});
