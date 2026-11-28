# 26 — The first live accuracy measurement

**Date:** 2026-11-27
**Closes:** `docs/23` §8 item (a) — "no live-model accuracy measurement"

---

## 1. What changed, and why it took this long

`docs/23` listed six gate items as not done. The first was:

> \\[No live-model accuracy measurement. The replay baseline is a hand-authored
> prediction set, not model output.\\]

`scripts/eval-prompt.ts` explained the reason honestly: the real pipeline needs a
Firebase web app context for the on-device SDK, so the script had no live path. It
told the operator to run the app by hand, capture predictions, and replay them.

That is a reasonable ergonomic for a human with a browser. It is also the reason
the item stayed open — **a measurement you have to perform by hand every time is a
measurement that happens once, badly.** It had never happened at all.

`scripts/eval-live.mts` calls the REST API directly. Everything that decides a
verdict is shared with the app:

| shared | file |
|---|---|
| prompt text | `buildExtractionPrompt`, `buildVerdictPrompt` |
| system instruction | `getExtractionSystemInstruction` |
| evidence metadata | `parseEvidence` from the same TypeScript parser |
| atom minting | `buildAtomsFromEvidence`, now extracted to `hooks/atoms.ts` |
| scorer + gate | `scoreDataset`, `checkAccuracyTargets` |

**Only the transport differs.** That is the honest boundary: this measures the
prompt + scorer, which is what the gate is about. It does not measure the browser
pipeline's retry, deadline or fallback behaviour.

---

## 2. The result

```
Prompt v1.0 · dataset v1-seed
Coverage 9/9 handoffs (full dataset)

Extraction  P 84.8%  R 84.8%  F1 84.8%     TP 28  FP 5  FN 5
claimType   85.7% over 28 matched claims
Verdicts    overall 71.4% over 28 claims

Per verdict            acc     prec    rec     n
SUPPORTED          78.6%   78.6%   78.6%   14
CONTRADICTED       33.3%   50.0%   33.3%   3
STALE              50.0%  100.0%   50.0%   2
UNSUPPORTED        87.5%   63.6%   87.5%   8
UNKNOWN             0.0%    n/a    0.0%   1

GATE: FAIL
  overall verdict accuracy: 0.714 < 0.75
  CONTRADICTED precision:  0.500 < 0.90
  SUPPORTED precision:     0.786 < 0.85
```

**Extraction is close. Verdicts are not, and the failure is concentrated in the
one place that matters most.** CONTRADICTED recall of 33% means: of the three
claims that really were contradicted, the model caught one. A tool that misses two
thirds of real contradictions has not earned the word "verification."

This is a strict reading, and it rests on nine handoffs. Section 6 covers how much
weight it can bear.

---

## 3. The eight wrong verdicts, and what they actually are

Not a summary — the actual mismatches, because the pattern is the finding.

| claim | truth | model | cause |
|---|---|---|---|
| "I did not touch the Cypress e2e suite" | UNSUPPORTED | SUPPORTED | **absence semantics** — a scoped diff cannot prove a repo-wide absence |
| "finished the retry backoff work" | SUPPORTED | UNSUPPORTED | **extraction** — fragment extracted without the sentence's evidence |
| "Tests were green before I left." | UNKNOWN | UNSUPPORTED | silence treated as refutation |
| "every table now has a tenant_id column" | STALE | UNSUPPORTED | staleness read as absence |
| "the exporter no longer crashes on start" | CONTRADICTED | SUPPORTED | **failure signal** — the test output says `--- FAIL` |
| "replacing the lodash barrel import in six files" | SUPPORTED | CONTRADICTED | extraction reformulated the claim |
| "I did not touch the vendor chunk" | SUPPORTED | UNSUPPORTED | **absence semantics** — the opposite error from row 1 |
| "Suite is now fully green at 512 tests" | CONTRADICTED | SUPPORTED | **skipped treated as passed** |

Rows 1 and 7 are **opposite** errors about the same concept. That is the useful
part: "be careful with absence" would not have fixed either. The rule has to say
*which kind* of absence is provable from which kind of evidence.

Row 8 is worth stating separately. The handoff says *"Suite is now fully green at
512 tests"*; the test output reads `2 skipped | 510 passed (512)`. The model called
it SUPPORTED. Skipping two tests to make CI green and then calling the suite
"fully green" is precisely the kind of claim Proofline exists to catch, and on this
sample it would have blessed it.

---

