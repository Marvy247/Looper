# Product Steering — Loophole

## What this is

Loophole compiles a written policy document into a formal decision model, then
exhaustively searches that model to **prove** where the policy contradicts
itself or fails to specify an answer.

It does not report that a clause "seems ambiguous." It emits a concrete,
human-checkable scenario:

> EU customer, item arrived damaged, day 31 of a 30-day window, paid by store
> credit → Clause 4 grants a refund, Clause 9 denies it.

...alongside both quoted clauses, so a non-expert can verify the finding against
the source text in seconds.

## Who it is for

- Legal ops / policy owners who maintain refund, SLA, warranty, or eligibility terms.
- Engineering teams who must implement those terms correctly.
- Compliance functions who need evidence that published terms are internally consistent.

## The vertical we are excellent at

**E-commerce refund and returns policies.** One vertical, done properly, beats
generic coverage of all policy types. Every example, test fixture, and default
in the product assumes this domain.

## Non-negotiable product principles

1. **Self-verifying output.** Every finding ships with the source clauses quoted
   and a concrete scenario. A reader must be able to confirm the finding without
   trusting Loophole. This is the product's core credibility mechanism.

2. **The solver is deterministic; only extraction is fuzzy.** The LLM's sole job
   is prose → rule IR. Every extracted rule is displayed next to the sentence it
   came from and is human-editable. All analysis downstream of the IR is exact.

3. **Never overclaim.** If the search space was truncated, say so and report the
   fraction explored. If extraction confidence is low for a clause, surface it as
   "needs review," not as a finding.

4. **Runs offline, free.** Compiled models for all bundled examples are committed
   to the repository. The solver and the CLI must work end to end with no API key
   and no network access. LLM extraction is an enhancement.

5. **Graceful failure.** Pointed at a document it cannot parse, Loophole reports
   what it could and could not extract. It never fabricates rules to fill gaps.

## What we are deliberately not building

- A general legal reasoning engine or anything resembling legal advice.
- A full SMT/first-order solver. The IR is intentionally finite-domain.
- Multi-jurisdiction conflict-of-laws analysis.
- Policy authoring or drafting features.
- **A web dashboard.** Considered and dropped. A report is read once and acted on, and the
  terminal renderer already presents the scenario, the quoted clauses, and the completeness
  statement — which is the whole content. Building a UI would have consumed the time that went
  into the second statutory fixture and the per-decision-field gap fix, both of which improved
  what the tool actually finds. The CLI emits a machine-readable report via `--json`, so a UI
  remains possible without changing the engine.

## Definition of done for the hackathon

A judge clones the repo, runs one install command and one CLI command with no
API key, and watches Loophole find a real contradiction in a bundled real-world
policy — with the conflicting clauses quoted verbatim beside the scenario, so the
finding can be checked by reading rather than by trusting the tool.

## Stretch goal (build only after the above is solid)

Extract the decision logic from source code that implements the policy, then
differentially check the two models to find the scenario where the code and the
published terms give different answers.
