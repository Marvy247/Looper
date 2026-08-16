# The Rule IR

The Rule IR is the contract between Loophole's two halves: a fuzzy layer that turns
prose into structure, and an exact layer that reasons about it. Everything
downstream — contradiction detection, gap detection, counterexample minimization —
reads only this structure.

One decision shapes all of it: **every variable has a finite, explicitly bounded
domain.** That is what turns "does a contradiction exist?" from an undecidable
question into a finite enumeration, and it is why Loophole needs no SMT solver and
no native dependencies.

## Model structure

```
PolicyModel
├── schemaVersion   fails closed on anything unrecognised
├── docs[]          full source text, used to verify every quotation
├── vars[]          the scenario space (inputs)
├── decisions[]     the outcome fields
├── rules[]         condition -> outcome, each tied to a clause
└── precedence[]    explicit, source-backed overrides
```

## Variable types

| Kind | Domain | Notes |
|---|---|---|
| `bool` | `false, true` | Renders as yes/no in reports |
| `enum` | explicit value list | Order is semantic: it defines enumeration order |
| `int` | `min..max` by `step` | `max` is reached only if it lands on a step boundary |
| `dayOffset` | `min..max` by 1 | Days relative to an anchor event |

`dayOffset` duplicates `int`'s domain shape on purpose. It renders differently —
"day 31 to 40" rather than "returnDay = 31..40" — and report legibility is a
product requirement, so the distinction belongs in the type system rather than in a
formatting special case.

The scenario space is the product of all variable domains. Its exact size is
computed at load; if it would exceed `Number.MAX_SAFE_INTEGER` the model still
loads, but reports must then describe their coverage honestly instead of quoting an
approximate total.

## Conditions

A condition is a boolean combination of atomic comparisons:

```ts
{ node: 'and', of: [
  { node: 'atom', atom: { var: 'contractType', op: 'eq', value: 'sales' } },
  { node: 'not', of: { node: 'atom', atom: { var: 'reg31Applies', op: 'eq', value: true } } },
]}
```

Operators: `eq`, `neq`, `lt`, `lte`, `gt`, `gte`, `in`. Ordering operators require a
numeric variable; `in` requires an enum and an array.

Three things are deliberately absent. There is no arithmetic on variables, no
comparison between two variables, and no way for one rule to reference another's
outcome. Each omission keeps evaluation a constant-time walk over a single
assignment, and keeps the language small enough that an extractor hits it reliably.

**Ordering literals need not be in domain.** `day > 60` is meaningful in a model
whose window spans 40 days, and real policy thresholds routinely sit outside the
modelled range. Equality literals *must* be in domain, since an out-of-domain
equality is unsatisfiable and that is a modelling error worth catching.

## Traceability

Every rule carries a `SourceRef`: document id, clause label, the verbatim quotation,
and its character span.

The validator checks that `doc.text.slice(start, end)` equals `quote` exactly. This
is the mechanism behind Loophole's central credibility claim — a report quotes the
policy's own words because the quotation is verified against the source, not
because the extractor promised it would. A paraphrase cannot pass.

## Semantics

For an assignment mapping every variable to a value in its domain:

- A rule **fires** when its condition evaluates true.
- Two firing rules **conflict** when they assign different literals to the same
  decision field.
- A conflict is a **resolved overlap** if the precedence relation orders the two
  rules, and a **contradiction** otherwise.
- An assignment is a **gap** when no rule fires.

### Precedence

Real policies override themselves constantly, so precedence is first-class — and it
must cite the overriding language in the text. Loophole never infers priority from
the order rules happen to appear in, because doing so would invent authority the
document never granted and produce confident wrong answers.

The relation must be acyclic. A cyclic override is not something to resolve; it is
itself a defect, so validation rejects it and names the cycle.

## Worked example

Two clauses from a returns policy:

> **Clause 4.** Goods may be returned within 30 days of delivery for a full refund.
>
> **Clause 9.** Items purchased with store credit are not eligible for a refund.

Modelled:

```ts
vars:      day (dayOffset 1..40), method (enum card|storeCredit), damaged (bool)
decisions: refund (enum grant|deny)

r4: when day <= 30              then refund = grant   source: clause 4
r9: when method eq storeCredit  then refund = deny    source: clause 9
precedence: []   // neither clause defers to the other
```

Loophole reports:

```
CONTRADICTIONS (1)
  1. Clauses 4 and 9 disagree on refund.
     When all of the following hold:
       - day: day 1 to 30
       - method: storeCredit
     4 says refund = grant
     9 says refund = deny
     Affects 60 of 160 scenarios (38%).

GAPS (1)
  1. No clause specifies refund when:
       - day: day 31 to 40
       - method: card
```

Note what is *absent* from both scenarios: `damaged`. Neither clause mentions it, so
it cannot affect either outcome and is omitted. And the gap is one finding covering
days 31 to 40, not ten findings — minimization widens each variable to the largest
set for which the property still holds, verified across every combination.

## Validation

Validation is a distinct phase that reports **all** problems at once, because
someone repairing an extracted model wants the whole list rather than a
one-at-a-time drip. Once it passes, the analyzer assumes well-formedness and never
re-checks — which is what lets the evaluator be a tight recursive walk instead of a
defensive one. If that assumption is ever broken, the code throws
`InvariantViolation` rather than guessing, because a silent wrong answer here would
be indistinguishable from a genuine finding.

Structural parsing is separate again: a corrupt or truncated file yields a located
error like `rules[0].when.of[1]` instead of a stack trace from deep inside the
evaluator.

## Serialization

Canonical JSON: keys sorted at every level, collections left in declaration order
because their order is semantic, numbers written without exponent notation.
Compiled models are committed to the repository, so byte-stability is a real
requirement — identical models must produce identical files or every recompile
creates review noise and the determinism claim becomes unverifiable.

Non-finite numbers throw rather than silently becoming `null` the way
`JSON.stringify` would. A value lost that way inside a committed model would stay
invisible until an analysis produced nonsense.

## Rejected alternatives

**Unbounded integers with an SMT backend.** More expressive, but completeness would
depend on a large native dependency, judges would hit install friction, and the
exhaustive-search guarantee that makes findings *proofs* would be replaced by
"whatever the solver managed". The finite domain is the product, not a limitation of
it.

**Implicit precedence by rule order.** Cheaper to extract, but it silently invents
authority the document never granted.

**A single numeric type covering dates.** Simpler, but counterexamples stop reading
like real situations, which is where the tool's impact comes from.
