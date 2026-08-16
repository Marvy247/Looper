# Tasks — Extraction

Depends on the Rule IR spec (types, validation, canonical serialization) and on the
analyzer only for rendering coverage alongside search completeness.

The ordering is deliberate: everything deterministic is built and tested **before** any
provider is wired up. Tasks 1 through 4 need no API key, which means the parts that
guarantee trustworthiness are provable on their own.

- [x] **1. Clause segmentation (deterministic, no LLM)**
  - [x] 1.1 Define `Segment` and implement the default label pattern set.
  - [x] 1.2 Implement clause extent: label to next label at the same or higher level,
        or end of document. Produce nested segments for nested labels.
  - [x] 1.3 Implement `coversSegment(rule, segment)` by **span intersection**, not by
        label comparison.
  - [x] 1.4 Implement `coverageReport(model, segments)`.
  - [x] 1.5 Unit tests against the four committed statutory source files plus a
        decimal-numbered prose contract: assert exact segment counts and boundaries.
  - [x] 1.6 Test: a rule whose `claimedClause` is wrong is still attributed correctly
        by span. This is the property that makes coverage auditing trustworthy.
  - _Requirements: R3.1, R3.2, R3.3_
  - _**Design change forced by a real defect.** Coverage first counted leaf clauses
    only, to stop a parent being marked covered because one sub-item was modelled. The
    first real run showed that discards a paragraph's own lead-in — which in reg. 30(4)
    is exactly where the operative rule lives. Attribution is now by **own ranges**: a
    clause's span minus its children's. Both properties now hold, and both have tests._
  - _Roman-numeral disambiguation is sequence-aware: `(i)` is the ninth letter when it
    is the next letter an open lettered list expects, and a roman sub-item otherwise.
    Verified in both directions against reg. 28, which nests `(i)`/`(ii)` under `(a)`,
    and against a synthetic list running `(a)` through `(i)`._
  - _Known limitation, documented in the code: where a paragraph's sentence resumes
    after its sub-items, that trailing text is absorbed into the last sub-item's span.
    Coverage is advisory, so this misfiles a warning rather than affecting a finding._
  - _Coverage against the committed fixture reports 5 of 16 clauses modelled and flags
    reg. 30(1) — the "unless regulation 31 applies" carve-out — as unmodelled. That is
    the same boundary the analyzer independently reports as a gap, so two unrelated
    mechanisms corroborate each other. Pinned as a test._

- [x] **2. Grounding**
  - [x] 2.1 Implement `ground(proposal, document, segments)` returning either a
        `SourceRef` with a computed span or a typed rejection.
  - [x] 2.2 Reject quotes not found verbatim; reject ambiguous quotes that clause
        locality cannot resolve.
  - [x] 2.3 Validate every atom against the approved schema: undeclared variables and
        out-of-domain literals are rejections, not repairs.
  - [x] 2.4 Collect rejections with reasons for reporting; never drop silently.
  - [x] 2.5 Unit tests: verbatim match; whitespace-only difference rejected;
        paraphrase rejected; duplicate quote resolved by locality; duplicate quote
        genuinely ambiguous rejected; model-supplied span ignored.
  - _Requirements: R1.1, R1.2, R1.3, R1.4_
  - _**Schema checks are delegated to `validateModel`, not reimplemented.** Grounding
    builds a probe model containing the schema and the single candidate rule, and runs
    the real validator over it. This makes R1.5 — every emitted rule validates — true by
    construction rather than by diligence, and removes any possibility of the two check
    sets drifting apart. Rejections carry the validator's own error codes, so a caller
    sees `atom.unknownVariable` rather than a paraphrase of it._
  - _`ProposedRule` has **no** span field, which is the strongest available form of
    R1.4. A test smuggles one through as an extra property and asserts the computed span
    is used regardless._
  - _Case and whitespace differences are rejected as not-found, since the quote-span
    check downstream would fail on them anyway. Better to reject at the boundary with a
    clear reason than to emit a rule that cannot load._

