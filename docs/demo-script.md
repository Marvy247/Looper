# Demo video — step-by-step recording guide

Eight shots. For each one: **what to run**, **what appears**, **what to say**. Nothing to type from
memory — every command is a script in `demo/`.

Target: under 3 minutes. The narration below is ~430 words, which is about 2 minutes 50 at a normal
speaking pace.

---

## Step 1 — Set up (do this once, before recording)

```bash
bash demo/00-setup.sh
```

This installs, builds, links the `loophole` command, prepares the tampered file for shot 6, and then
**checks all eight shots work**. It prints `ok` for each. If anything says `FAIL`, fix that before
recording.

Then:

- Make your terminal font big — 16pt minimum, 18pt is better. Judges may watch on a laptop.
- Maximise the terminal window.
- Have a second window or tab with your editor open, for shot 7.

---

## Step 2 — How to record (read this, it makes everything easier)

**Record the screen silently first. Add your voice afterwards.**

Do not try to talk and type at the same time — it takes many attempts and sounds rushed. Instead:

1. Record yourself running the eight scripts in order, pausing a couple of seconds on each output.
   Don't speak. If you fumble, just run the script again; you'll trim it later.
2. Then play the recording back and record a voiceover on top, reading the narration below.

Any screen recorder works (OBS, QuickTime, SimpleScreenRecorder, Loom). Loom does screen and voice
together with a re-record button, which is the easiest if you're unsure.

---

## The eight shots

Each shot: run the command, wait for output, **pause 2 seconds**, then move on.

---

### Shot 1 — The problem

**Run:**
```bash
bash demo/01-the-policy.sh
```

**What appears:** a returns policy. Six clauses, plain English. Scroll slowly through it once.

**Say:**

> "This is a returns policy. Six clauses, written at different times, each one perfectly reasonable.
> Two of them contradict each other — and reading it won't tell you, because three conditions produce
> three hundred and sixty possible situations, and you'll check four of them."

**Why this shot exists:** the viewer has to see that the input is ordinary prose, not code.

---

### Shot 2 — A contradiction, quoted

**Run:**
```bash
bash demo/02-contradiction.sh
```

**What appears:** `CONTRADICTIONS (5)` and the first one in full, with both clauses quoted.

**Say:**

> "Five contradictions. Here's the first. Clause 2.2 says refunds go to the original payment method.
> Clause 5.1 says gifts are refunded as store credit. Both apply to every gift purchase — a quarter of
> all situations — and the policy never says which one wins.
>
> Look at what it gives you: the exact scenario, and both clauses word for word. You don't have to
> trust the tool. You check it by reading."

**Point at** the two quoted clause lines while you say the last sentence.

---

### Shot 3 — A silence

**Run:**
```bash
bash demo/03-gap.sh
```

**What appears:** one gap — nothing determines whether a return is accepted after day 30.

**Say:**

> "And this one is a silence. After day 30, nothing in the policy says whether a return is accepted at
> all. Clause 2.1 grants the right up to day 30, and then just stops."

---

### Shot 4 — Fix the policy, and the tool agrees ⭐

**This is the most important shot in the video. Never cut it.**

**Run:**
```bash
bash demo/04-fixed.sh
```

**What appears:** first the amended clauses (with "Notwithstanding..." added), then the report:
`RESOLVED OVERLAPS (5)` — and at the bottom, the two exit codes side by side.

**Say:**

> "Now here's the same policy after someone fixes it. Clause 4.1 now says 'notwithstanding clauses 3.2
> and 6.1'. A new clause closes the thirty-day silence.
>
> Five contradictions became five *resolved overlaps*. The clauses still collide — but the policy now
> says which one governs, so none of them are defects any more. And the exit code goes from one to
> zero. This policy passes CI.
>
> Loophole rewards a fix. It doesn't just complain."

**Point at** the `exit code before the fix: 1   exit code after the fix: 0` line. That's the moment.

---

### Shot 5 — Real law

**Run:**
```bash
bash demo/05-legislation.sh
```

**What appears:** one contradiction from the UK Consumer Contracts Regulations 2013.

**Say:**

> "Same engine, real law — the UK Consumer Contracts Regulations. Paragraph 4 measures the
> cancellation deadline from the **last** delivery. Paragraph 6 measures it from the **first**. A
> subscription ordered in one go, arriving over several days, satisfies both descriptions. Nothing in
> the regulation says which governs.
>
> I didn't plant that. It's in the statute."

**Stress "last" and "first"** — that contrast is the whole finding.

---

### Shot 6 — Why the quotes can be trusted

**Run:**
```bash
bash demo/06-tamper.sh
```

**What appears:** seven `quoteMismatch` errors and exit code 2. The model refuses to load.

**Say:**

> "I changed one word of one quoted clause in a copy of that model. Every quote is checked against the
> source document at character level — so the whole thing refuses to load. A report can quote a policy
> because it's mechanically impossible to quote it wrongly."

---

### Shot 7 — How Kiro was used

**No script — this one is in your editor.**

**Do:**
1. Show the `.kiro/` folder so the viewer sees `steering/`, `specs/`, `agents/`.
2. Open `.kiro/specs/contradiction-search/tasks.md` and scroll to a paragraph that starts
   **"Requirement amended after implementation"** (it's under task 4).
3. Open `.kiro/agents/loophole.json` and point at the `"hooks"` block.

**Say:**

> "This was built spec-first with Kiro. Three specs — requirements, design, tasks — written before the
> code.
>
> What's interesting is what they record. Every place the design turned out wrong is written down. The
> counterexample minimizer was redesigned when the first real run produced ten near-identical findings
> instead of one. Gap detection had its definition changed when a fixture proved the original was
> unsound.
>
> And a project agent typechecks every edit and runs the whole suite on every response."

**This shot is required.** Demonstrating Kiro usage is a submission requirement.

---

### Shot 8 — Close

**Run:**
```bash
bash demo/07-tests.sh
```

**What appears:** `423 passed`. Takes about six seconds — let it finish on screen.

**Say:**

> "Four hundred and twenty-three tests. Every finding is re-derived by a verifier written separately
> from the search before it prints. Zero runtime dependencies, no API key, completely offline.
>
> Extraction from prose works with your own key, and every rule it proposes has to be grounded in
> verbatim source text or it's rejected. It gives you a reviewed draft — never an answer."

---

## If you run over three minutes

Cut in this order:

1. Shorten shot 5 to one sentence: *"Same engine, real UK legislation — paragraph 4 says the last
   delivery, paragraph 6 says the first, and nothing says which wins."*
2. Drop shot 3 (the gap) and mention it in one clause during shot 2.
3. Trim shot 1 to five seconds of scrolling.

**Never cut shot 4 or shot 7.** Shot 4 is the only before/after in the video. Shot 7 is a submission
requirement.

---

## Before you upload

- [ ] Video is **3 minutes or under**
- [ ] Text is readable at full screen
- [ ] You said how Kiro was used (shot 7)
- [ ] You did not claim extraction is more accurate than it is — "a reviewed draft, never an answer"
- [ ] Uploaded to YouTube (unlisted is fine)
- [ ] **Opened the link in a private browser window** and it played without signing in

That last one matters: the rules require judges to view it without requesting access.
