# Requirements — Rule IR

## Introduction

The Rule IR is the contract between the fuzzy extraction layer and the exact
analysis layer. It is a finite-domain representation of a policy: a set of
variables defining the scenario space, and a set of rules mapping conditions in
that space to outcomes, each traceable to the clause it came from.

Every downstream capability — contradiction detection, gap detection,
counterexample minimization, and the stretch-goal code comparison — reads only
this structure. Getting it right is prerequisite to all of them.

## Requirements

### R1 — Finite scenario space

**User story:** As the analyzer, I need the scenario space to be finite and
enumerable so that my findings are complete rather than best-effort.

**Acceptance criteria:**

1. WHEN a model declares a variable THEN its type SHALL be one of: `bool`,
   `enum` with an explicit finite value list, `int` with inclusive bounds and an
   explicit step, or `dayOffset` with inclusive bounds.
2. WHEN any variable lacks a finite domain THEN validation SHALL fail with the
   offending variable named, and no analysis SHALL run.
3. WHEN a model is loaded THEN the analyzer SHALL be able to compute the exact
   cardinality of the scenario space as a product of the variable domain sizes.
4. IF the computed cardinality exceeds the configured budget THEN the model SHALL
   still load, and the analyzer SHALL mark subsequent reports as incomplete.

### R2 — Traceability to source text

**User story:** As a reviewer, I need every rule tied to the exact words it came
from so that I can verify a finding without trusting the extractor.

**Acceptance criteria:**

1. WHEN a rule is created THEN it SHALL carry a source reference containing the
   document identifier, a clause label, the verbatim quoted text, and a character
   or line span.
2. WHEN a finding references a rule THEN the report SHALL include that rule's
   verbatim quote.
3. IF a rule has no source reference THEN validation SHALL fail. Synthetic rules
   are not permitted in a loaded model.
4. WHEN the extractor is uncertain about a clause THEN it SHALL record the rule
   with a `needsReview` flag and a confidence value, and the analyzer SHALL
   report findings that depend on such rules separately from confident findings.

### R3 — Conditions and outcomes

**User story:** As the extractor, I need an expression language expressive enough
for real refund policies but restricted enough to stay decidable.

**Acceptance criteria:**

1. WHEN a condition is expressed THEN it SHALL be a boolean combination (`and`,
   `or`, `not`) of atomic comparisons over declared variables.
2. WHEN an atomic comparison is expressed THEN it SHALL use one of `eq`, `neq`,
   `lt`, `lte`, `gt`, `gte`, or `in`, with a literal right-hand side of a type
   compatible with the variable.
3. WHEN a comparison references an undeclared variable or an out-of-domain
   literal THEN validation SHALL fail with the rule identifier and the offending
   term named.
4. WHEN a rule specifies an outcome THEN the outcome SHALL be an assignment of
   literal values to one or more declared decision fields.
5. THE IR SHALL NOT support arithmetic on variables, quantifiers, or references
   from one rule to another rule's outcome.

### R4 — Explicit precedence

**User story:** As a policy owner, I need Loophole to respect the overrides my
policy actually states, so that it does not report contradictions that the
document already resolves.

**Acceptance criteria:**

1. WHEN two rules can fire on the same scenario THEN the model SHALL be able to
   express that one takes precedence over the other.
2. WHEN precedence is expressed THEN it SHALL be a directed relation between rule
   identifiers, carrying its own source reference for the overriding language
   (for example, "notwithstanding Clause 4").
3. WHEN the precedence relation contains a cycle THEN validation SHALL fail and
   name the cycle, because a cyclic override is itself a defect worth reporting.
4. WHEN two rules conflict on a scenario AND precedence orders them THEN the
   analyzer SHALL NOT report a contradiction, and SHALL instead record a resolved
   overlap.
5. IF precedence is asserted without supporting source text THEN validation SHALL
   fail. Loophole does not invent priority ordering.

### R5 — Versioned, stable serialization

**User story:** As a judge evaluating this project offline, I need committed
compiled models to load and analyze without any network access or API key.

**Acceptance criteria:**

1. THE IR SHALL serialize to JSON carrying an explicit schema version.
2. WHEN a model with an unknown or newer schema version is loaded THEN loading
   SHALL fail with a clear message rather than partially succeed.
3. WHEN the same model is serialized twice THEN the output SHALL be byte-identical,
   with object keys and collections in a defined order.
4. WHEN a bundled example is analyzed from its committed compiled model THEN the
   run SHALL require no API key and no network access.

### R6 — Validation as a distinct phase

**User story:** As a developer, I need a single place that decides whether a model
is analyzable, so the analyzer can assume well-formedness.

**Acceptance criteria:**

1. WHEN a model is loaded THEN validation SHALL run to completion and report
   **all** violations found, not only the first.
2. WHEN validation fails THEN the analyzer SHALL NOT run.
3. WHEN validation succeeds THEN the analyzer SHALL be entitled to assume every
   invariant in R1 through R5 holds, without re-checking.
4. WHEN validation reports a violation THEN the message SHALL name the rule or
   variable identifier and the source reference where available.