- [x] **3. Self-consistency scoring**
  - [x] 3.1 Implement the proposal key: canonical serialization of
        `{ when, then, quote }`, excluding id and confidence fields.
  - [x] 3.2 Group proposals across passes; compute `confidence` as the fraction of
        passes producing each exact key; set `needsReview` when below 1.
  - [x] 3.3 Retain all disagreeing variants rather than voting.
  - [x] 3.4 Force `needsReview` on every rule when `N === 1`.
  - [x] 3.5 Implement deterministic id assignment from segment label, proposals sorted
        by span, numeric suffix on collision.
  - [x] 3.6 Unit tests: unanimous proposal scores 1; two-of-three scores 2/3 and is
        flagged; three distinct variants all retained at 1/3; ids stable across
        shuffled pass order.
  - _Requirements: R2.1, R2.2, R2.3, R2.4, R2.5, R2.6_
  - _**Deviation from the design:** the proposal key includes `span` as well as
    `when`, `then` and `quote`. The same quotation can ground to different offsets
    across passes when the passes claim different clauses, so excluding the span would
    merge two genuinely different anchors and leave which one survived dependent on
    iteration order — losing determinism. Pinned by a test that grounds the same phrase
    to two different lettered items and asserts the keys differ._
  - _Each pass is deduplicated before counting, so confidence is the fraction of
    *passes* that produced a rule and never the number of times a model repeated
    itself within one pass. Repetition is fluency, not evidence._
  - _Exported `canonicalize` from `core/ir/serialize.ts` so agreement is an exact byte
    comparison. Reusing the existing canonical form is what makes this possible without
    any structural or fuzzy comparison._

- [x] **4. Approval store**
  - [x] 4.1 Define `ApprovalRecord`; implement rule and document hashing.
  - [x] 4.2 Implement load, save, and `isApproved(model, approvals, documentHash)`.
  - [x] 4.3 Implement carry-forward: an unchanged rule against an unchanged document
        keeps its approval without re-prompting.
  - [x] 4.4 Require a reason for `reject` and `acceptWithEdit`.
  - [x] 4.5 Unit tests: **amending the document invalidates every approval** — the
        single most important test in this spec, because a stale sign-off against text
        that no longer exists is the worst failure this component can produce.
  - [x] 4.6 Test: editing a rule invalidates only that rule's approval.
  - [x] 4.7 Test: the approval file's presence never changes the model's bytes.
  - _Requirements: R4.1, R4.3, R4.4, R4.5, R4.6_
  - _`isApproved` became `approvalStatus`, which returns **why** a model is unapproved:
    `missing`, `stale`, and `rejected` as separate lists. `stale` is distinguished from
    `missing` because the two mean different things to a reviewer — one has never been
    looked at, the other was reviewed and then the ground moved beneath it._
  - _`hashRule` covers condition, outcome, quotation and span, and deliberately excludes
    `id`, `confidence` and `needsReview`. Those describe how a rule was produced rather
    than what it asserts, so re-running extraction with a different number of passes must
    not invalidate a human's review. Pinned by a test._
  - _Document hashes are resolved **per rule** from the document that rule cites, so a
    model spanning several documents is judged correctly when only one is amended.
    Tested with a two-document model._
  - _`applyApprovals` removes precedence entries referencing a rejected rule as well as
    the rule itself. Without that transitivity the result would be a dangling reference
    that fails validation._