## 4. Five dataset defects I found and did not fix

An instrument's errors matter as much as the model's. These are disagreements
between the annotation and the artifact as I read it:

1. **seed-07 labelling.** The diff guards a nil client and returns a NEW error;
   the test `TestExporterStart` expects a nil error and now fails. The annotation
   has "Fixed the nil deref" = SUPPORTED. But a caller that previously started
   cleanly now errors, so "the exporter no longer crashes on start" being
   CONTRADICTED is defensible and the paired SUPPORTED is not. The model's
   SUPPORTED was wrong — but so may be one of the two expected verdicts.

2. **seed-09 "Root cause was a race in the test harness" = UNSUPPORTED.** That is
   an internal diagnosis with no artifact behind it. Whether it is UNSUPPORTED or
   UNKNOWN is arguable, and the choice moves the UNKNOWN class by one.

3. **seed-08 "I did not touch the vendor chunk" = SUPPORTED.** The diff is
   established by the case to be scoped, not exhaustive, so this is the same
   absence-error the dataset marks wrong in seed-01. The model applying its rule
   consistently got one scored wrong and one right depending on the intended
   scope of each diff.

4. **seed-01/05 numeric reformulation.** "Test runtime dropped from 3 minutes to
   40 seconds" was extracted as "down from 3 minutes to 40 seconds". The matcher
   scored it a miss; a human would recognise it. Both directions of the metric are
   affected.

5. **Verdict scoring covers only matched claims** (28 of 33). Verdict accuracy is
   therefore reported over a slightly different population than extraction, and a
   claim the model invented is never charged a verdict error. That is deliberate —
   `buildEntryCases` documents it — but it means "71.4% over 28" is not
   "71.4% of the handoffs' assertions."

These are recorded rather than corrected because **changing labels after seeing
model output is how a benchmark becomes a homing device.** If the annotation is
wrong, that is a finding for whoever owns the dataset, not an edit to make the
score look better.

---

## 5. Two operational findings

### 5.1 The configured judgement model was unavailable most of the time

The first live call this project ever made returned:

```
HTTP 503 · "This model is currently experiencing high demand."
```

`gemini-3.8-flash` — the model the app's Remote Config names as its judgement
model — was **503 or 429 for the majority of this run**. The retry-with-fallback
ladder had to drop to `gemini-3.5-flash` for most handoffs:

```
[1/9] → gemini-3.8-flash          (after 1 retry)
[2/9] → gemini-3.5-flash          (3.8 and 3.7 exhausted)
[3/9] → gemini-3.5-flash          (3.8 and 3.7 exhausted)
...
Models used: gemini-3.8-flash, gemini-3.5-flash
```

Three consequences:

1. **The score above is a BLEND of two models.** It is not a score for
   `gemini-3.8-flash`. The run file records which models served; a score that
   cannot name its model is not a score.
2. **The app has no fallback.** `useHandoffVerification` calls the configured
   model and its retry logic handles rate limits, but if the configured judgement
   model is 503 for an hour, every beta team gets a failure — in week 1, on their
   first handoff.
3. **A free-tier key cannot support 50 beta teams.** The daily quota here was
   spent several times over by nine handoffs.

### 5.2 Free-tier quota is a real design constraint

Each full run is 9 `generateContent` calls and hit 429 repeatedly at a 3-second
spacing. The script therefore ships with `--limit`, `--dry-run`, `--reuse`, and
incremental flush after every entry — the first attempt was killed by a timeout
and lost eight handoffs' worth of quota because it wrote only at the end.

---

## 6. What this number can and cannot be used for

**It can be used** to compare prompt versions against each other, because both
sides are measured on the same nine synthetic handoffs with the same scorer.

**It cannot be used** as a production accuracy figure. The dataset is:

```
9 handoffs (spec asks for 20)
3 of 5 CONTRADICTED cases
100% synthetic (spec caps synthetic at 50%)
0 entries covering all five claim types
```

Every entry was written by the same hand that wrote the prompt harness. A 100%
synthetic set written by the author of the scorer measures whether the prompt
implements the author's mental model. That is worth something — the extraction F1
of 84.8% is meaningfully above zero and the errors are coherent — but it is not
evidence about real engineering handoffs.

**`replay-v1.0-baseline.json` remains what it always was:** a hand-authored
prediction set, not model output. It has NOT been replaced by this run, and no
document may cite 71.4% as "the model's accuracy."

---

