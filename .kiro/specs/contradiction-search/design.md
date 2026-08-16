# Design — Contradiction Search

## Overview

The naive approach — enumerate the whole scenario space, and at each assignment
check every rule — is both too slow and produces the wrong output shape: millions
of witnesses instead of a handful of defects.

This design rests on two ideas.

**Projection.** A conflict between two rules depends only on the variables those
two rules actually mention. Variables neither rule mentions cannot affect whether
either fires, so they can be ignored entirely while searching for that pair's
conflict. Contradiction search therefore iterates over rule *pairs* and searches
each pair's small projected subspace, rather than iterating over the global space.
For a policy with 30 rules over 12 variables this is the difference between
millions of evaluations and thousands.

**Prime implicants.** A minimal counterexample is exactly a prime implicant of the
conflict condition — the smallest set of fixed conditions that still guarantees
the conflict. That reframing gives minimization a precise definition and a clean
termination argument, instead of an ad-hoc "try removing things" loop.

## Pipeline

```
validated IR
  → precedence closure (cached)
  → contradiction search   [per rule pair, projected subspace]
  → gap search             [global space, budgeted]
  → minimization           [prime implicant per finding]
  → grouping + total ordering
  → Finding[]
```

Pure and synchronous throughout. No clock, no randomness, no I/O — R5.3.

## Contradiction search

For each unordered pair `(r1, r2)`:

1. If `overrides(r1, r2)` or `overrides(r2, r1)` in the precedence closure, the
   policy resolves this pair. Record a resolved overlap and skip. This check comes
   first because it is O(1) against the cached closure and prunes the most common
   case in real policies.
2. Compute `conflictFields` — decision fields both rules assign, with differing
   literals. If empty, the rules cannot conflict; skip without searching.
3. Compute `mentioned(r1) ∪ mentioned(r2)`, the variables appearing in either
   `when`. Enumerate only that projected subspace.
4. For each projected assignment where both `when` expressions evaluate true, we
   have a witness. Record the first witness in odometer order and count the rest.

Step 2 is what makes this fast in practice: most rule pairs are eliminated without
any search at all, because they touch different decisions.

**Soundness argument for projection.** `eval(when, A)` depends only on variables
appearing in `when`. Two assignments agreeing on `mentioned(r1) ∪ mentioned(r2)`
therefore agree on whether each rule fires. So a witness in the projected subspace
extends to a full witness by assigning unmentioned variables arbitrarily, and
conversely any full witness projects into the subspace. Search over the projection
is exactly as complete as search over the full space — R2.1, R1.1.

## Gap search

Gaps are inherently global: "no rule fires" quantifies over all rules, so
projection does not apply. This is the one place the budget genuinely bites.

Enumerate the global space in odometer order. At each assignment, evaluate rules
in declaration order and short-circuit on the first that fires. Assignments where
none fires are uncovered.

If `spaceSize > budget`, walk a deterministic stride through the space — every
k-th assignment, with `k = ceil(spaceSize / budget)` — so coverage is spread
evenly and reproducible. The report states the exact fraction explored and marks
gap results incomplete. Contradiction results are unaffected and remain complete,
and the report must distinguish the two rather than labelling the whole run
partial — R2.4, R2.5.

Uncovered assignments are merged into regions by the same minimization machinery
used for contradictions, applied to the negation of the disjunction of all rule
conditions — R3.4.

## Minimization

Given a witness `A` and a conflict condition `C = when(r1) ∧ when(r2)`, produce a
minimal partial assignment still implying `C`.

**Stage one — syntactic relevance.** Any variable not mentioned in `C` is
immediately a don't-care. Sound by construction and free. In practice this removes
most variables.

**Stage two — greedy widening.** For each remaining variable `v` in declaration
order: tentatively mark `v` don't-care, then verify `C` holds for every completion
over the currently don't-care mentioned variables. If it holds, keep `v` as
don't-care; otherwise restore its fixed value.

The verification in stage two is exhaustive, not sampled, so R4.2 is a proven
property of every emitted scenario. It stays tractable because it only ranges over
the cross product of *mentioned* don't-care variables, and a rule pair in a real
policy mentions perhaps three to six variables. Where that product would still
exceed a small cap, the variable is left fixed — which yields a scenario that is
less minimal but never unsound. Degrading toward verbosity rather than toward
false claims is the right direction for this product.

Greedy traversal in declaration order yields *a* prime implicant, not necessarily
the globally smallest one. That is a deliberate trade: computing a minimum-size
implicant is expensive, and R4.3 is therefore scoped to minimality under the
traversal order. The README should state this precisely rather than implying
global optimality.

## Findings

```ts
type FindingKind = 'contradiction' | 'gap' | 'resolvedOverlap';

interface Finding {
  readonly kind: FindingKind;
  readonly ruleIds: readonly string[];      // sorted; empty for gaps
  readonly decisionField: string | null;    // null for gaps
  readonly scenario: readonly {
    readonly var: string;
    readonly value: Literal;
  }[];                                      // minimized, declaration order
  readonly witnessCount: number;            // within the searched space
  readonly needsReview: boolean;
  readonly unconfidentRules: readonly { id: string; confidence: number }[];
  readonly quotes: readonly SourceRef[];    // verbatim, one per involved rule
}
```

Grouping key is `(kind, sorted ruleIds, decisionField)` — one finding per real
defect regardless of how many assignments witness it, with the count retained so
severity is visible — R3.1, R3.2, R3.3.

Total order for output: `kind` (contradictions, then gaps, then resolved
overlaps), then descending `witnessCount`, then ascending sorted `ruleIds`, then
`decisionField`, then the canonical rendering of `scenario`. Every component is
derived from finding content, so ordering never depends on map iteration — R5.2.

## Independent re-verification

A separate `verifyFinding` function, written without reference to the search
implementation, takes a finding and the model and confirms from scratch that the
scenario witnesses the claimed conflict or gap. The CLI runs it over every finding
before printing.

This is not redundant. It is the mechanism that makes R1.5 real, it converts a
whole class of search bugs from silent wrong answers into loud failures, and it is
a credibility argument we can state plainly in the README: every finding Loophole
prints has been independently re-checked against the source model.

## Rejected alternatives

**Global enumeration with per-assignment rule checking.** Simpler, but quadratically
slower and it produces witnesses rather than defects, which is the wrong output.

**Sampling or randomized search.** Faster on large spaces, but findings stop being
proofs and the tool's central claim collapses. If we cannot search exhaustively we
say so instead.

**SAT/SMT solver for conflict satisfiability.** The correct industrial choice at
scale, and worth naming as future work. Rejected here because a native dependency
adds install friction for judges, and because the finite projected subspaces are
small enough that plain enumeration wins on both simplicity and auditability.

**Minimizing by delta-debugging over the assignment.** Equivalent results for this
problem but a less precise specification. Prime implicants give a definition of
"minimal" we can state, test, and defend.
