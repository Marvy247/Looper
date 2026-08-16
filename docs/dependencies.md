# Dependency decisions

Loophole has **zero runtime dependencies**. Everything below is development
tooling only, and none of it is executed by the CLI or the analyzer.

| Package | Version | Why it earns its place |
|---|---|---|
| `typescript` | 5.9.3 | Strict typing is load-bearing here: the IR is a contract between a fuzzy layer and an exact one, and the compiler is what enforces it. Pinned to 5.x rather than 7.x to avoid churn during the build window. |
| `vitest` | 3.2.7 | Test runner. Chosen over Jest for native ESM and TypeScript support with no transform configuration. |
| `fast-check` | 4.9.0 | Property-based testing. Required, not optional: the soundness claims for the evaluator and the counterexample minimizer are universally quantified statements, and example-based tests cannot express them. |
| `@types/node` | 22.20.1 | Node type definitions. |

Versions are pinned exactly (no `^` or `~`) so that a judge cloning the
repository builds the same tree we tested.

## Known advisory: `nanoid` (dev-only, unfixable here)

`npm audit` reports one high-severity advisory:

```
nanoid  <3.3.18
nanoid: custom generators can loop indefinitely when size is zero
vitest -> vite -> postcss -> nanoid
```

Assessment and decision:

- **Not in the shipped product.** `npm audit --omit=dev` reports **0
  vulnerabilities**. `nanoid` reaches the tree only through the test runner's
  bundler, four levels deep.
- **Not reachable by our code.** Loophole never imports `nanoid` and never calls a
  custom ID generator. The vulnerable path is `postcss`'s source-map ID
  generation during test transformation.
- **Not fixable at the time of writing.** The advisory requires `nanoid >= 3.3.18`.
  The newest published `nanoid` in the 3.x line is 3.3.16, and `postcss@8.5.24`
  (itself the newest available) constrains `nanoid` to `^3.3.11`. `nanoid@6` is
  ESM-only and incompatible with `postcss`.

We deliberately did **not** force an `overrides` entry to silence the audit,
because pinning `nanoid@6` under `postcss` would break the test runner to
suppress a warning about code we do not ship. The honest position is to record
the advisory, state why it does not affect the product, and re-check when
`postcss` relaxes its range.

Verified with:

```
npm audit --omit=dev     # found 0 vulnerabilities
npm ls nanoid            # vitest > vite > postcss > nanoid@3.3.16
```