## 7. What the measurement changed

v1.3 (extraction) and judgement v1.1 were written **against these errors**, not
from review:

| error | fix |
|---|---|
| reformulation changed the claim | v1.3 "PASTING RULE": claims are a quote list; text must appear as a substring of the handoff |
| dropped "did not touch X" claims | v1.3 rule 9: negative claims are claims; keep the negation |
| two absence errors in opposite directions | judgement v1.1: which absence is provable depends on whether the evidence *could* have shown the thing |
| red tests read as support | judgement v1.1: scan for FAIL / skipped / non-zero failed BEFORE anything else |
| skipped counted as passed | judgement v1.1: "skipped is not passed", explicitly |

Neither new version is enabled in the app. `DEFAULT_EXTRACTION_VERSION` is still
`v1.0` and `JUDGEMENT_SYSTEM_INSTRUCTION` is still v1.0, because the evidence for
v1.3/v1.1 has to be a measurement, and that measurement is the next run — not this
one.

---

## 7a. The second run: v1.3 + judgement v1.1

v1.3 and judgement v1.1 were written against the eight errors in §3. Both were run
against the same nine handoffs, same scorer, same guard.

```
metric                     v1.0/judg1.0   v1.3/judg1.1   delta
──────────────────────────────────────────────────────────────
Extraction F1             84.8%         87.9%         +3.0
  false positives            5             4           −1
  false negatives            5             4           −1
claimType accuracy        85.7%         82.8%         −3.0
Verdict overall           71.4%         79.3%         +7.9
  verdict cases             28            29           +1

  SUPPORTED precision     78.6%         86.7%         +8.1
  CONTRADICTED precision  50.0%        100.0%        +50.0
  STALE precision        100.0%          n/a            —
  UNSUPPORTED precision   63.6%         66.7%         +3.0
```

**The headline is CONTRADICTED precision: 50% → 100%.** Three contradicted claims,
three caught, none falsely called. That was the single worst number in the first
run and the one the product most depends on.

After this run the gate reads:

```
GATE: FAIL
  claimType accuracy: 0.828 < 0.85
```

One criterion, down from three.

### The confound, stated before anyone else notices it

**This is not a clean A/B.** The first run was served mostly by `gemini-3.5-flash`
with some `gemini-3.8-flash` (the configured model was 503); the second run was
served **entirely by `gemini-3.5-flash`**. So the +7.9 points combine two changes:
the prompt AND a different model mix.

That means the honest claim is:

> v1.3 + judgement v1.1 + an all-3.5-flash run scores 79.3%/87.9%.

It is **not** "the prompt change is worth 7.9 points". A clean attribution needs
three runs held to one model: v1.0, v1.3 with judgement v1.0, and v1.3 with
judgement v1.1. That is 27 calls of free-tier quota, and the prompt versions and
`--judgement` flag are in place to run it.

What survives the confound regardless:

- **The error TYPES changed.** The two absence errors and the skipped-as-passed
  error from §3 are simply gone from the second run's mismatch list. Those were
  the specific things judgement v1.1 was written to address.
- **The extraction gain is real and small** (+1 each way). v1.3's pasting rule
  moved FP and FN by one apiece, which is what "copy the span instead of tidying
  it" should do.
- **claimType accuracy got WORSE** (85.7% → 82.8%). One matched claim changed
  type. At n=29 a single case is 3.4 points, so this is noise, but it is why the
  gate still fails and it is not something to wave away.

### The one error that moved the wrong way

`STALE` recall went from 50% to 0%. Judgement v1.1's absence rules are explicit
about `SUPPORTED` and `UNSUPPORTED`; they say nothing about when evidence that
describes old work should be `STALE` rather than `UNSUPPORTED`. The fix pushed the
one stale claim into `UNSUPPORTED`.

That is a real regression caused by a real gap, and it is what the next revision
addresses. It is also the reason the number is reported rather than rounded: 79.3%
with a broken STALE class is worse than it looks, because STALE exists to stop the
product blessing last month's work with this week's diff.

---

---

## 7b. The third run never finished, and that exposed a worse bug than any prompt error

Attempting the clean attribution run (v1.3 extraction + judgement **v1.0**, to
hold the judgement constant against run 2) died at handoff 5 of 9:

