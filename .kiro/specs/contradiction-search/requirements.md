# Requirements — Contradiction Search

## Introduction

This is the engine that turns a validated Rule IR into findings. It answers three
questions exactly, not heuristically:

1. **Contradiction** — is there a scenario where two rules both apply and demand
   different answers, with nothing in the policy resolving which wins?
2. **Gap** — is there a scenario where some decision field has no answer?
3. **Resolved overlap** — where do rules collide but the policy's own overriding
   language settles it?

Findings must be few, minimal, and legible. A run that emits four million
contradicting assignments has technically succeeded and practically failed: the
value is in reporting *one distinct defect per defect*, described in the fewest
conditions that still prove it.

## Requirements

### R1 — Soundness

**User story:** As a policy owner, I need to trust that a reported contradiction
is real, because I will act on it.

**Acceptance criteria:**

1. WHEN the engine reports a contradiction between two rules THEN there SHALL
   exist at least one concrete assignment where both rules fire and assign
   different literals to the same decision field.
2. WHEN the engine reports a contradiction THEN the precedence closure SHALL NOT
   order the two rules in either direction.
3. WHEN the engine reports a gap THEN it SHALL name a declared decision field, and there SHALL
   exist at least one concrete assignment where **no rule that assigns that field** fires.
4. THE engine SHALL NOT define a gap as "no rule fires at all". That definition is unsound as a
   completeness check: any policy containing an unconditional duty always has some rule firing,
   so an unanswered decision field would go unreported. Amended after the reg. 34 exercise
   demonstrated exactly that failure (see `docs/extraction-log.md`).
5. WHEN no rule anywhere assigns a decision field THEN the engine SHALL report a single gap for
   that field covering the whole scenario space, rather than enumerating it.
6. THE engine SHALL NOT report any finding it cannot exhibit a witness assignment for.
7. WHEN a finding is emitted THEN its witness SHALL be re-verifiable by an independent check that
   evaluates the rules against the witness from scratch.

### R2 — Completeness, and honesty about its limits

**User story:** As a judge evaluating this project, I need to know precisely what
the tool has and has not proven.

**Acceptance criteria:**

1. WHEN contradiction search runs THEN it SHALL examine every unordered pair of
   rules, and for each pair SHALL exhaustively search the projected subspace of
   variables mentioned by either rule.
2. WHEN contradiction search completes without truncation THEN the report SHALL
   state that the absence of further contradictions is proven, not assumed.
3. WHEN gap search runs over a space within budget THEN it SHALL enumerate the
   full assignment space.
4. IF the gap search space exceeds the configured budget THEN the engine SHALL
   search a deterministic subset, and the report SHALL state the exact fraction
   explored and that gap results are sound but incomplete.
5. THE report SHALL NEVER describe a truncated search as complete.

### R3 — Distinct findings, not raw witnesses

**User story:** As a reviewer, I need one finding per real defect so that the
report is short enough to act on.

**Acceptance criteria:**

1. WHEN many assignments witness the same conflict between the same rule pair on
   the same decision field THEN the engine SHALL emit exactly one finding.
2. WHEN a finding is emitted THEN it SHALL carry a count of how many assignments
   in the searched space witness it.
3. WHEN two rules conflict on more than one decision field THEN the engine SHALL
   emit one finding per affected decision field.
4. WHEN gaps are found THEN adjacent uncovered assignments SHALL be merged into
   the smallest set of uncovered regions rather than listed individually.

### R4 — Minimal, legible counterexamples

**User story:** As a non-technical reader, I need the scenario stated in as few
conditions as possible so I can check it against the policy text myself.

**Acceptance criteria:**

1. WHEN a finding is emitted THEN its scenario SHALL be a partial assignment in
   which every variable irrelevant to the conflict is omitted.
2. WHEN a variable is omitted from a scenario THEN the conflict SHALL hold for
   **every** value in that variable's domain, with the retained variables fixed.
3. WHEN minimization completes THEN no retained condition SHALL be removable while
   preserving property R4.2 under the minimizer's traversal order.
4. WHEN a scenario is rendered THEN each condition SHALL use the variable's
   human description, and `dayOffset` variables SHALL render in day-relative
   language.
5. WHEN a finding is rendered THEN it SHALL include the verbatim quote and clause
   label of every rule involved.

### R5 — Determinism

**User story:** As a developer and as a judge re-running the demo, I need
identical output for identical input.

**Acceptance criteria:**

1. WHEN the engine runs twice on the same IR THEN it SHALL produce byte-identical
   findings, including their order.
2. WHEN findings are ordered THEN the ordering SHALL come from an explicit total
   order over finding content, never from hash-map iteration order.
3. THE engine SHALL NOT read the clock, consult the environment, use randomness,
   or perform I/O.
4. WHEN the minimizer chooses which conditions to drop THEN it SHALL traverse
   variables in declaration order, so its result is a function of the input alone.

### R6 — Confidence separation

**User story:** As a reviewer, I need to know when a finding depends on a clause
the extractor was unsure about.

**Acceptance criteria:**

1. WHEN a finding involves any rule flagged `needsReview` THEN the finding SHALL
   be marked as requiring review and SHALL be reported in a separate section from
   confident findings.
2. WHEN a finding requires review THEN it SHALL name which specific rules are
   unconfident and show their confidence values.
3. THE engine SHALL NOT suppress a finding solely because a rule is unconfident.

### R7 — Performance budget

**User story:** As a judge running the demo, I need results while I am still
watching.

**Acceptance criteria:**

1. WHEN the bundled refund fixture is analyzed THEN the full run SHALL complete in
   under two seconds on a laptop.
2. WHEN a run exceeds the configured budget THEN it SHALL stop deterministically
   at a defined boundary and report partial results, rather than being killed.
3. WHEN the engine reports timing THEN it SHALL report work done (pairs examined,
   assignments evaluated) rather than only wall-clock time, so results are
   comparable across machines.
