# Design — Extraction

## Overview

Extraction is a proposal pipeline with a deterministic gate at every stage. The
language model is used exactly twice — once to propose a schema, once to propose
rules against it — and never to decide anything.

```
document text
  → [segment]        deterministic clause segmentation
  → [propose schema] LLM, once; human approves
  → [propose rules]  LLM, N passes against the approved schema
  → [ground]         locate every quote verbatim; reject what cannot be found
  → [score]          exact agreement across passes -> confidence
  → [coverage]       deterministic: which clauses have no rule
  → [approve]        human decision per rule, hash-keyed
  → compiled model (indistinguishable from hand-authored)
```

Three decisions shape everything below.

**Two phases, not one.** Proposing the variable schema separately from the rules is
both cheaper and far more reliable: once the schema is fixed and included in the rule
prompt, the model's job shrinks from open-ended modelling to filling a known form, and
its output can be validated against a closed vocabulary. It also puts the human at the
highest-leverage review point — a schema is a handful of variables, and getting it
right constrains every rule that follows.

**Rule identity is computed, never supplied.** Ids come from the clause label after
grouping, not from the model. If the model chose ids they would drift between passes
and self-consistency comparison would be meaningless.

**Approval state lives outside the IR.** Putting it in the model would break
byte-stability and pollute a structure whose only job is to describe a policy.

## Clause segmentation

Deterministic and LLM-free, because R3.3 requires coverage reporting that cannot be
influenced by the thing it is auditing.

A segmenter scans for ordinal clause labels at line starts and returns spans:

```ts
interface Segment {
  readonly label: string;                        // "30(4)", "4.2", "(a)"
  readonly span: { start: number; end: number }; // covers label through end of clause
  readonly text: string;
}
```

Default label patterns, tried in order and configurable per document:

| Pattern | Matches | Example source |
|---|---|---|
| `^(\d+)\.\s*—\s*\((\d+)\)` | UK statutory instruments | `30.—(1) The cancellation period…` |
| `^\((\d+)\)` | numbered sub-paragraphs | `(4) If the contract is…` |
| `^\(([a-z])\)` | lettered sub-paragraphs | `(a) a service contract, or` |
| `^(\d+(?:\.\d+)*)\s` | decimal clause numbers | `4.2 Refunds are issued…` |
| `^(Clause\s+\d+[.:]?)` | prose contracts | `Clause 9. Items purchased…` |

A clause extends from its label to the start of the next label at the same or higher
level, or to end of document. Nested labels produce nested segments; a rule that cites
a sub-paragraph is attributed to that sub-paragraph and to its parent.

**Attribution is by span intersection, not by matching labels.** A rule counts as
covering a segment when its `SourceRef.span` intersects the segment's span. This
matters: the label a model *claims* is irrelevant, and could be wrong. The character
range where its quote was actually found cannot be.

Coverage output:

```ts
interface CoverageReport {
  readonly segments: number;
  readonly covered: number;
  readonly unmodelled: readonly { label: string; text: string }[];
}
```

Unmodelled clauses are warnings, not errors (R3.4) — plenty of clauses carry
definitions or procedure rather than decision logic. But the count is surfaced in the
analysis report next to search completeness, because an exhaustive search of a partial
model is not an exhaustive search of the policy, and conflating the two would be the
most misleading thing this tool could do.

## Phase one: schema proposal

Input: the document text and its segments. Output: proposed `vars` and `decisions`.

The prompt asks for finite domains only, and the response is validated structurally
before a human ever sees it: enums must be non-empty and unique, ranges must have
`min <= max` and positive steps, names must match the IR's identifier pattern, and
scenario variables must not collide with decision fields.

Every variable needs a `description`, because descriptions are what reports render —
`validateModel` already rejects empty ones, so this is enforced rather than encouraged.

The human then approves, edits, or rejects the schema. This gate is unconditional: an
error here silently distorts every rule and every finding downstream, and it is cheap
to review.

## Phase two: rule proposal, N passes

For each of N passes (default 3), the model receives the document, the segments, and
the **approved** schema, and returns proposals:

```ts
interface ProposedRule {
  readonly quote: string;                              // verbatim, span computed by us
  readonly when: Expr;                                 // over approved vars only
  readonly then: Readonly<Record<string, Literal>>;    // approved decisions only
  readonly claimedClause: string;                      // advisory; never trusted
}
```

Passes are independent: no pass sees another's output, or agreement would measure
suggestibility rather than consistency.

### Grounding

For each proposal, in order:

1. Locate `quote` verbatim in the document. Not found → reject (R1.2).
2. More than one occurrence → resolve by which segment the `claimedClause` points at;
   still ambiguous → reject rather than guess (R1.3).
