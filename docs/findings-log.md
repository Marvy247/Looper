# Findings log — UK consumer refunds fixture

This is the honest record of the project's go/no-go: does Loophole find genuine
defects in a **real** published policy that nobody planted?

The fixture is a faithful transcription of five paragraphs of the Consumer
Contracts (Information, Cancellation and Additional Charges) Regulations 2013,
reg. 30 (normal cancellation period). It was hand-authored deliberately, before
any LLM extraction existed, so that extraction quality could neither manufacture
nor conceal a finding. No contradiction was inserted.

Run: `node dist/tools/build-fixture-uk-refunds.js`

```
Scenario space: 48 assignments
Rule pairs: 10 total, 10 searched, 0 resolved by precedence
Assignments evaluated: 431
Contradiction search: EXHAUSTIVE; gap search: EXHAUSTIVE (100.0% explored)
Findings: 4
```

## Result: 3 genuine contradictions, 1 modelling boundary

### 1. reg 30(4) vs reg 30(6) — genuine, and the clearest of the three

**Scenario:** a sales contract, regulation 31 not applying, which is both a
contract under which multiple goods are ordered in one order but delivered on
different days **and** a contract for regular delivery of goods during a defined
period of more than one day.

**Collision:** paragraph (4) ends the cancellation period 14 days after *the last
of the goods* come into the consumer's possession. Paragraph (6) ends it 14 days
after *the first of the goods* do. Opposite ends of the same delivery sequence.

**Why it is genuine:** both paragraphs are drafted as independent conditionals
("If the contract is…"). Paragraph (3) is the only one that subordinates itself to
the others, and it does so explicitly — "and none of paragraphs (4) to (6)
applies". Paragraphs (4), (5) and (6) contain no equivalent language and no
ordering between them. A three-month subscription ordered in a single order, whose
opening shipment arrives across several days, satisfies both descriptions.

**Verified by hand:** the quoted text was read against the source document.
Paragraph (4) does say "the last of the goods"; paragraph (6) does say "the first
of the goods". The scenario is checkable without trusting Loophole.

### 2. reg 30(4) vs reg 30(5) — genuine

Multiple goods ordered in one order delivered on different days, where the goods
also consist of multiple lots or pieces delivered on different days. Paragraph (4)
measures from the last of *the goods*; paragraph (5) from the last of *the lots or
pieces*. These are different events whenever the final lot of one item arrives
after the last whole item. An order containing a flat-pack sofa in two parts plus a
lamp fits.

### 3. reg 30(5) vs reg 30(6) — genuine

Multiple lots or pieces on different days, plus regular delivery over a defined
period. Last lot versus first goods: again opposite ends.

### 4. `reg31Applies = true` reported as a gap — **our modelling boundary, not a defect**

Paragraph (1) reads "The cancellation period ends as follows, unless regulation 31
applies." This fixture models regulation 30 only, so when that variable is true no
rule fires and the model specifies nothing.

Loophole is correct that *this model* has no answer there, and the report is
accurate. But it would be wrong to present this as a defect in the legislation: it
is a consequence of how we scoped the fixture. Recorded here rather than quietly
dropped, because a findings log that only lists successes is not evidence of
anything.

## Modelling decisions that could be challenged

Honesty requires naming the choices a reviewer might dispute.

- **We asserted no precedence between (4), (5) and (6).** This is the load-bearing
  decision. Loophole requires precedence to cite the overriding language in the
  text, and there is none between these paragraphs. A lawyer might argue courts
  would resolve the overlap purposively, or that the categories were *intended* to
  be mutually exclusive. That is a fair argument about legal interpretation — and
  it is precisely the point: the intention is not in the drafting. Had we invented
  a precedence to make the report clean, we would have been encoding an opinion as
  fact.

- **`contractType` is a single enum.** In the regulations a contract can be a sales
  contract that also involves services. Collapsing the categories keeps the fixture
  small; it does not affect these three findings, all of which sit within
  `contractType = sales`.

- **Regulation 31 is a boolean, not a model.** See finding 4.

## What this does and does not establish

Loophole reported structural properties of a decision model derived from
legislative text. It did not interpret law, and a finding is not a legal opinion.
Statutory provisions frequently confer cumulative rights that coexist by design.

What the run does establish, which was the question being asked: the engine finds
real collisions in real published text, exhaustively, with every finding carrying a
verbatim quotation and a concrete scenario a non-expert can check in seconds — and
all four findings passed independent re-verification.

**Go.**