- [x] **5. Provider abstraction and replay testing**
  - [x] 5.1 Define `CompletionProvider`.
  - [x] 5.2 Implement a replay provider backed by committed fixture responses.
  - [x] 5.3 Implement structural validation of provider JSON before use, with clear
        errors for malformed output.
  - [x] 5.4 Implement retry with exponential backoff, printing that it is waiting.
  - [x] 5.5 Tests: the **entire** pipeline runs against the replay provider with no
        network and no API key.
  - _Requirements: R8.3, R6.3_
  - _**A real hole in the IR validator surfaced here and was closed.** `checkExpr` switched
    over known node kinds with no default, so an expression containing an unrecognised node
    passed validation untouched — and the analyzer would then treat that rule as never
    firing, silently. Typed code cannot produce such a tree, but untrusted provider JSON
    can, which is exactly the boundary this task introduced. `expr.unknownNode` is now a
    validation error, with a test._
  - _Structural validation lives in `protocol.ts` and is complete rather than partial:
    expression trees, operators, literals, outcome values, and every variable domain kind.
    Errors carry JSON paths (`rules[0].when.of[1].of`), so a malformed response points at
    the field that was wrong._
  - _Backoff is deterministic with no jitter. Jitter is right for many concurrent clients,
    but here it would make the retry path untestable, and extraction issues a handful of
    sequential requests rather than a fleet. A provider-supplied `retryAfterMs` takes
    precedence over our own schedule._
  - _Every wait is announced. A tool that silently pauses for thirty seconds is
    indistinguishable from one that has hung, and the user will kill it._
  - _The replay provider serves by purpose and pass index rather than by matching prompt
    text, so fixtures survive prompt rewording — these tests protect the pipeline, not the
    prompts. Asking for a pass the fixture lacks is a loud error, since a silent empty
    response would let a misconfigured test quietly measure the wrong thing._
  - _The committed fixture deliberately encodes disagreement: two passes agree on
    paragraphs (4) and (6), the third models (6) differently and adds a paraphrase that
    must fail grounding. A fixture where every pass agreed would exercise neither scoring
    nor rejection._

- [x] **6. Phase one — schema proposal**
  - [x] 6.1 Build the prompt: document, segments, finite-domain constraint.
  - [x] 6.2 Validate the proposed schema structurally before showing a human.
  - [x] 6.3 Implement the unconditional schema approval gate with edit support.
  - [x] 6.4 Tests against replayed responses: valid schema accepted; empty enum
        rejected; inverted range rejected; variable/decision name collision rejected;
        missing description rejected.
  - _Requirements: R1.5, R4.2_
  - _**A gap closed while testing:** protocol validation accepted an empty enum, an inverted
    range, and a non-positive step, deferring those to model validation much later. They are
    now rejected at the schema gate, which is the boundary a human actually reviews — a
    problem caught there comes with context instead of failing confusingly several steps
    downstream._
  - _`applySchemaDecision` re-validates an **edited** schema rather than trusting the human.
    A person is more reliable than a model but not infallible, and the invariants the
    analyzer depends on must hold regardless of who wrote them._
  - _`extract` takes `decideSchema` as a required argument with no default. The approval
    gate therefore cannot be skipped by omission — the type system enforces that something
    made a decision._

- [x] **7. Phase two — rule proposal**
  - [x] 7.1 Build the prompt: document, segments, and the **approved** schema as a
        closed vocabulary.
  - [x] 7.2 Run N independent passes; no pass may see another's output.
  - [x] 7.3 Wire grounding, then scoring, then id assignment.
  - [x] 7.4 Emit a model that passes `validateModel` unmodified.
  - [x] 7.5 Test: the emitted model is structurally indistinguishable from a
        hand-authored one apart from confidence values.
  - _Requirements: R1.5, R2.1, R6.2_
  - _Pass independence is asserted by comparing each sent prompt against
    `buildRulesPrompt(doc, segments, schema)` — identical to a prompt built purely from the
    inputs, which proves no response could have leaked into it. Asserting only that the
    prompts match each other would have been weaker._
  - _The prompt lists each variable's **permitted values**, not merely its type. It is much
    harder to invent a value when the legal set is on the page._
  - _The prompt explicitly forbids inventing priority between clauses and states that
    omitting non-decision clauses is correct. Both are failure modes that would otherwise
    produce confident wrong output: invented precedence hides real contradictions, and
    inventing rules for definitional clauses manufactures fake ones._
  - _`proposeRules` re-validates the assembled model even though grounding guarantees it.
    Emitting a model that cannot load would be a silent downstream failure rather than an
    obvious one._
  - _The structural-indistinguishability test asserts exact key sets on the model and on
    every rule, so no provenance field, timestamp, or extraction marker can creep in._

