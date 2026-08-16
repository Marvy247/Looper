# Extraction log — CCR 2013 reg. 34

The go/no-go for extraction, run the same way the search engine was validated: against a
**hand-authored control** built from the same text, because comparing an extracted model to a
careful human's model is the only way to distinguish "the extractor works" from "the extractor
produced something plausible".

Reproduce with:

```
npm run build
node dist/tools/build-fixture-reg34.js    # the control
node dist/tools/compare-reg34.js          # extraction vs control
```

## What this validates, and what it does not

Stated first, because it bounds everything below.

The replay fixture is **hand-written**, not captured from a language model. So this exercise
measures Loophole's *defences* — grounding, scoring, coverage, the approval gate — and says
nothing about any provider's accuracy. The fixture is deliberately seeded with the failure
modes models actually exhibit, and the question being asked is whether each one is caught.

**Extraction quality with a real model is unmeasured.** A working adapter for any
OpenAI-compatible endpoint now ships, and the full pipeline is tested end to end over HTTP against
a stand-in server — so the *wiring* is verified. What remains unverified is how well a given model
reads a given policy, because every test drives the pipeline through hand-written responses. That
is recorded in the README's limitations section rather than glossed over.

## Why reg. 34

Reg. 30 has paragraphs that collide with nothing resolving them. Reg. 34(1) says "subject to
paragraph (10)" — genuine, quotable overriding language. A tool that cannot tell a well-drafted
provision from a defective one is useless, so the second fixture had to be the opposite kind of
document.

The hand-authored control confirms the distinction:

```
Scenario space: 32 assignments
Rule pairs: 21 total, 3 searched, 1 resolved by precedence
Findings: 1
  RESOLVED OVERLAP on "goodsRefund" (reg34-1 vs reg34-9) — 4 of 32 scenarios
```

Zero contradictions, zero gaps. Paragraphs (1) and (9) do collide — a full refund versus a
refund reduced by diminished value — and the document itself says which wins. Loophole reports
that as resolved, not as a defect.

## Result 1 — every seeded failure was caught

Five bad proposals, five rejections, each with an accurate reason:

| Seeded failure | Outcome |
|---|---|
| Em-dash normalised to a hyphen in the (5) quote | `quoteNotFound` |
| Fluent paraphrase, nowhere in the document | `quoteNotFound` |
| Extra space inside the (8) quote | `quoteNotFound` |
| Invented outcome value `deliveryRefund: "partial"` | `invalidRule` — not in domain |
| Quote appearing in both (2) and (3), claiming clause 34(9) | `quoteAmbiguous` |

The em-dash case is the one worth dwelling on. It is the most common quoting failure in
practice, the resulting rule was **semantically correct**, and it was still rejected. That is
the intended trade: a rule that cannot be traced to exact source text is worth less than the
silence in its place, because the report's credibility rests on every quotation being real.

## Result 2 — the approval gate prevented a suppressed contradiction

This is the finding that matters most, and it emerged from the run rather than being designed
into the fixture.

| | Control | Extracted |
|---|---|---|
| Precedence in model | 1 | **0** (proposed, awaiting approval) |
| Finding on `goodsRefund` | resolved overlap | **contradiction** |

Both models contain the same collision between (1) and (9). The control asserts the override,
so the collision is reported as resolved. The extracted model holds the override *pending
approval*, so the same collision is reported as a contradiction.

That difference is the whole design working. An unapproved override does not silently suppress
a real collision; the tool errs toward reporting it. The failure mode this avoids — a wrongly
asserted override making a genuine defect disappear from the report — is the one failure that
would be invisible to the person relying on the output.

The proposal itself grounded correctly, quoting "subject to paragraph (10)" from the document,
and was recorded with the number of passes that produced it. It is simply not applied until a
human says so.

## Result 3 — 6 of 7 control rules reproduced, with honest confidence

```
reproduced (6/7):
  + 34(1) -> goodsRefund=full
  + 34(2) -> deliveryRefund=full
  + 34(3) -> deliveryRefund=cappedAtCheapest
  + 34(5) -> deadlineRunsFrom=goodsBackOrEvidenceOfReturn
  + 34(8) -> feeOnRefund=prohibited
  + 34(9) -> goodsRefund=reducedByDiminishedValue

missed (1):
  - 34(6) -> deadlineRunsFrom=informedOfDecision
```

Confidence tracked pass agreement exactly: three rules at 100% (proposed identically in all
three passes), three at 67% and flagged for review (proposed in two).

The miss is honest but not a defence failure: the fixture never proposes 34(6), the "Otherwise"
catch-all. It was omitted precisely because catch-all clauses are a realistic thing to miss,
and the consequence is instructive — see the limitation below.

Nothing was invented. No extracted rule falls outside the control, so the extractor produced a
subset of the correct model rather than a plausible-looking superset.

## A real defect this exposed — since fixed

The missing 34(6) leaves `deadlineRunsFrom` unassigned whenever the contract is not a sales
contract or the trader offered collection — and **Loophole did not report a gap**.

The reason was the original definition: a gap was an assignment where *no rule fired at all*.
Paragraphs (1) and (8) are unconditional duties, so some rule always fired, and the unanswered
decision field went unnoticed.

That definition was unsound as a completeness check. A gap is now **per decision field**: a
scenario in which no rule *that assigns that field* fires. Under the new definition the missing
34(6) is caught immediately, and the report names the decision that has no answer:

```
gap on "deadlineRunsFrom"  —  the trader offered to collect the goods: yes
gap on "deadlineRunsFrom"  —  the kind of contract: other
```

Two regions rather than one, because the missing clause's condition was "Otherwise", whose
negation is not expressible as a single conjunction. Worth noting how far the minimizer
generalises the first: once the trader offered collection, the contract type is irrelevant.

This changed a requirement (contradiction-search R1.3) rather than an implementation detail, so
the requirement was amended and the reasoning recorded there too. The hand-authored control, which
does model 34(6), still reports no gaps — the fix does not manufacture gaps in a complete policy.

Coverage flagged 34(6) independently, which is why both signals are kept.

## Coverage

Extraction modelled 6 of 17 clauses; the control modelled 7. Both leave the same procedural and
definitional paragraphs unmodelled — (4) timing, (7) means of payment, (10)–(13) mechanics and
interpretation — which is correct: those assign no outcome.

Coverage flagged 34(6) as unmodelled in the extracted run. That signal was available and
correct even though gap detection missed the same fact, which is a reasonable argument for
keeping both.

## Decision (task 11.4)

**Go. Extraction is wired, tested, and deliberately conservative; its accuracy with a live model
remains unmeasured.**

The defences work: every seeded failure was caught, nothing was invented, confidence reflected
real agreement, the emitted model validated and analysed cleanly, and the approval gate stopped
an unapproved override from suppressing a genuine contradiction.

A working adapter for any OpenAI-compatible endpoint ships, and
`tests/extract-http-e2e.test.ts` drives the whole chain — CLI flags, key handling, HTTP, parsing,
grounding, scoring, assembly — against a local stand-in server. So extraction is genuinely usable
with your own key and your own policy.

What is still not established is how well a given model reads a given document, because no test
here can measure that. The honest position is the one the README takes: analysis is exact and runs
offline with no key; extraction produces a reviewed first draft, never an answer.
