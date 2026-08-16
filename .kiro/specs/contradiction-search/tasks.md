# Tasks — Contradiction Search

Depends on the Rule IR spec through task 7 (types, enumeration, evaluator,
validator, precedence closure, serialization). Task 8 of that spec — the
hand-authored real-policy fixture — is the input for task 8 here, which is the
project's go/no-go.

- [x] **1. Mentioned-variable analysis**
  - [x] 1.1 Implement `mentionedVars(expr)` returning declared variable names in
        declaration order.
  - [x] 1.2 Implement `projectedSpace(vars, names)` yielding assignments over only
        the named variables, in odometer order.
  - [x] 1.3 Unit tests: nested `and`/`or`/`not` collect the right variables;
        duplicates collapse; projection size equals the product of named domains.
  - _Requirements: R2.1_
  - _Also added `assignmentAt(vars, index)` for random access into the space, which
    budgeted gap search needs: striding through a huge space is impossible if you
    have to enumerate everything before the point you want._

- [x] **2. Conflict-field detection**
  - [x] 2.1 Implement `conflictFields(r1, r2)` returning decision fields both
        rules assign with differing literals.
  - [x] 2.2 Unit tests: identical outcomes yield none; disjoint fields yield none;
        differing shared field yields that field; multiple differing fields yield
        all of them.
  - _Requirements: R3.3_

- [x] **3. Pairwise contradiction search**
  - [x] 3.1 Iterate unordered rule pairs; skip pairs ordered by the precedence
        closure, recording a resolved overlap instead.
  - [x] 3.2 Skip pairs with no conflict fields without searching.
  - [x] 3.3 For surviving pairs, enumerate the projected subspace and collect the
        first witness in odometer order plus a witness count.
  - [x] 3.4 Unit tests: a known-contradictory two-rule model yields exactly one
        finding; adding precedence between those rules converts it to a resolved
        overlap; rules on different decision fields yield nothing.
  - [x] 3.5 Property test: for any generated small model, every emitted
        contradiction's witness makes both rules fire with differing outcomes, and
        the pair is unordered by precedence.
  - _Requirements: R1.1, R1.2, R2.1, R3.1, R3.2_
  - _**Deviation from the design, deliberate:** the search runs *before* the
    precedence check rather than after. The design put precedence first for speed,
    but that would let us report a resolved overlap between rules that can never
    co-fire — a statement with no witness behind it, contrary to R1.4. Since
    `conflictFields` already eliminates most pairs for free, the cost is small._
  - _Witness counts are scaled from the projected subspace up to the full space by
    the exact product of the omitted domains. Without that, counts would not be
    comparable between pairs mentioning different numbers of variables, and the
    ordering that uses them would be meaningless._

- [x] **4. Gap search**
  - [x] 4.1 Enumerate the global space, short-circuiting on the first firing rule
        in declaration order.
  - [x] 4.2 Implement the deterministic stride walk when `spaceSize > budget`, and
        record the exact explored fraction.
  - [x] 4.3 Merge uncovered assignments into regions via the minimizer.
  - [x] 4.4 Unit tests: a total policy yields no gaps; a policy missing one enum
        branch yields exactly one region naming that branch; a truncated run
        reports its fraction and is flagged incomplete while contradiction results
        remain flagged complete.
  - _Requirements: R1.3, R2.3, R2.4, R2.5, R3.4_
  - _**Requirement amended after implementation.** R1.3 originally defined a gap as an assignment
    where *no rule fires at all*. That is unsound as a completeness check: any policy containing an
    unconditional duty always has some rule firing, so an unanswered decision field goes
    unreported. The reg. 34 extraction exercise demonstrated exactly that — a missing "Otherwise"
    clause left `deadlineRunsFrom` with no answer and nothing was reported._
  - _Gaps are now **per decision field**: each field is searched against only the rules that assign
    it, and the finding names the field. A field no rule assigns at all is reported once for the
    whole space rather than enumerated. The hand-authored control still reports no gaps, so the fix
    does not manufacture them in a complete policy._
  - _Pinned by three tests: a field left unanswered *while another rule fires* (the exact case the
    old definition missed), a field no rule assigns, and one gap per unanswered field rather than
    one merged finding._

- [x] **5. Minimizer**
  - [x] 5.1 Stage one: drop variables not syntactically mentioned in the conflict
        condition.
  - [x] 5.2 Stage two: greedy widening in declaration order with exhaustive
        verification over the don't-care cross product.
  - [x] 5.3 Apply the small cap on that cross product, leaving a variable fixed
        rather than making an unverified claim.
  - [x] 5.4 Unit tests: an irrelevant variable is always dropped; a boundary
        variable is always retained; output is identical across repeated runs.
  - [x] 5.5 Property test: for every minimized scenario, the conflict holds for
        **all** completions of the omitted variables — the core soundness property
        of minimization.
  - _Requirements: R4.1, R4.2, R4.3, R5.4_
  - _**Design change forced by a real defect.** Scenarios originally held only
    equalities, and the first real run produced **ten** near-identical gap findings
    for days 31 to 40 — exactly the report noise R3.4 exists to prevent. Conditions
    now support value sets and numeric ranges, and minimization widens each variable
    to the largest set that still holds rather than only releasing it entirely. One
    defect now reads as one finding: "day 31..40, paid by card"._