- [x] **8. Precedence proposal**
  - [x] 8.1 Propose precedence only with verbatim overriding language.
  - [x] 8.2 Route every precedence proposal to human approval regardless of
        confidence.
  - [x] 8.3 Report analyzer collisions that no precedence resolves as unresolved in
        the coverage report.
  - [x] 8.4 Tests: ungrounded precedence proposal rejected; grounded proposal still
        requires approval.
  - _Requirements: R5.1, R5.2, R5.3_
  - _**The asymmetry that drives this design:** a wrongly asserted override silently
    *suppresses* a real contradiction — the tool reports a resolved overlap and the defect
    never surfaces. A missing override merely produces a contradiction a human can dismiss.
    Every choice here favours the second failure over the first._
  - _Proposals reference clauses by **label**, not rule id, since ids are assigned after
    scoring and a model cannot know them. A label resolving to more than one rule is rejected
    as ambiguous, which happens in practice: when passes model a clause two different ways,
    "the rule from 30(6)" genuinely is ambiguous, and guessing which variant to subordinate
    would risk suppressing a real contradiction. Pinned by a test._
  - _`GroundedPrecedence.requiresApproval` is a literal `true` field rather than an implicit
    convention, so any code assembling a model has to acknowledge it. Pass counts are
    recorded but never permit skipping approval: three passes agreeing is evidence the
    reading is plausible, not evidence the document says it._
  - _Precedence arrives in the same response as rules rather than a third provider call —
    cheaper, and the model already has the document in context. Parsed separately so that
    unusable precedence never invalidates usable rules; it becomes a rejection instead._
  - _`unresolvedCollisions` surfaces the analyzer's contradictions during extraction as a
    prompt for a human: either the policy genuinely states no priority, or it states one
    extraction missed. Both matter, and only a person can tell them apart._

- [x] **9. CLI integration**
  - [x] 9.1 Add `loophole extract <document> [--passes N] [--yes] [--provider p]`.
  - [x] 9.2 Print what will be transmitted — document, character count, passes,
        provider — and require confirmation unless `--yes`, which still prints it.
  - [x] 9.3 Fail without an API key with a message distinguishing extraction from
        analysis, which needs none.
  - [x] 9.4 Report estimated cost before and actual token usage after.
  - [x] 9.5 Add `loophole approve <model>` for the review gate.
  - [x] 9.6 Render the unapproved-model warning prominently in analysis reports.
  - [x] 9.7 Surface coverage next to search completeness, so an exhaustive search of a
        partial model is never mistaken for an exhaustive search of the policy.
  - [x] 9.8 CLI tests: no-key path; `--yes` still prints the disclosure; unapproved
        warning appears.
  - _Requirements: R3.5, R4.7, R7.1, R7.2, R7.4, R8.1, R8.2_
  - _The CLI became three subcommands. A bare path still means `check`, so the simplest
    invocation stays the shortest and the existing tests and README remain accurate._
  - _**A bug the CLI tests caught that no unit test would have:** the review loop created a
    fresh readline interface per prompt. On piped input the first interface buffers a chunk of
    stdin and closing it discards the rest, so only the first answer was ever read and no
    decisions were recorded. Invisible interactively; fatal when scripted. Now one shared
    reader, with a regression test asserting all three piped decisions land in the sidecar._
  - _**An overclaim caught while reading output:** with `--passes 1` the summary read "2
    unanimous, 2 need review", because `confidence === 1` is arithmetically true for a single
    pass. "Confirmed by every pass" is now derived from `!needsReview`, so one pass reports
    zero confirmed — which is the honest number._
  - _Approval state is only asserted when there is something to assert: a sidecar file, or
    rules below full confidence. A hand-authored model with full confidence and no sidecar
    draws no warning, because calling it "unapproved" would be noise. Tested both ways._
  - _Only the replay provider is bundled. Naming an unsupported provider says so plainly
    rather than failing vaguely, so a user never has to guess whether their key is wrong or
    their provider is unavailable._
  - _The schema gate is non-interactive in `extract`: the proposal is printed and the model is
    written marked unreviewed, with `loophole approve` as the review step. A schema shown and
    instantly accepted at a prompt would be a review in name only._

