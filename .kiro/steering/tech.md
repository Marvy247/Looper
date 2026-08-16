# Technical Steering — Loophole

## Stack

- **Language:** TypeScript (strict mode, `noUncheckedIndexedAccess` on).
- **Runtime:** Node 20 LTS.
- **CLI:** single entry point, no interactive prompts required for the demo path.
- **Dashboard:** minimal server-rendered or single-page UI. The UI presents
  findings; it contains no analysis logic.
- **Tests:** Vitest. Property-based tests via fast-check for the solver core.
- **Package manager:** npm, lockfile committed.

## Architecture boundaries

```
policy text ──[extractor]──> Rule IR ──[analyzer]──> Findings ──> CLI / dashboard
                (fuzzy)      (typed,      (exact,
                             committed)   deterministic)
```

Three hard rules:

1. **The analyzer must not import the extractor.** It takes IR in, findings out.
   It is pure, synchronous, and has no I/O, no network, and no clock.
2. **The IR is the only contract.** It is a versioned, serializable JSON schema.
   Compiled `.loophole.json` models are committed for every bundled example.
3. **No LLM call anywhere in the analyzer or the CLI's default demo path.**

## Determinism requirements

The analyzer is a pure function of its input IR. Given identical IR it must
produce byte-identical findings, including ordering. Findings are sorted by a
total order defined in the analyzer spec, never by iteration order of a hash map.

## Finite-domain discipline

The IR admits only finite-domain variable types: booleans, enumerations, bounded
integer ranges with an explicit step, and date windows modeled as bounded day
offsets. This is what makes exhaustive search tractable and is why we do not
need an SMT backend. Any proposal to add unbounded types must first explain how
search remains complete.

## Search-space honesty

Before searching, the analyzer computes the exact size of the assignment space.
If it exceeds the configured budget, it searches a deterministic subset and every
report states the fraction explored and that findings are sound but incomplete.
We never silently truncate.

## Code quality bar

- No `any`. Errors are values (`Result`-style) in the analyzer; exceptions only
  at the I/O boundary.
- Every analyzer module has unit tests; the contradiction detector and the
  minimizer additionally have property-based tests.
- Public functions carry doc comments explaining *why*, not restating the
  signature.
- No dependency added without a note in the README explaining why it earns its place.

## Security and privacy

- Policy documents may be confidential. Nothing is transmitted anywhere unless
  the user explicitly opts into LLM extraction, and the CLI states plainly what
  will be sent before sending it.
- No secrets in the repository. `.env.example` only.
