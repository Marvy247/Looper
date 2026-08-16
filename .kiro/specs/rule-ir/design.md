# Design — Rule IR

## Overview

The IR is a finite-domain decision model. Its shape is driven by one goal: make
exhaustive search over every possible scenario tractable, so that a reported
contradiction is a proof rather than a heuristic.

Two decisions carry the design. First, **every variable domain is finite and
explicit**, which turns "does a contradiction exist?" from undecidable into a
finite enumeration. Second, **precedence is a first-class, source-backed
relation**, because real policies override themselves constantly and a tool that
ignores that would drown the user in false positives — the single fastest way to
destroy credibility.

## Type system

```ts
type SchemaVersion = 1;

type VarType =
  | { kind: 'bool' }
  | { kind: 'enum'; values: readonly string[] }        // non-empty, unique
  | { kind: 'int'; min: number; max: number; step: number }  // min <= max, step > 0
  | { kind: 'dayOffset'; min: number; max: number };   // days relative to an anchor

interface VarDecl {
  readonly name: string;          // unique, /^[a-z][A-Za-z0-9_]*$/
  readonly type: VarType;
  readonly description: string;   // human-facing, used in scenario rendering
}
```

`dayOffset` is deliberately separate from `int` despite an identical domain
shape. It renders differently in reports ("day 31 of the return window" rather
than "returnDay = 31"), and the distinction is what makes counterexamples read
like real customer situations. Report legibility is a product requirement, so it
belongs in the type system.

Domain size is `∏ |domain(v)|`. For the bundled refund vertical this lands in the
low millions, which enumerates in well under a second in plain TypeScript — no
SMT backend, no external solver, no dependency risk.

## Expressions

```ts
type Literal = boolean | string | number;

type Atom = {
  readonly var: string;
  readonly op: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'in';
  readonly value: Literal | readonly Literal[];   // array only for 'in'
};

type Expr =
  | { readonly node: 'atom'; readonly atom: Atom }
  | { readonly node: 'and'; readonly of: readonly Expr[] }
  | { readonly node: 'or';  readonly of: readonly Expr[] }
  | { readonly node: 'not'; readonly of: Expr };
```

No arithmetic on variables, no quantifiers, no rule-to-rule references. Each
omission is what keeps evaluation a constant-time walk over a single assignment,
and keeps the language small enough that the LLM extractor hits it reliably.

## Rules, outcomes, precedence

```ts
interface SourceRef {
  readonly docId: string;
  readonly clause: string;     // e.g. "4.2"
  readonly quote: string;      // verbatim, used directly in reports
  readonly span: { readonly start: number; readonly end: number };
}

interface Rule {
  readonly id: string;                    // unique, stable
  readonly when: Expr;
  readonly then: Readonly<Record<string, Literal>>;  // decision field -> literal
  readonly source: SourceRef;
  readonly needsReview: boolean;
  readonly confidence: number;            // 0..1, from the extractor
}

interface Precedence {
  readonly winner: string;     // rule id
  readonly loser: string;      // rule id
  readonly source: SourceRef;  // the overriding language itself
}

interface PolicyModel {
  readonly schemaVersion: SchemaVersion;
  readonly docs: readonly { id: string; title: string; text: string }[];
  readonly vars: readonly VarDecl[];
  readonly decisions: readonly VarDecl[];   // outcome fields, same type system
  readonly rules: readonly Rule[];
  readonly precedence: readonly Precedence[];
}
```

Decision fields reuse `VarType` rather than introducing a parallel outcome type.
That reuse is what later lets the stretch goal treat code-extracted logic and
policy-extracted logic as the same kind of object and diff them directly.

## Semantics

For an assignment `A` mapping every declared variable to a value in its domain:

- A rule **fires** on `A` when `eval(rule.when, A)` is true.
- Two firing rules **conflict** when they assign different literals to the same
  decision field.
- A conflict is **resolved** when the precedence relation orders the two rules;
  otherwise it is a **contradiction**.
- `A` is a **gap** when no rule fires and at least one decision field is
  therefore unassigned.

Precedence is checked as a transitive reachability query over the relation.
Because validation rejects cycles, the relation is a DAG and reachability is
well-defined. Transitive closure is computed once at load and cached.

## Validation

A single pass collects **all** violations before failing, because a user fixing
an extracted model wants the whole list, not a one-at-a-time drip. Checks:
unique and well-formed variable names; non-empty enums; `min <= max` and
`step > 0`; every atom's variable declared; every literal in domain and
type-compatible; `in` used only with an array and only on `enum`; unique rule
ids; every `then` key a declared decision field with an in-domain literal;
`source.quote` non-empty and matching the referenced document text at `span`;
precedence endpoints existing and acyclic; `confidence` in `[0,1]`.

The quote-matches-span check matters more than it appears: it is what
mechanically guarantees that a report's quoted text is genuinely from the source
document and not something the extractor paraphrased. Self-verifying output
depends on it, so it is enforced rather than trusted.

## Serialization

Canonical JSON: keys sorted lexicographically at every level, collections in
declaration order, numbers emitted without exponent notation. Byte-stable output
means committed compiled models produce clean diffs, and it lets us assert
determinism in tests by hashing.

Unknown `schemaVersion` fails closed. There is no partial or best-effort load.

## Rejected alternatives

**Unbounded integers with an SMT backend (z3).** More expressive, but completeness
would depend on a large native dependency, judges would hit install friction, and
the exhaustive-search guarantee — the thing that makes findings proofs — would be
replaced by "whatever the solver managed." The finite domain is the product.

**Implicit precedence by rule order.** Cheaper to extract, but it silently invents
priority the document never stated, producing confident wrong answers. R4 requires
source-backed overrides for exactly this reason.

**A single `number` type covering dates.** Simpler, but counterexamples stop
reading like customer scenarios, which is where the demo's impact comes from.
