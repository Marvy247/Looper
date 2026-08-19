# Loophole

**Prove where a written policy contradicts itself — or says nothing at all.**

Loophole compiles policy text into a finite-domain decision model, then exhaustively
searches that model for scenarios where two clauses demand different answers, or
where no clause answers at all. It does not report that a clause "seems ambiguous".
It hands you a concrete scenario and both clauses, verbatim:

```
CONTRADICTIONS (3)

  1. Clauses 30(4) and 30(6) disagree on the event the 14-day cancellation period is measured from.

     When all of the following hold:
       - the kind of contract: sales
       - regulation 31 (extended period) applies: no
       - multiple goods ordered in one order, some delivered on different days: yes
       - regular delivery of goods during a defined period of more than one day: yes

     30(4) says periodRunsFrom = lastGoodsPossession
       "(4) If the contract is a sales contract under which multiple goods are ordered by the consumer in one order but some are..."

     30(6) says periodRunsFrom = firstGoodsPossession
       "(6) If the contract is a sales contract for regular delivery of goods during a defined period of more than one day, the..."

     Affects 2 of 48 scenarios (4.2%).
```

That is real output from real legislation. See [the findings log](docs/findings-log.md).

## The problem

Policies that make decisions — refund terms, SLAs, eligibility rules, warranty
conditions — are written in prose, reviewed by reading, and implemented in code.
Reading does not scale to the combinatorics. A policy with a dozen relevant
conditions has thousands of possible scenarios, and a human reviewer checks a
handful of them.

So contradictions ship. They surface later as disputes, chargebacks, inconsistent
decisions between staff, and regulatory findings. Nobody discovers them by reading
the document again; they get discovered by the customer who fell into the gap.

## The solution

Treat a policy as a decision system and verify it like one.

Each clause becomes a rule: a condition over a finite scenario space, and the
outcome it demands. Then search the space exhaustively.

- **Contradiction** — two clauses both apply and demand different outcomes, and
  nothing in the policy says which wins.
- **Gap** — no clause assigns a value to some decision field, so the policy has no
  answer for it in that scenario.
- **Resolved overlap** — clauses collide, but the policy's own overriding language
  settles it. Reported, but not as a defect.

Three properties make the output trustworthy:

**Findings are proofs, not guesses.** Search is exhaustive over each rule pair's
relevant variables, so when Loophole reports no further contradictions, that absence
is proven. When a search *is* truncated, the report says so and never claims
otherwise.

**Findings are self-verifiable.** Every finding carries the scenario in plain
language and both clauses verbatim. The validator checks each quotation against the
source document at its recorded character span, so a report quotes the policy's own
words rather than a paraphrase. You confirm a finding by reading, in seconds.

**Findings are independently re-checked.** A verifier written separately from the
search engine re-derives every finding from the model before anything prints. A
failure there is reported as a bug in Loophole, never as a finding about your policy.

## Key features

- Exhaustive contradiction detection with completeness stated explicitly in every report
- Gap detection **per decision field** — a scenario where no clause answers a particular
  decision, merged into regions so one defect reads as one finding
- Minimal counterexamples: irrelevant conditions omitted, ranges collapsed (`day 31 to 40`)
- Source-backed precedence — Loophole never invents which clause wins
- Verbatim quotation verified against the source text at character level
- Clause coverage reported beside search completeness, so an exhaustive search of a partial
  model is never mistaken for an exhaustive search of the policy
- Deterministic: identical input produces byte-identical output, including ordering
- Zero runtime dependencies; analysis runs fully offline with no API key
- CLI exit codes designed as a CI gate
- **Extraction:** compile prose into a model, where every rule must be
  grounded in verbatim source text, confidence comes from agreement across independent
  passes, and a human approves each rule before it is relied on

## Setup

Requires **Node 20 or newer**. Analysis needs no API key, no accounts, and no network.

```bash
git clone <repository-url>
cd loophole
npm install
npm run build
```

## Usage

Analyze the bundled real-world example:

```bash
npm run demo
```

Four examples ship. Start with the pair that shows the workflow:

```bash
# A retailer's returns page: five contradictions and a gap. Exits 1.
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns.loophole.json

# The same policy, amended: five resolved overlaps, no defects. Exits 0.
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns-amended.loophole.json

# Three genuine contradictions in real legislation
node dist/src/cli/main.js check examples/uk-consumer-refunds/ccr-reg-30.loophole.json

# A well-drafted provision: one collision, resolved by the document's own override
node dist/src/cli/main.js check examples/uk-consumer-refunds/ccr-reg-34.loophole.json
```

