# Submission answers

Copy each block into the matching field. All facts verified against the repo.

---

## Project description

Loophole compiles a written policy into a formal decision model and exhaustively proves where its
clauses contradict each other or leave a decision unanswered — reporting each defect as a concrete
scenario with the conflicting clauses quoted verbatim, so anyone can verify it by reading.

It doesn't say a clause "seems ambiguous". It says: *a faulty sale item returned on day 20 is accepted
by clause 4.1 and refused by clause 3.2, and the policy never says which governs.*

Findings are proofs, not guesses: search is exhaustive, every quotation is verified against the source
text at character level, and every finding is re-derived by a separate verifier before it prints.

Validated on real law. In UK Consumer Contracts Regulations 2013 reg. 30 it found three genuine
contradictions — paragraph (4) measures a cancellation deadline from the **last** delivery, paragraph
(6) from the **first**, with nothing stating which wins. Against reg. 34, which says "subject to
paragraph (10)", it correctly reports the collision as *resolved*.

---

## What problem does the project solve?

Policies that make decisions — refund terms, SLAs, eligibility rules — are written in prose and
reviewed by reading. Reading doesn't scale: a dozen conditions produce thousands of scenarios and a
reviewer checks a handful.

So contradictions ship, and get discovered by the customer who falls into the gap. The same goes for
silence: a clause granting a right "within 30 days" says nothing about day 31, which is invisible on
the page and expensive in practice.

Loophole makes both machine-checkable.

---

## Key features

- **Exhaustive contradiction detection** — completeness is proven, and every report states whether the
  search was exhaustive.
- **Gap detection per decision field** — finds scenarios where no clause answers a specific decision.
- **Minimal counterexamples** — irrelevant conditions omitted, ranges collapsed ("day 31 to 45").
- **Verbatim quotation, verified** at character level against the source document.
- **Source-backed precedence, never inferred** — a wrongly assumed override would silently hide a real
  defect.
- **Independent re-verification** of every finding, by code separate from the search.
- **Deterministic and offline** — byte-identical output, zero runtime dependencies, no API key.
- **CI-ready exit codes** — 0 clean, 1 defects found, 2 bad input, 3 internal error. A collision the
  policy itself resolves is not a defect, so a well-drafted document passes the gate.
- **Clause coverage**, so an exhaustive search of a partial model is never mistaken for one of the
  whole policy.
- **Extraction from prose** (optional, your own key) — every rule must be grounded in verbatim text or
  it's rejected; confidence comes from agreement across independent passes; a human approves each rule.

---

## Target users

Legal operations and policy owners who maintain refund terms, SLAs and eligibility rules, and today
can only check consistency by reading again. Engineering teams encoding those policies into code.
Compliance functions needing evidence that published terms are internally consistent.

Most directly: e-commerce returns, subscription and SaaS terms, insurance conditions, and consumer
financial products — anywhere prose makes decisions with money attached.

---

## Project type

**CLI tool.** Under the hood: a finite-domain rule DSL and a bounded model checker with
prime-implicant counterexample minimization, plus an optional LLM-backed extraction front end.

---

## Public repository URL

https://github.com/Marvy247/Looper

---

## Live demo, deployed app, or test build URL

https://github.com/Marvy247/Looper

No hosted service by design — Loophole is a local CLI with zero runtime dependencies that makes no
network calls, so the repository is the test build. Verified: a fresh clone to demo output takes
**11 seconds**, with no account, key, or configuration.

```bash
git clone https://github.com/Marvy247/Looper.git
cd Looper && npm install && npm run build && npm run demo
```

`npm run demo` prints three genuine contradictions in real UK legislation, clauses quoted. The
clearest demonstration is the before/after pair — a retailer policy, then the same policy amended:

```bash
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns.loophole.json          # 5 contradictions + a gap, exit 1
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns-amended.loophole.json  # 5 resolved overlaps, exit 0
node dist/src/cli/main.js check examples/uk-consumer-refunds/ccr-reg-34.loophole.json              # well-drafted law, exit 0
```

---

## Demo video URL

`<PASTE YOUTUBE LINK>`

Check it plays in a private window without signing in — the rules require access without a request.

---

## Setup and testing notes

Covered in the README. Requires **Node 20+** and nothing else.

```bash
npm install && npm run build
npm run verify     # typecheck, build, 423 tests across 23 files
```

Everything runs offline; no credentials needed, including for extraction (driven by committed replay
fixtures).

Worth a look if assessing rigour: `tests/architecture.test.ts` (fails the build if the analyzer
touches I/O, the network, or an LLM SDK — with self-checks, because two earlier versions of this guard
passed while checking almost nothing), `tests/analyzer.test.ts` (property-based soundness),
`tests/extraction-go-nogo.test.ts` (an unapproved override never suppresses a contradiction).

`npm run build:fixtures` reproduces the committed models from source text; output is byte-stable, so a
clean tree means nothing changed.

Limitations are listed honestly in the README: extraction's accuracy with a live model is unmeasured,
the IR is finite-domain by design, and findings are structural — not legal advice.

---

## Test credentials

**None required.** No authentication, no accounts, no server. Every example and all 423 tests run
offline.

Extraction optionally uses your own OpenAI-compatible endpoint via `LOOPHOLE_API_KEY`, but judges
don't need one — the bundled `replay` provider exercises the identical pipeline offline, and it's what
every test uses.

No production credentials anywhere in the repository.
