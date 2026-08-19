# Demo script — 3 minutes

Word-for-word narration with verified commands. Every command was run and produces the output
described; timings are measured.

**Narration: ~440 words.** At 150 wpm that is ~2:55. Don't rush — the reveals need a beat of silence.

---

## Before recording

```bash
npm install && npm run build && npm link
```

`npm link` puts `loophole` on PATH so commands read cleanly on screen. Terminal at 16–18pt minimum.
Clear scrollback between commands.

Prepare a tampered copy for the 2:00 beat:

```bash
cp examples/retailer-returns/northwind-returns.loophole.json /tmp/tampered.json
sed -i 's/2.2 Refunds are issued to the original payment method./2.2 Refunds are issued to store credit only./' /tmp/tampered.json
```

---

## 0:00 – 0:20 · The problem  (50 words)

**Screen:** `examples/retailer-returns/source/northwind-returns-policy.txt`, scrolled once slowly.

> "A returns policy. Six clauses, written at different times, each one reasonable. Two of them
> contradict each other, and reading it won't tell you — three conditions produce three hundred and
> sixty possible situations, and you'll check four."

---

## 0:20 – 1:00 · A finding you can check yourself  (105 words)

```bash
loophole check examples/retailer-returns/northwind-returns.loophole.json | head -20
```

*Two seconds of silence on the output.*

> "Five contradictions. Clause 2.2 refunds to the original payment method. Clause 5.1 gives store
> credit for gifts. Both apply to every gift purchase — a quarter of all situations — and the policy
> never says which wins.
>
> It gives you the exact scenario and both clauses word for word. You don't trust the tool. You check
> it by reading."

```bash
loophole check examples/retailer-returns/northwind-returns.loophole.json | sed -n '/^GAPS/,/Affects/p'
```

> "And this one is a silence. After day 30, nothing in the policy says whether a return is accepted
> at all. Clause 2.1 grants the right up to day 30 and just stops."

---

## 1:00 – 1:35 · Fix the policy, and the tool agrees  (95 words)

**This is the beat that matters.** Show the amended source file briefly — the added
"Notwithstanding clause 2.1" and the new clause 2.4 — then:

```bash
loophole check examples/retailer-returns/northwind-returns-amended.loophole.json | head -12
echo "exit code: $?"
```

> "Here's the same policy after an author fixes it. Clause 4.1 now says 'notwithstanding clauses 3.2
> and 6.1'. A new clause closes the thirty-day silence.
>
> Five contradictions became five *resolved overlaps*. The clauses still collide — the policy now says
> which one governs, so none of them are defects. And the exit code flips from one to zero: this
> policy passes CI. Loophole rewards a fix, it doesn't just complain."

---

## 1:35 – 2:00 · It works on text nobody wrote for us  (75 words)

```bash
loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json \
  | sed -n '/2\. Clauses 30(4) and 30(6)/,/Affects/p'
```

> "Same engine, real law — the UK Consumer Contracts Regulations. Paragraph 4 measures a cancellation
> deadline from the **last** delivery. Paragraph 6 measures it from the **first**. A subscription
> ordered in one go, arriving over several days, satisfies both. Nothing says which governs.
>
> I didn't plant that. It's in the statute."

---

## 2:00 – 2:20 · Why you can trust the quotes  (60 words)

```bash
loophole check /tmp/tampered.json
```

*Seven loud validation errors, exit 2.*

> "I changed one word of one quoted clause in that model. Every quote is checked against the source
> document at character level, so the whole thing refuses to load. A report can quote a policy
> because it's mechanically impossible to quote it wrongly."

---

## 2:20 – 2:45 · How Kiro was used  (75 words)

**Screen:** `.kiro/` tree, then `.kiro/specs/contradiction-search/tasks.md` scrolled to a deviation
note.

> "Built spec-first with Kiro. Three specs — requirements, design, tasks — written before the code.
>
> What's interesting is what they record. Every place the design was wrong is written down. The
> counterexample minimizer was redesigned when the first real run produced ten near-identical
> findings instead of one. Gap detection had its definition changed when a fixture proved the original
> unsound."

**Screen:** `.kiro/agents/loophole.json`, highlight `hooks`.

> "A project agent typechecks every edit and runs the suite on every response."

---

## 2:45 – 3:00 · Close  (55 words)

```bash
npm test
```

> "Four hundred and twenty-three tests. Every finding is re-derived by a verifier written separately
> from the search before it prints. Zero runtime dependencies, no API key, fully offline. Extraction
> from prose works with your own key — every rule grounded in verbatim text or rejected. A reviewed
> draft, never an answer."

---

## Notes

**The 1:00 beat is the strongest thing in the demo.** It's the only before/after, it's countable on
screen (five contradictions → five resolved overlaps), and the exit code flipping from 1 to 0 is the
one genuinely *perceptual* moment. If you cut anything, don't cut this.

**The tamper beat at 2:00 is second strongest** for the same reason: working report → seven loud
refusals from one keystroke.

**Say the Kiro section out loud.** Demonstrating Kiro usage is a submission requirement and the
easiest place to lose marks.

**Don't oversell extraction.** "A reviewed draft, never an answer" matches the README and
`docs/extraction-log.md`. A judge who finds the video claiming more will discount both.

**If you overrun**, cut the reg 30 beat at 1:35 to a single sentence — but keep it, because it's the
proof the findings aren't manufactured.

**Three things must be legible:** the quoted clauses, the scenario conditions, and the exit codes.

## Upload

Unlisted YouTube is fine. Confirm the link plays in a private window without signing in.