The first pair is the workflow: find the defects, amend the policy, and watch the same collisions
come back as *resolved* because the document now says which clause governs. The exit code flips from
1 to 0. A tool that only complains is a nuisance.

The legislation carries the evidential weight — reg. 30's contradictions are real defects in text
nobody wrote for this project's benefit, and reg. 34 proves the tool distinguishes a sound document
from a defective one rather than flagging everything.

The retailer policy is **fictional and written by us** (see
[NOTICE](examples/retailer-returns/NOTICE.md)) and answers the practical question: what would this
find in an ordinary returns page? Its findings are the ones a customer actually meets — a gift
promised two different refund methods, a faulty sale item both accepted and refused, and complete
silence about returns after day 30.

### Commands

```
loophole check <model.loophole.json>     Analyse a model (default; offline, no key)
loophole extract <document>              Compile a document into a model
loophole approve <model.loophole.json>   Review extracted rules against the source text
```

A bare path means `check`, so the simplest invocation stays the shortest.

| Option | Command | Effect |
|---|---|---|
| `--json` | check | Emit the machine-readable report instead of prose |
| `--full-quotes` | check | Print quoted clauses in full rather than trimmed |
| `--gap-budget <n>` | check | Cap assignments evaluated during gap search |
| `--passes <n>` | extract | Independent extraction passes (default 3) |
| `--provider <name>` | extract | Completion provider (default `replay`) |
| `--fixture <file>` | extract | Fixture file, required by the replay provider |
| `--out <file>` | extract | Where to write the model |
| `--yes` | extract | Skip confirmation; the disclosure is still printed |
| `--status` | approve | Report review status and exit without prompting |
| `-h`, `--help` | any | Usage |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Clean — no contradictions and no gaps. Resolved overlaps are not defects |
| `1` | Findings present, or review incomplete |
| `2` | Bad input (unreadable, unparseable, or failed validation) |
| `3` | Internal error — a finding failed independent re-verification |
| `4` | Declined at the confirmation prompt |

The 0/1 split makes `loophole check model.json` usable directly as a CI check on a policy
repository.

### Extracting from a real provider

`loophole extract` works against any OpenAI-compatible `/chat/completions` endpoint — OpenAI,
Azure, Together, Groq, OpenRouter, vLLM, or a local server:

```bash
export LOOPHOLE_API_KEY=sk-...
node dist/src/cli/main.js extract path/to/your-policy.txt \
  --provider openai --model <model-name> --passes 3 \
  --out your-policy.loophole.json

node dist/src/cli/main.js approve your-policy.loophole.json   # review each rule
node dist/src/cli/main.js check   your-policy.loophole.json   # then analyse
```

`--base-url` defaults to `https://api.openai.com/v1`; `LOOPHOLE_MODEL` and `LOOPHOLE_BASE_URL`
work as alternatives to the flags. No model name is assumed by default, because model names
change and a stale default fails confusingly.

Before transmitting anything the CLI prints the document, its size, the token estimate, the
request count, and the provider, then waits for confirmation unless `--yes`.

### Trying extraction offline

Extraction also runs with no key at all, using the bundled replay provider:

```bash
node dist/src/cli/main.js extract \
  examples/uk-consumer-refunds/source/ccr-2013-reg-34.txt \
  --provider replay --fixture tests/fixtures/replay-ccr-reg-34-adversarial.json \
  --out /tmp/reg34.loophole.json --yes
```

That fixture is deliberately adversarial. It contains an em-dash normalised to a hyphen, a
fluent paraphrase, collapsed whitespace, an invented enum value, and an ambiguous quote with
a misleading clause claim. All five are rejected — including the em-dash case, whose rule was
semantically *correct*. See [docs/extraction-log.md](docs/extraction-log.md).

### Rebuilding the example models from source text

```bash
npm run build:fixtures
```

Re-derives the compiled models from the statutory text in
`examples/uk-consumer-refunds/source/`, re-runs the analysis, and rewrites the committed
`.loophole.json` files. Output is byte-stable, so a clean tree means nothing changed.

## Testing

```bash
npm run verify     # typecheck, build, then the full suite
npm test           # tests only
```

**423 tests across 23 files.** No credentials or fixtures beyond the repository are
required — everything runs offline, including the extraction pipeline.

What the suite covers, beyond the obvious unit tests:

- **Soundness as properties, not examples.** `fast-check` generates policies and
  asserts that every reported contradiction has a real witness, that the pair is
  genuinely unordered by precedence, and that omitted variables provably do not
  matter for *every* value they can take.
- **Determinism.** Shuffling the input rule order must not change a byte of output.
  This test caught a real bug: quotes were ordered by input order while rule ids were
  sorted.
