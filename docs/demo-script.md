# Demo script — 3 minutes

Word-for-word narration with verified commands. Every command below was run and produces the
output described; timings are measured, not estimated.

**Total narration: ~430 words.** At a calm 150 wpm that is 2:52, leaving margin. Do not rush —
the reveals need a beat of silence.

---

## Before recording

```bash
npm install
npm run build
npm link          # puts `loophole` on PATH so commands read cleanly on screen
```

Then verify the three commands you will run, so nothing surprises you live:

```bash
loophole check examples/retailer-returns/northwind-returns.loophole.json
loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json
loophole check examples/uk-consumer-refunds/ccr-reg-34.loophole.json
```

Each returns in under a quarter of a second. Exit code is 1 when findings exist, 0 when clean.

**Setup:** terminal font large enough to read at 1080p (16–18pt minimum). Dark or light both fine.
Clear the scrollback before each command. Have the editor open in a second window or workspace for
the Kiro section.

---

## 0:00 – 0:22 · The problem  (55 words)

**Screen:** `examples/retailer-returns/source/northwind-returns-policy.txt` open in the editor.
Scroll slowly through it once.

> "This is a returns policy. Six clauses, written at different times, each of them reasonable.
> Somewhere in here two of them contradict each other — and reading it won't tell you. Three
> conditions produce three hundred and sixty possible situations. You'll check four of them."

---

## 0:22 – 1:10 · The finding anyone can check  (120 words)

**Screen:** terminal.

```bash
loophole check examples/retailer-returns/northwind-returns.loophole.json | head -20
```

*Pause two seconds on the output before speaking.*

> "Five contradictions. Take the first one. Clause 2.2 says refunds go to the original payment
> method. Clause 5.1 says gifts are refunded as store credit. Both apply to every gift purchase —
> that's a quarter of all situations — and the policy never says which one wins.
>
> Notice what it gives you: the exact scenario, and both clauses quoted word for word. You don't
> have to trust the tool. You check it by reading."

```bash
loophole check examples/retailer-returns/northwind-returns.loophole.json | sed -n '/^GAPS/,/Affects/p'
```

> "And this one is a silence. After day 30, for a regular or gift purchase, nothing in the policy
> says whether a return is accepted at all. Clause 2.1 grants the right up to day 30 and just
> stops. That's the ambiguity customers lose to."

---

## 1:10 – 1:48 · It works on text nobody wrote for us  (95 words)

**Screen:** terminal, cleared.

```bash
loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json \
  | sed -n '/2\. Clauses 30(4) and 30(6)/,/Affects/p'
```

> "Same engine, real law — the UK Consumer Contracts Regulations. Three genuine contradictions,
> and this is the clearest.
>
> Paragraph 4 measures the cancellation deadline from the **last** delivery. Paragraph 6 measures
> it from the **first**. A three-month subscription ordered in one go, arriving across several
> days, satisfies both descriptions. Nothing in the regulation says which governs.
>
> I did not plant that. It's in the statute."

---

## 1:48 – 2:08 · It isn't just flagging everything  (60 words)

```bash
loophole check examples/uk-consumer-refunds/ccr-reg-34.loophole.json
```

*This report is 21 lines — it fits the screen whole.*

> "Regulation 34 is the control. Its clauses also collide — a full refund versus a reduced one —
> but the regulation says 'subject to paragraph 10'. So Loophole reports that as resolved. Zero
> contradictions.
>
> A tool that can't tell a sound document from a broken one is worthless. That's the difference."

---

## 2:08 – 2:40 · How Kiro was used  (85 words)

**Screen:** editor. Show the `.kiro/` tree, then open
`.kiro/specs/contradiction-search/tasks.md` and scroll to a task with a `Deviation` note.

> "This was built spec-first with Kiro. Three specs — requirements, design, tasks — written before
> the code.
>
> The interesting part is what they record. Every place the design turned out wrong is written
> down. The counterexample minimizer was redesigned when the first real run produced ten
> near-identical findings instead of one. Gap detection had its definition changed when a fixture
> proved the original was unsound."

**Screen:** open `.kiro/agents/loophole.json`, highlight the `hooks` block.

> "A project agent typechecks on every edit and runs the whole suite on every response."

---

## 2:40 – 3:00 · Close  (75 words)

```bash
npm test
```

*Takes about 5.5 seconds. Let it finish on screen.*

> "Four hundred and sixteen tests. Every finding is independently re-verified before it prints, by
> code written separately from the search that produced it.
>
> Analysis has zero runtime dependencies and runs completely offline — no API key. Extraction from
> prose works with your own key, and every rule it proposes has to be grounded in verbatim source
> text or it's rejected. It gives you a reviewed draft, never an answer."

---

## Notes

**Say the Kiro section out loud.** Demonstrating how Kiro was used is a submission requirement and
the easiest place to lose marks. The 85 words above satisfy it explicitly.

**Don't oversell extraction.** "A reviewed draft, never an answer" matches what the README and
`docs/extraction-log.md` say. A judge who finds the video claiming more than the docs will discount
both.

**Three things must be legible on screen**, because they carry the whole argument: the quoted
clauses, the scenario conditions, and the `Verification 6 of 6 findings independently re-verified`
line.

**If you overrun**, cut from the retailer section — drop the gap slice at 0:55 and narrate only the
gift contradiction. Never cut regulation 34; without it the demo looks like a tool that flags
everything.

## Upload

Unlisted on YouTube is fine. Confirm the link opens in a private browser window with no sign-in
before submitting — the rules require judges to view it without requesting access.
