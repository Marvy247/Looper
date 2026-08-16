# Requirements — Extraction

## Introduction

Extraction turns policy prose into a Rule IR model. It is the only fuzzy component
in Loophole, and it sits strictly outside the analyzer.

The governing principle is that **extraction proposes; it never decides**. A proposed
rule is not trusted because a language model produced it. It is trusted because it is
mechanically anchored to verbatim source text, because repeated extraction agrees on
it, and because a human approved it. Every one of those three is checkable without
reference to the model that generated the rule.

The failure this component must not permit is a confident finding derived from a rule
the policy does not actually contain. One such finding destroys the credibility of
every other finding in the report.

## Requirements

### R1 — Grounding: no rule without verbatim text

**User story:** As a reviewer, I need certainty that every extracted rule corresponds
to words actually in the document, so a report cannot cite language the policy never
used.

**Acceptance criteria:**

1. WHEN the extractor proposes a rule THEN it SHALL supply a `SourceRef` whose
   `quote` appears verbatim in the source document.
2. WHEN a proposed quote cannot be located verbatim in the document THEN the proposal
   SHALL be rejected, and the rejection SHALL be reported with the offending text.
3. WHEN a proposed quote appears more than once in the document THEN the extractor
   SHALL resolve the span by clause locality, and IF locality is ambiguous THEN the
   proposal SHALL be rejected as ambiguous rather than assigned to an arbitrary
   occurrence.
4. THE extractor SHALL compute `span` itself by locating the quote, and SHALL NOT
   accept a span supplied by the language model.
5. WHEN extraction completes THEN every rule in the emitted model SHALL pass
   `validateModel` without modification.

### R2 — Self-consistency as a confidence signal

**User story:** As a reviewer, I need to know which clauses the extractor is
genuinely sure about, so my attention goes where it is needed.

**Acceptance criteria:**

1. WHEN extracting a document THEN the extractor SHALL perform N independent
   extraction passes, where N is configurable and defaults to 3.
2. WHEN comparing passes THEN comparison SHALL use the canonical serialization of
   each proposed rule, so that agreement is an exact byte comparison rather than a
   fuzzy judgement.
3. WHEN a rule is proposed identically in every pass THEN its `confidence` SHALL be
   1 and `needsReview` SHALL be false.
4. WHEN a rule is proposed in some passes but not others, or differs between passes
   THEN `confidence` SHALL be the fraction of passes that produced it exactly, and
   `needsReview` SHALL be true.
5. WHEN passes disagree about a clause THEN all variants SHALL be retained for human
   review, and the extractor SHALL NOT silently pick one.
6. IF N is 1 THEN every rule SHALL be marked `needsReview`, because a single pass
   provides no consistency evidence.

### R3 — Unmodelled-clause detection

**User story:** As a reviewer, I need to be told which parts of the policy were not
modelled, because a missing rule produces a missing finding and nothing looks wrong.

**Acceptance criteria:**

1. WHEN extraction completes THEN the extractor SHALL segment the source document
   into candidate clauses and report every clause that no rule references.
2. WHEN a clause is reported as unmodelled THEN the report SHALL include its label
   and its text.
3. THE unmodelled-clause check SHALL be deterministic and SHALL NOT depend on a
   language model.
4. WHEN a clause is unmodelled THEN this SHALL be reported as a coverage warning, not
   an error, because policies contain clauses that carry no decision logic.
5. WHEN the analysis report is rendered THEN unmodelled coverage SHALL be stated
   alongside search completeness, because an exhaustive search of an incomplete model
   is not an exhaustive search of the policy.

### R4 — Human approval gate

**User story:** As the person accountable for this model, I need to approve each rule
against the text before it is used for analysis.

**Acceptance criteria:**

1. WHEN a model is produced by extraction THEN it SHALL be marked unapproved until a
   human records a decision for every proposed rule.
2. WHEN presenting a rule for approval THEN the interface SHALL show the proposed
   condition and outcome beside the verbatim source sentence it came from.
3. WHEN a human records a decision THEN the decision SHALL be one of: accept, reject,
   or accept-with-edit.
4. WHEN a rule is rejected THEN it SHALL be excluded from the emitted model, and the
   rejection SHALL be recorded with its reason.
5. WHEN approval decisions are stored THEN they SHALL be keyed by a content hash of
   the proposed rule **and** the source document, so that a change to either
   invalidates the approval rather than silently carrying it forward.
6. WHEN a previously approved rule is re-proposed unchanged from an unchanged
   document THEN its approval SHALL carry forward without re-prompting.
7. WHEN an unapproved model is analyzed THEN the report SHALL state prominently that
   the model is unapproved.

### R5 — Precedence is never inferred

**User story:** As a policy owner, I need certainty that the tool has not invented
which of my clauses wins.

**Acceptance criteria:**

1. THE extractor SHALL NOT propose a `Precedence` entry unless it supplies verbatim
   overriding language from the document as its source.
2. WHEN the extractor proposes precedence THEN that proposal SHALL always require
   explicit human approval, regardless of self-consistency score.
3. IF the extractor cannot ground a precedence relation in text THEN it SHALL emit no
   precedence and SHALL note in the coverage report that the collision it observed is
   unresolved.

### R6 — Separation from the analyzer

**User story:** As a judge evaluating this project, I need the deterministic core to
remain deterministic and runnable offline.

**Acceptance criteria:**

1. THE analyzer SHALL NOT import from the extractor, and this SHALL remain enforced
   by the architecture test.
2. WHEN an extracted model is written THEN it SHALL be a plain compiled model,
   indistinguishable in structure from a hand-authored one apart from its confidence
   values and approval record.
3. WHEN a committed example model is analyzed THEN it SHALL require no API key and no
   network access, whether or not it was originally produced by extraction.

### R7 — Transparency about what is sent

**User story:** As someone whose policy may be confidential, I need to know exactly
what leaves my machine before it does.

**Acceptance criteria:**

1. WHEN extraction would transmit document text THEN the CLI SHALL state which
   document, how many characters, and to which provider, and SHALL require
   confirmation before sending.
2. WHEN a `--yes` flag is supplied THEN confirmation SHALL be skipped, but the
   statement of what is being sent SHALL still be printed.
3. THE extractor SHALL NOT transmit anything other than the document text and the
   extraction instructions.
4. WHEN no API key is configured THEN the extractor SHALL fail with a message
   explaining that extraction requires one, and SHALL state that analysis of existing
   models does not.

### R8 — Cost and rate-limit honesty

**User story:** As a user, I need to know what extraction will cost before I run it.

**Acceptance criteria:**

1. BEFORE extracting THEN the CLI SHALL report the number of passes, the approximate
   token count of the document, and that cost scales with both.
2. WHEN extraction completes THEN the CLI SHALL report actual token usage if the
   provider returns it.
3. WHEN a provider rate limit is encountered THEN the extractor SHALL retry with
   exponential backoff, and SHALL report that it is waiting rather than appearing to
   hang.
4. THE README SHALL state extraction costs and rate limits, and SHALL state that they
   apply only to extraction and never to analysis.
