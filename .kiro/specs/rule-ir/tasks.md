# Tasks — Rule IR

Each task is independently verifiable. Requirement references point back to
`requirements.md`.

- [x] **1. Project skeleton**
  - Initialize TypeScript project, strict mode with `noUncheckedIndexedAccess`,
    Vitest, npm lockfile committed.
  - Create the `core/ir`, `core/analyzer`, `cli`, and `examples` boundaries with
    an enforced import rule: `core/analyzer` may not import from `extractor`.
  - _Requirements: tech steering (architecture boundaries)_
  - _Done: boundary rule is enforced by `tests/architecture.test.ts`, which scans
    imports under `core/ir` and `core/analyzer` and rejects the extractor, file
    I/O, network, and LLM SDKs. The test includes a self-check asserting it found
    files to scan — which immediately caught a path-resolution bug that would
    have made the whole check pass vacuously._

- [x] **2. Type definitions**
  - [x] 2.1 Define `VarType`, `VarDecl`, `Atom`, `Expr`, `Rule`, `Precedence`,
        `SourceRef`, `PolicyModel` as declared in the design.
  - [x] 2.2 Add a `Result<T, E>` type and use it for all fallible IR operations.
  - _Requirements: R1.1, R3.1, R3.2, R3.4_
  - _Note: added `InvariantViolation` alongside `Result`. Expected failures are
    values; broken post-validation invariants throw, because a silent wrong
    answer in the analyzer is indistinguishable from a genuine finding._

- [x] **3. Domain enumeration**
  - [x] 3.1 Implement `domainOf(type)` returning the ordered finite value list.
  - [x] 3.2 Implement `spaceSize(vars)` computing exact cardinality as a product,
        detecting overflow past `Number.MAX_SAFE_INTEGER`.
  - [x] 3.3 Implement a deterministic assignment iterator (odometer order) over
        the full space.
  - [x] 3.4 Unit tests: domain sizes for each type; iterator visits every
        assignment exactly once for a small model; iteration order is stable
        across runs.
  - _Requirements: R1.1, R1.3, R1.4_
  - _Note: the enumerator reuses one mutable object by default for speed, with an
    opt-in `copy` flag. The aliasing is documented on the function and pinned by
    a test, since it is a genuine footgun for callers that retain assignments._

- [x] **4. Expression evaluator**
  - [x] 4.1 Implement `evalExpr(expr, assignment)` as a pure recursive walk.
  - [x] 4.2 Unit tests per operator, including `in` over enums and boundary cases
        for `lt`/`lte`/`gt`/`gte`.
  - [x] 4.3 Property test: for any generated expression and assignment,
        evaluation terminates and returns a boolean; `not(not(e)) === e`.
  - _Requirements: R3.1, R3.2_
  - _Note: also added a de Morgan property test, and `mentionedVars` (which
    Contradiction Search task 1.1 needs) since it is a walk over the same tree._

- [x] **5. Validator**
  - [x] 5.1 Implement each check listed in the design, accumulating **all**
        violations rather than short-circuiting.
  - [x] 5.2 Implement the quote-matches-span check against document text.
  - [x] 5.3 Implement precedence cycle detection, reporting the cycle members.
  - [x] 5.4 Unit tests: one deliberately invalid model per check; one model with
        three simultaneous violations asserting all three are reported.
  - _Requirements: R2.1, R2.3, R3.3, R4.3, R4.5, R6.1, R6.2, R6.4_
  - _Additions made while implementing:_
    - _Scenario variables and decision fields must be disjoint namespaces. A name
      used for both would make `when` and `then` ambiguous._
    - _Ordering operators deliberately do **not** require the literal to be in
      domain: "more than 60 days" is meaningful even when the modelled window
      spans 40 days, and real policy thresholds routinely sit outside it._
    - _Empty descriptions are rejected, because descriptions are how scenarios are
      rendered in plain language — an omission is a defect, not cosmetic._
    - _Precedence source references are validated like rule sources, enforcing
      R4.5: invented override language cannot pass._

- [x] **6. Precedence closure**
  - [x] 6.1 Compute transitive closure once at load; expose `overrides(a, b)`.
  - [x] 6.2 Unit tests: direct override, transitive override, unrelated pair,
        and rejection of a cyclic relation.
  - _Requirements: R4.1, R4.2, R4.4_
  - _Note: also covers diamonds, self-loops, cycles reachable only through
    acyclic edges, and duplicate edges (which must not read as a cycle)._

- [x] **7. Canonical serialization**
  - [x] 7.1 Implement `serialize(model)` with lexicographically sorted keys and
        declaration-order collections.
  - [x] 7.2 Implement `deserialize(json)` failing closed on unknown
        `schemaVersion`.
  - [x] 7.3 Round-trip test: `deserialize(serialize(m))` deep-equals `m`.
  - [x] 7.4 Determinism test: serializing twice yields identical SHA-256 hashes.
  - _Requirements: R5.1, R5.2, R5.3_
  - _Additions made while implementing:_
    - _Numbers are written without exponent notation, so the same model cannot
      serialize two ways depending on how a value was computed._
    - _Non-finite numbers throw rather than silently becoming `null` as
      `JSON.stringify` would do; a value lost that way in a committed model would
      stay invisible until an analysis produced nonsense._
    - _Added structural parsing separate from semantic validation, so a corrupt or
      truncated file yields a located error (`rules[0].when.of[1]`) instead of a
      stack trace from inside the evaluator._

- [x] **8. First real fixture — hand-authored**
  - [x] 8.1 Hand-write a refund-policy model from a **real published** policy,
        with genuine source quotes and spans. No planted contradictions.
  - [x] 8.2 Commit the compiled `.loophole.json` alongside the source text.
  - [x] 8.3 Test: the fixture loads, validates clean, and reports its exact space
        size.
  - _Requirements: R5.4, R2.1_
  - _Source: Consumer Contracts (Information, Cancellation and Additional Charges)
    Regulations 2013, reg. 30, Crown copyright under the Open Government Licence
    v3.0 with attribution in `examples/uk-consumer-refunds/ATTRIBUTION.md`. A named
    retailer's terms were considered and rejected: no licence to republish._
  - _`tests/fixture-uk-refunds.test.ts` loads the committed compiled model with no
    network and no API key, which makes the offline guarantee an executed test
    rather than a claim._

- [x] **9. Documentation of the IR**
  - [x] 9.1 Write `docs/ir.md`: the type system, the semantics of firing,
        conflict, resolution, and gap, plus a worked example.
  - [x] 9.2 Record the three rejected alternatives and why, for the README's
        design-decisions section.
  - _Requirements: supports Documentation scoring_
  - _The worked example uses the two-clause returns policy and shows the actual
    rendered output, including what is deliberately absent from the scenario —
    which is the clearest way to explain what minimization does._