- [x] **10. Architecture boundary**
  - [x] 10.1 Confirm the architecture test still fails the build if the analyzer
        imports the extractor.
  - [x] 10.2 Extend it to assert the extractor is the **only** place a provider or
        network import may appear.
  - _Requirements: R6.1_
  - _Done early, because the boundary had to hold before extraction code existed._
  - _**Two real holes found and closed.** The forbidden pattern was `/extractor/`, which
    does not match `src/extraction` — the guard would have permitted the very directory
    it exists to fence off. And the import scanner only matched `from '...'`, so bare
    side-effect imports (`import 'openai'`) were invisible to it, which is precisely how
    a provider dependency arrives unnoticed._
  - _Both guards were then verified by planting violations and confirming they fail with
    accurate messages, rather than assuming a passing test means a working test._

- [x] **11. End-to-end validation against a real policy**
  - [x] 11.1 Extract a model from `ccr-2013-reg-34.txt`, which is already committed
        and has known under-specification in its diminished-value deduction.
  - [x] 11.2 Compare the extracted model against a hand-authored model of the same
        text, and record the differences.
  - [x] 11.3 Write the outcome to `docs/extraction-log.md`, including every rejection
        and every clause the extractor missed.
  - [x] 11.4 **Decision point.** If grounding rejects most proposals, or if coverage is
        poor, the honest move is to ship extraction as clearly experimental rather
        than as the primary path.
  - _Requirements: R1.5, R3.1_
  - _**Result: GO, with extraction marked experimental.** Full analysis in
    `docs/extraction-log.md`; the two results that matter are pinned in
    `tests/extraction-go-nogo.test.ts`._
  - _Reg. 34 was chosen as the deliberate opposite of reg. 30: it says "subject to paragraph
    (10)", so a well-drafted provision with a real override. The control comes back clean — one
    resolved overlap, zero contradictions, zero gaps — which demonstrates the tool
    distinguishing a sound document from a defective one. A tool that could not would be
    useless._
  - _All five seeded failures were caught: em-dash normalised to a hyphen, fluent paraphrase,
    collapsed whitespace, invented enum value, and an ambiguous quote with a misleading clause
    claim. The dash case is the instructive one — the rule was **semantically correct** and was
    still rejected, which is the intended trade: an untraceable rule is worth less than its
    absence._
  - _**The most important result emerged from the run rather than being designed into the
    fixture.** The extracted model reports a *contradiction* where the control reports a
    *resolved overlap*, because the grounded override is held pending approval. An unapproved
    override does not silently suppress a real collision — the exact failure the approval gate
    exists to prevent, demonstrated end to end on real text._
  - _Nothing was invented: every extracted rule appears in the control, so extraction produced
    a subset of the correct model rather than a plausible superset. Six of seven rules
    reproduced; the miss is 34(6), the "Otherwise" catch-all, which the fixture never proposes._
  - _**A real design defect this exposed and did not paper over:** the missing 34(6) leaves
    `deadlineRunsFrom` unassigned in some scenarios and **no gap was reported**, because a gap
    is currently defined as an assignment where *no rule fires at all* — and 34(1) and 34(8)
    are unconditional. Gaps should be per decision field. That changes contradiction-search
    R1.3 rather than an implementation detail, so it is recorded as the highest-value next
    change and pinned by a test documenting current behaviour._
  - _The fixture is hand-written, so this measures Loophole's defences and not any provider's
    accuracy. Extraction quality against a live model is unmeasured, which is why the README
    marks it experimental._
