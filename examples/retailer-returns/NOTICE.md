# Synthetic example — Northwind Supply Co. returns policy

**This policy is fictional. "Northwind Supply Co." does not exist, and the text was written for
this repository.** It is not a real company's terms, and nothing here should be read as a comment
on any actual retailer's policy.

## Why a fictional policy sits alongside real legislation

The statutory fixtures in `../uk-consumer-refunds/` establish that Loophole finds genuine defects
in text nobody wrote for its benefit. That is the harder and more important claim, and it is why
those come first.

But legislation is not the everyday case. The everyday case is a retailer's returns page: a few
short clauses, written at different times by different people, that quietly disagree. This fixture
is that case, and it exists to answer the obvious question — *what would this find in my policy?*

Using a real retailer's terms would have been more vivid. It was rejected: republishing a company's
terms in this repository needs a licence we do not have, and analysing a named business's policy
invites a reading of the results that the tool cannot support.

## Honesty about what this demonstrates

The findings here were **not** planted one by one. The clauses were written the way a small
retailer's policy accumulates — a standard returns window, then a shorter one for sale stock, then
a rule about faults, then gifts, then final sale — and the collisions are what fell out of writing
them independently. That is exactly how real policies acquire contradictions: nobody sits down and
writes an inconsistency, they write two reasonable clauses on different days.

That said, the text is ours, so a reader is entitled to weigh it less heavily than the statutory
findings. Treat it as an illustration of the everyday case, and
[`docs/findings-log.md`](../../docs/findings-log.md) as the evidence.

## What Loophole reports

Two variants ship, and the pair is the point:

```bash
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns.loophole.json
node dist/src/cli/main.js check examples/retailer-returns/northwind-returns-amended.loophole.json
```

The original is what a real returns page looks like: **five contradictions and a silence**, none of
them deliberate. The amended version is the same policy after an author fixes it — "notwithstanding"
language added where clauses compete, and one new clause closing the silence. Loophole then reports
**five resolved overlaps and no defects**, and the exit code flips from 1 to 0.

That pair matters more than either half. A tool that only complains is a nuisance; a tool that
confirms a fix is usable. The clauses still collide in the amended policy — the difference is that
the document now says which one governs.

The interesting findings in the original, in the order a customer would meet them:

**A sale item that is also faulty.** Clause 3.2 refuses returns of sale items after 14 days;
clause 4.1 accepts faulty returns for 30. Between day 15 and day 30 the two clauses give opposite
answers and the policy never says which governs. This is the single most common shape of retail
returns dispute.

**A final-sale item that is also faulty.** Clause 6.1 refuses all final-sale returns; clause 4.1
accepts faulty ones. The policy states no priority.

**A gift, in every scenario.** Clause 2.2 issues refunds to the original payment method; clause 5.1
issues store credit for gifts. Both apply to every gift purchase, and nothing resolves them.

**Nothing at all after day 30.** For a regular or gift purchase that is as described, no clause
says whether a return is accepted once 30 days have passed. Clause 2.1 grants the right up to
day 30 and simply stops; no clause refuses it. That silence is a gap, and it is the kind of
ambiguity retailers rely on and customers lose to.

None of these requires a lawyer to confirm. Each one prints with the clauses quoted, and a reader
checks it by reading them.