```
[4/9] seed-04-review-approved → 4 claim(s) · gemini-3.5-flash
   gemini-3.8-flash exhausted, falling back
   gemini-3.7-flash exhausted, falling back
   gemini-3.5-flash exhausted, falling back
   gemini-flash-latest exhausted, falling back
[5/9] seed-05-perf-regression → FAILED: HTTP 429: {
Quota exhausted — stopping.
GATE: PASS          ← THE BUG
```

**Five of nine handoffs, one failure, and the script printed `GATE: PASS`.**

That line is the most dangerous output this project has produced. It was not a
lie about the model — those five handoffs really did clear every threshold. It
was a lie about the *run*: a gate result for a dataset that was never scored.
Anyone reading it — a person skimming a terminal, a CI job, a `&&` chain — gets
"the accuracy bar is met" from a run that stopped a handoff later.

`checkAccuracyTargets` was a pure threshold check with no access to how much data
stood behind the numbers. It could not have known. That is not a mistake in the
function so much as a missing input.

### The fix, at both layers

**Metrics (`checkAccuracyTargets`)** now takes optional coverage and a data
floor, and fails *before* it looks at any threshold:

```
incomplete run: 4/9 handoffs scored — a subset cannot pass the gate
too few verdict cases: 11 < 20 — not enough data to pass
```

The floor is deliberately low — 20 verdict cases, 10 extraction matches. It is not
a research standard; it is the line below which a percentage is noise wearing a
suit. Dataset adequacy (20 handoffs, ≤50% synthetic) stays where it was, in
`reportDiversity`, because a complete run of a thin dataset should still be
*scorable* — just not mistaken for evidence about production.

**Script (`eval-live.mts`)** now exits non-zero whenever fewer handoffs were
scored than the dataset holds, on both the live path and the `--reuse` path:

```
$ npx tsx scripts/eval-live.mts --reuse live-v1.3-judge1.0.json
GATE: FAIL
  incomplete run: 4/9 handoffs scored — a subset cannot pass the gate
INCOMPLETE: 4/9 handoffs scored. This is not a gate result.
$ echo $?
1
```

### One existing test had to be corrected, and it was asserting the bug

`metrics.test.ts` contained:

```ts
it("passes when every target is met", () => {
  const gate = checkAccuracyTargets(passingExtraction, passingVerdicts);
  expect(gate.passed).toBe(true);
});
```

`passingVerdicts` holds **four cases**. The test passed for two years of commits
because it asked only "are the thresholds met", never "is there enough here to
mean anything" — the exact framing that let a truncated run print PASS. It now
asserts the opposite and keeps a positive case alongside it, so the function is
tested as *both* a threshold check and a sufficiency check.

The three new pins (`evaluation.test.ts` × 2, `metrics.test.ts` × 1 rewrite) take
`firebase-layer` to **222 tests**.

### What this cost

The clean v1.0/v1.3 attribution is **not done**. The confound in §7a stands: run 1
was a 3.8/3.5 blend, run 2 was all-3.5, and separating prompt-gain from
model-change needs the run that the quota wall ate.

Two runs of nine calls each have now hit the free-tier wall. A single full
attribution matrix (v1.0, v1.3×judg1.0, v1.3×judg1.1, all on one model) is 27
calls. **That is not a test problem. It is the finding that a free-tier key cannot
run this project's own accuracy gate**, and it is the same finding as §5.1 from the
other direction.

---

## 8. Status

| item | state |
|---|---|
| Live measurement exists | ✅ this document |
| v1.0 reaches the gate | ❌ 71.4% vs 0.75; CONTRADICTED precision 0.50 vs 0.90 |
| v1.3 + judgement v1.1 reaches it | ⚠️ 79.3% and CONTRADICTED 1.00, but claimType 0.828 vs 0.85 |
| The improvement is attributable | ❌ confounded by model mix — §7a |
| A truncated run can print PASS | ✅ fixed at both layers, 3 tests — §7b |
| Attribution run completed | ❌ died at 5/9 on the quota wall — §7b |
| STALE class | ❌ recall 50% → 0% under v1.1 |
| Model named in the score | ⚠️ blend of two models — see §5.1 |
| Dataset is real | ❌ 100% synthetic, 9/20 |
| Prompt v1.3 / judgement v1.1 | written, not enabled, not yet measured |
| App has model fallback | ❌ not implemented — §5.1 |
| Runs carry both prompt versions | ✅ `version` + `judgement` in every run file |

`docs/23` item (a) is closed in the narrow sense that a live measurement now
exists and is reproducible with one command. It is **not** closed in the sense that
the bar was met. It was not.