3. Compute the span ourselves. A model-supplied span is never accepted (R1.4).
4. Check every atom against the approved schema: undeclared variable or out-of-domain
   literal → reject.

Rejections are collected and reported, not silently dropped. A high rejection rate is
diagnostic — it usually means the schema is wrong, which is actionable.

### Scoring by exact agreement

Each surviving proposal is keyed by the canonical serialization of
`{ when, then, quote }` — deliberately excluding the id, which does not exist yet, and
the confidence fields, which are outputs rather than inputs. Canonical serialization is
already byte-stable, so agreement is an exact comparison and not a fuzzy one.

```
confidence   = passes producing this exact key / N
needsReview  = confidence < 1
```

Variants that disagree are all retained (R2.5). A clause the passes modelled three
different ways yields three proposals at confidence 1/3 each, all flagged — which is
exactly the signal a reviewer needs, and far more useful than a majority vote that
hides the disagreement.

With `N = 1` everything is flagged (R2.6): one sample is not evidence of consistency,
and pretending otherwise would be the kind of quiet overclaim the product steering
forbids.

### Deterministic ids

After grouping, ids are assigned from the containing segment's label, lowercased and
punctuation-stripped, with a numeric suffix on collision: `reg30-4`, `reg30-4-2`.
Sorting proposals by span before assignment makes ids a pure function of the document
and the proposal set.

## Precedence

Proposed only when the model supplies verbatim overriding language, and always routed
to human approval regardless of confidence (R5.2). `validateModel` already rejects a
precedence entry whose quote does not match the source, so an ungrounded proposal
cannot survive even if the approval gate were bypassed.

Where the analyzer later finds a collision with no precedence, the coverage report
notes it as unresolved (R5.3). That is a genuinely useful prompt for a human: it points
at the exact place where the document is silent about its own priorities.

## The approval store

Kept beside the model, never inside it:

```
examples/my-policy/
  my-policy.loophole.json
  my-policy.approvals.json
```

```ts
interface ApprovalRecord {
  readonly ruleHash: string;      // sha256 of canonical { when, then, quote }
  readonly documentHash: string;  // sha256 of the source document text
  readonly decision: 'accept' | 'reject' | 'acceptWithEdit';
  readonly reason?: string;       // required for reject and acceptWithEdit
  readonly recordedAt: string;    // ISO 8601
}
```

The composite key of rule hash **and** document hash is the important part (R4.5). If
the source document is amended, every approval against it is invalidated
automatically — no stale sign-off can survive a policy revision. Getting this wrong
would produce the worst possible failure: a model that looks reviewed but was approved
against text that no longer exists.

A model is *approved* when every rule in it has an `accept` or `acceptWithEdit` record
matching both hashes. Anything else is unapproved, and the analysis report says so
prominently (R4.7).

Storing approvals outside the model keeps the model byte-stable and free of
timestamps, which is what lets committed example models be compared by hash in tests.

## Provider abstraction

One narrow interface, so the pipeline is testable without a network:

```ts
interface CompletionProvider {
  readonly name: string;
  complete(prompt: string, schema: JsonSchema): Promise<{
    readonly json: unknown;
    readonly tokensIn?: number;
    readonly tokensOut?: number;
  }>;
}
```

Tests use a replay provider backed by committed fixture responses, so the entire
extraction pipeline — grounding, scoring, coverage, approval — is covered by tests that
make no network calls and need no API key. Only a thin adapter per real provider sits
outside that coverage.

Rate limits are retried with exponential backoff, printing that it is waiting rather
than appearing to hang (R8.3).

## Transparency and cost

Before any transmission the CLI prints the document name, its character count, the
number of passes, and the provider, then waits for confirmation unless `--yes` was
given — in which case the statement still prints (R7.1, R7.2). With no API key
configured, extraction fails with a message that distinguishes it from analysis, which
needs none (R7.4).

## Rejected alternatives

**One-shot extraction of schema and rules together.** Fewer calls, but the model
invents variables while writing rules, so nothing can be validated against a closed
vocabulary and a reviewer has to hold the whole model in their head at once.

**Majority vote across passes.** Produces a single clean model and hides exactly the
disagreement a reviewer most needs to see. Retaining variants is noisier and more
honest.

**Asking the model to self-assess confidence.** Stated confidence measures fluency, not
correctness. Agreement across independent passes is a behavioural signal and costs one
exact string comparison.

**Approval state inside the `PolicyModel`.** Convenient, but it breaks byte-stability,
puts timestamps in a structure that should be a pure description of a policy, and
conflates "what the policy says" with "who signed off".

**Trusting model-supplied spans.** Saves a string search. Also makes the one mechanical
guarantee the product rests on unverifiable.
