# Verdict Accuracy is Low for My Handoffs

**Read this before anything else.** The most common cause is not the tool.

## 1. Is your handoff checkable?

Run your handoff through this:

> Could a careful reviewer with only my diff and my test log settle each sentence?

If most sentences are deployments, opinions, reviews, or promises, they are not
checkable and UNSUPPORTED is the correct answer. Read [What Makes a Good
Handoff](../writing-good-handoffs.md) — that page is longer than this one on
purpose.

## 2. Are you reading UNSUPPORTED as "wrong"?

| verdict | is it an accusation? |
|---|---|
| CONTRADICTED | yes — the evidence disagrees |
| UNSUPPORTED | **no** — the evidence doesn't cover it |

A wall of UNSUPPORTED usually means the handoff describes things a diff cannot
contain, not that Proofline failed.

## 3. Is your diff right?

Two-dot vs three-dot is [here](diff.md). A wrong diff produces wrong verdicts and
the app cannot tell.

## 4. Are your counts readable?

If the test-output verdicts look wrong, check that the parser read real counts. The
drawer shows `test_total` / `test_passed` / `test_failed` atoms — if those are
absent or obviously wrong, the parser didn't understand your format. [Formats
here](../using/test-output.md).

## 5. Which verdicts specifically?

The known failure modes are concentrated, not uniform:

- **absence claims** ("I did not touch X")
- **failure signal in test output** (skips, warnings, buried FAILs)
- **paraphrased claims**
- **staleness vs absence**

If your errors cluster there, you are hitting documented gaps. If they don't,
that's a new one and worth reporting.

## The honest baseline

The current measured accuracy is **71.4% overall verdict accuracy and 50%
CONTRADICTED precision** on a nine-handoff synthetic set. That is below the
project's own bar, and it is published rather than hidden because you need it to
calibrate how much weight to put on a badge.

Practical consequence: **treat CONTRADICTED as a lead.** Open the drawer. Check the
cited atoms. That is a thirty-second habit and it is what the evidence drawer exists
for.

## What actually helps

**Override with reasons.** Every override with a reason is a labelled data point.
The failure modes in the accuracy page were all discovered by reading individual
wrong verdicts — nothing has yet replaced a human looking at one case and saying
"that's wrong, and here's why."