- **Architecture boundaries.** `tests/architecture.test.ts` scans imports and fails
  if the analyzer ever reaches for file I/O, the network, an LLM SDK, or the
  extraction layer, and asserts that provider imports appear nowhere outside
  `src/extraction`. It includes self-checks asserting it found files to scan — which
  caught a path bug that would have made the whole check pass vacuously, and a scanner
  bug that made bare side-effect imports invisible to it.
- **The offline guarantee, executed.** `tests/cli.test.ts` and
  `tests/cli-extract.test.ts` run the built binary with an environment containing no
  API key.
- **Both real fixtures, pinned.** `tests/fixture-uk-refunds.test.ts` asserts the exact
  three contradictions found in reg. 30 plus a model hash;
  `tests/extraction-go-nogo.test.ts` asserts that reg. 34 comes back clean and that an
  unapproved override never suppresses a contradiction.
- **Adversarial extraction.** A committed fixture seeds the failure modes language
  models actually exhibit — normalised em-dashes, paraphrase, collapsed whitespace,
  invented values, ambiguous quotes — and every one must be rejected.

## How Kiro was used

This project was built with Kiro CLI, spec-first. The `.kiro/` directory is the
record, and it is worth reading alongside the code.

### Specs drove the implementation

Three specs in `.kiro/specs/`, each with requirements, design, and tasks:

- **`rule-ir/`** — the finite-domain type system, validation, precedence, serialization
- **`contradiction-search/`** — projected pairwise search, gap search, minimization, verification
- **`extraction/`** — segmentation, grounding, self-consistency scoring, the approval store

Requirements were written as numbered acceptance criteria before any code existed,
and design documents recorded rejected alternatives with reasons. Two decisions in
the IR design came directly from thinking through requirements rather than
discovering problems later: precedence must cite the overriding text (otherwise the
tool invents authority the document never granted), and quotations must be verified
against source spans (otherwise a paraphrase can masquerade as legislation).

### `tasks.md` records what changed and why

The task lists are annotated with every deviation from the design and every addition
made during implementation. That record is deliberate — the interesting engineering
is in what the specs got wrong:

- **The minimizer was redesigned mid-implementation.** Scenarios originally held only
  equalities. The first real run produced *ten* near-identical gap findings for days
  31–40 — exactly the report noise the requirements existed to prevent. Conditions
  now support sets and ranges, and minimization widens each variable to the largest
  set that still holds. Recorded in `contradiction-search/tasks.md`, task 5.
- **Search order was deliberately inverted against the design.** The design checked
  precedence before searching, for speed. That would have allowed reporting a
  resolved overlap between rules that can never co-fire — a claim with no witness
  behind it. Task 3 documents the reversal and its cost.

### Steering files kept invariants stable

`.kiro/steering/product.md` and `tech.md` hold the non-negotiables: the analyzer is
pure, the solver is deterministic, extraction is the only fuzzy step, never
overclaim, run offline. These stayed loaded across sessions, which is what kept the
architecture from eroding one convenient import at a time.

### A custom agent with hooks automated the feedback loop

`.kiro/agents/loophole.json` defines a project agent with three hooks:

| Trigger | Command | Purpose |
|---|---|---|
| `agentSpawn` | node/npm versions, count of open spec tasks | Orientation at session start |
| `postToolUse` on `write` | `npm run typecheck` | Type errors surface on the edit that caused them |
| `stop` | `npm test` | Every response ends with the suite's verdict |

It also constrains `write` to project directories and whitelists only the project's
own npm scripts for `shell`. Because custom agents do not inherit steering files
automatically, the config loads them explicitly via `resources`.

To use it:

```bash
kiro-cli chat --agent loophole
```

### Human direction

