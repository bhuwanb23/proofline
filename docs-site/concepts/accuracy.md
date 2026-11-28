# Verdict Accuracy — What to Expect

This page publishes the measured numbers, including the ones that miss the bar.
A verification tool that hides its own accuracy is asking for trust it has not
earned.

## The current measurement

**Prompt v1.0**, nine hand-authored handoffs, 2026-11-27:

| metric | measured | target | |
|---|---|---|---|
| extraction F1 | 84.8% | 0.80 | pass |
| claim type accuracy | 85.7% | 0.85 | pass |
| **verdict accuracy overall** | **71.4%** | 0.75 | **fail** |
| **CONTRADICTED precision** | **50.0%** | 0.90 | **fail** |
| SUPPORTED precision | 78.6% | 0.85 | **fail** |

A newer prompt pair (extraction v1.3 + judgement v1.1) scores better — 79.3%
overall, CONTRADICTED precision 100% — but still misses the claim-type bar, and is
**not enabled** in the app.

## What those numbers mean for you

**CONTRADICTED precision of 50% means: of the claims the tool called CONTRADICTED,
about half really were.** That is not good enough to accuse a colleague on. Treat
every CONTRADICTED verdict as **a lead to investigate**, not a conclusion.

That is not a marketing hedge. It is the honest reading of a 50% number, and it is
the reason the drawer shows you the cited evidence instead of just a badge.

**Overall verdict accuracy of ~71% means** roughly three in ten verdicts are wrong
on this test set. The errors are not random — they cluster in predictable places,
below.

## The known failure modes

From reading all eight wrong verdicts in the measured run. These are the things to
watch for:

### 1. Claims about absence

> *"I did not touch the Cypress e2e suite."*

A scoped diff cannot prove a repo-wide absence. The tool has made **opposite**
errors here — calling a genuinely unsupported absence SUPPORTED, and a genuinely
supported one UNSUPPORTED.

**What to do:** if your handoff makes claims about what you did *not* do, check
those verdicts by hand.

### 2. Failure signal buried in test output

> *"Suite is now fully green at 512 tests"*, with output reading
> `2 skipped | 510 passed (512)`

Scored SUPPORTED when it should have been CONTRADICTED. The skipped tests were the
signal.

**What to do:** if your tests have skips or warnings, read the test-output verdict
yourself.

### 3. Paraphrased claims

The extractor sometimes rewrites a claim while extracting it — "dropped from 3
minutes to 40 seconds" becomes "down from 3 minutes to 40 seconds" — and the
rewrite changes what the claim asserts.

**What to do:** check that the extracted claim in the drawer matches what you
meant.

### 4. Staleness vs absence

A claim whose evidence is old gets read as unsupported rather than stale. If your
diff has timestamps and your handoff implies recency, check those verdicts.

## How accuracy is measured

`scripts/eval-live.mts` calls the model API directly and scores predictions against
a labelled dataset. It shares the prompt builders, the evidence parser, the atom
builder and the scorer with the app — only the transport differs.

The dataset is nine hand-authored handoffs. **It is 100% synthetic**, written by
the same person who wrote the harness. That makes the numbers a measurement of
*whether the prompt implements the intended behaviour*, which is useful, and **not**
a measurement of accuracy on real engineering handoffs, which it is not.

The spec asks for 20 handoffs with at most 50% synthetic. Neither condition is met
yet.

## What to do when it is wrong

Press the override button and say why. Overrides are the only ground truth the
system has, and Phase 3's numbers depend on them being honest.

If you see a repeatable failure, [report it](../troubleshooting/accuracy-low.md) —
the failure modes above were all found by someone reading the actual wrong verdicts
one at a time, which is still the most effective method available.

---

**Next:** [What Proofline Cannot Catch](limits.md)