- [x] **6. Grouping, confidence, ordering**
  - [x] 6.1 Group witnesses by `(kind, sorted ruleIds, decisionField)`, retaining
        counts.
  - [x] 6.2 Propagate `needsReview` and the list of unconfident rules with their
        confidence values; never suppress a finding for low confidence.
  - [x] 6.3 Implement the total order defined in the design.
  - [x] 6.4 Unit tests: many witnesses collapse to one finding with the right
        count; a `needsReview` rule marks its findings; shuffling the input rule
        array leaves output order unchanged.
  - _Requirements: R3.1, R3.2, R5.1, R5.2, R6.1, R6.2, R6.3_
  - _The shuffle test caught a real determinism bug: `quotes` were ordered by input
    rule order while `ruleIds` were sorted, so reordering the input changed the
    output and a reader could not tell which quote belonged to which rule. Both are
    now sorted together._

- [x] **7. Independent verifier**
  - [x] 7.1 Implement `verifyFinding(model, finding)` from the semantics directly,
        without reusing search internals.
  - [x] 7.2 Wire it into the CLI so every finding is re-checked before printing,
        and a failed check is a loud error rather than a warning.
  - [x] 7.3 Unit tests: valid findings verify; a hand-corrupted finding fails
        verification.
  - _Requirements: R1.4, R1.5_
  - _It has its own enumerator rather than sharing one with the search engine. That
    is the point: a shared enumerator could hide its own bug from the check meant to
    catch it. The verifier also re-checks the minimizer's claim, ranging over every
    value a widened or omitted variable can take._

- [x] **8. Go / no-go against the real fixture**
  - [x] 8.1 Run the engine on the hand-authored real-policy model from Rule IR
        task 8.
  - [x] 8.2 Record every finding, then manually check each against the published
        policy text and classify it as a genuine defect, a modelling error on our
        part, or a false positive.
  - [x] 8.3 Write the outcome to `docs/findings-log.md` including the modelling
        errors, since the honest record is itself evidence of process.
  - [x] 8.4 **Decision point.** If no genuine contradiction or gap is found in any
        real policy, the central claim is weaker than assumed and we reconsider
        scope now rather than later.
  - _Requirements: R1.1, R1.3, R7.1_
  - _**Result: GO.** Three genuine contradictions found in CCR 2013 reg. 30, all
    between paragraphs (4), (5) and (6), which are drafted as independent
    conditionals with no ordering between them. The clearest: (4) measures the
    cancellation deadline from the **last** delivery while (6) measures it from the
    **first**, and a single-order subscription whose opening shipment arrives across
    several days satisfies both. A fourth finding — the regulation 31 branch — is a
    boundary of how we scoped the fixture rather than a defect, and is recorded as
    such. Full analysis in `docs/findings-log.md`._

- [x] **9. Reporting**
  - [x] 9.1 Render findings as human-readable CLI output: scenario in plain
        language using variable descriptions, followed by each involved clause
        label and verbatim quote.
  - [x] 9.2 Render `dayOffset` conditions in day-relative language.
  - [x] 9.3 Emit a machine-readable JSON report alongside, so the findings are
        consumable by CI or any future interface.
  - [x] 9.4 Include the completeness statement: pairs examined, assignments
        evaluated, and whether contradiction and gap searches were exhaustive.
  - [x] 9.5 Snapshot test the rendered output for the bundled fixture.
  - _Requirements: R2.2, R2.4, R4.4, R4.5, R7.3_
  - _Additions made while implementing:_
    - _Each contradiction prints **what each clause says the outcome is**, not only
      that they disagree. "30(4) says periodRunsFrom = lastGoodsPossession" next to
      "30(6) says periodRunsFrom = firstGoodsPossession" is what makes the collision
      concrete to a reader who knows nothing about the tool._
    - _Booleans render as yes/no, since descriptions are phrased as statements about
      a scenario._
    - _CLI exit codes make it usable as a CI gate: 0 clean, 1 findings, 2 bad input,
      3 internal verification failure. A verification failure is a bug in Loophole
      and must never be printed as though it were a finding about the policy._
    - _The renderer is pure and colourless, so output is snapshot-testable and
      identical in a terminal, a file, and CI._
    - _`tests/cli.test.ts` runs the built binary with an environment containing no
      API key, which turns the offline guarantee into an executed test. It asserts
      dist/ exists rather than skipping, because a silently skipped integration test
      reports success while covering nothing._