The concept, the vertical, and the scoping decisions were human calls — including
the two that shaped the project most: choosing a lawfully republishable source so the
fixture could ship (a named retailer's terms were rejected for lack of licence), and
insisting the go/no-go run against a *real* policy with nothing planted, so the
central claim would be tested rather than assumed.

## Costs, rate limits, and configuration

**Analysis: none.** `loophole check` has zero runtime dependencies, makes no network calls,
requires no API key or account, and needs no configuration. There are no service costs and no
rate limits, because there is no service. This is the path a judge, a CI job, or a reviewer
uses, and it is the whole product as far as the committed examples are concerned.

**Extraction: depends on the provider you supply.** `loophole extract` is the only command
that can reach a network.

- The bundled **`replay`** provider costs nothing and needs no key. Every extraction test and
  the offline example use it.
- The **`openai`** provider works against any OpenAI-compatible `/chat/completions` endpoint and
  requires `LOOPHOLE_API_KEY` plus a `--model`. Whatever that endpoint charges is what extraction
  costs; Loophole adds nothing.
- Cost scales with document size and pass count: one schema request plus N rule passes, each
  sending the full document. The CLI prints the character count, the token estimate, the
  request count, and the provider **before** transmitting anything, and requires confirmation
  unless `--yes` — which still prints the disclosure. Actual token usage is reported afterwards,
  including the schema request.
- Rate limits are retried with exponential backoff, honouring `Retry-After` when the provider
  sends it, and every wait is announced so a pause is never mistaken for a hang.
- Temperature defaults to 0. Self-consistency scoring measures agreement between passes, and a
  nonzero temperature would partly be measuring sampling noise instead.
- Nothing is transmitted except the document text and the extraction instructions.

There is no authentication in the product, so no test credentials are needed.

Development-time tooling (TypeScript, Vitest, fast-check) is free and open source.

## Scope and limitations

Stated plainly, because overclaiming is the failure mode this project is built to
avoid.

- **Extraction works, but its accuracy with a real model is unmeasured.** The pipeline is real
  and tested end to end over HTTP against a stand-in endpoint, and deliberately conservative:
  rules must be grounded in verbatim source text, confidence comes from agreement across
  independent passes, and a human approves each rule before it is relied on. What no test here
  can establish is how *well* a given model reads a given policy — every test drives the pipeline
  through hand-written responses, which validates Loophole's defences rather than a model's
  judgement. Treat extraction as a reviewed first draft, never as an answer. See
  [docs/extraction-log.md](docs/extraction-log.md).
- **Finite domains only.** Booleans, enumerations, bounded integers, and bounded day
  offsets. This is a deliberate design choice, not an oversight: it is what makes
  exhaustive search possible and findings provable. Unbounded arithmetic would
  require an SMT backend and would trade proofs for "whatever the solver managed".
- **One vertical.** Consumer refunds and returns, across two statutory provisions and one
  synthetic retailer policy. Generality beyond returns is unproven.
- **Gap search is budgeted.** Contradiction search is always exhaustive; gap search
  strides deterministically through very large spaces and reports the exact fraction
  examined.
- **Minimality is greedy.** Counterexamples are prime implicants under declaration
  order, not guaranteed minimum-size.
- **Segmentation absorbs trailing text.** Where a paragraph's sentence resumes after its
  sub-items, that text is attributed to the last sub-item. Coverage is advisory, so this
  misfiles a warning rather than affecting a finding.
- **Not legal advice.** Loophole reports structural properties of a model. Statutory
  provisions frequently confer cumulative rights that coexist by design, and a
  reported collision is not a legal opinion.

## Repository layout

```
.kiro/
  agents/loophole.json         project agent: tools, hooks, steering resources
  steering/                    persistent invariants (product, tech)
  specs/                       requirements, design, tasks per feature
src/
  core/ir/                     the finite-domain IR: types, eval, validate, serialize
  core/analyzer/               search, minimization, independent verification
  extraction/                  segmentation, grounding, scoring, approvals, providers
  report/                      pure rendering
  cli/                         check, extract, approve; argument handling and I/O
examples/uk-consumer-refunds/  statutory source text, attribution, two compiled models
examples/retailer-returns/     synthetic retailer policy (original + amended), notice, models
tools/                         fixture builders and the extraction comparison
docs/                          IR reference, both go/no-go logs, dependency decisions
tests/                         423 tests, including committed replay fixtures
```

## Documentation

- [docs/ir.md](docs/ir.md) — the IR reference, semantics, and a worked example
- [docs/findings-log.md](docs/findings-log.md) — the analyzer go/no-go, including our own modelling errors
- [docs/extraction-log.md](docs/extraction-log.md) — the extraction go/no-go, including a design defect it exposed
- [docs/dependencies.md](docs/dependencies.md) — why each dependency exists, and one unfixable dev-only advisory

## Attribution

**Source material.** `examples/uk-consumer-refunds/source/` contains verbatim
extracts of UK legislation — the Consumer Contracts (Information, Cancellation and
Additional Charges) Regulations 2013 and the Consumer Rights Act 2015 — retrieved
from [legislation.gov.uk](https://www.legislation.gov.uk/).

> Contains public sector information licensed under the
> [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

Full provenance, retrieval method, and processing notes:
[examples/uk-consumer-refunds/ATTRIBUTION.md](examples/uk-consumer-refunds/ATTRIBUTION.md).

**Development dependencies.** [TypeScript](https://www.typescriptlang.org/) (Apache-2.0),
[Vitest](https://vitest.dev/) (MIT), [fast-check](https://fast-check.dev/) (MIT),
[@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) (MIT). No runtime
dependencies.
