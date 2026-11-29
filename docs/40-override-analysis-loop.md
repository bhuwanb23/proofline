# 40 — The override analysis loop (4.4.1 – 4.4.4)

**Status:** the machinery exists and is tested. The *data* does not: there has
never been a real override in this project, so every number this loop will
eventually produce is currently absent.

That distinction is the whole point of this page. Three of the four sub-phases
ask for an analysis of accumulated override data. The honest deliverable is the
pipeline plus the finding that the data it consumes was not being recorded — and
in one case was being actively destroyed.

---

## 4.4.1 — the feedback loop had nothing to loop over

The spec lists what is stored per override:

| field | spec | actual before 4.4 |
|---|---|---|
| `claimText` | required | present |
| `claimType` | required | present |
| `evidenceSummary` | required | present |
| `deterministicEvidence` | `{filesChanged, testsPassed, …}` | **absent** |
| `originalVerdict` | required | present |
| `correctedVerdict` | required | present (`verdict`) |
| `overrideReason` | nullable | **absent as a field** |
| *(implied)* original reasoning | — | **destroyed** |

Two gaps, one of them worse than a missing field.

### The reasoning was overwritten

`VerifyScreen.handleOverride` wrote:

```ts
reasoning: reason.trim() || "Set by you, overriding contradicted."
```

`reasoning` maps to `verdictReasoning` — the field holding the **model's**
explanation of its verdict. So every override replaced the model's account of
why it was wrong with the human's one-line reason. The analysis could see that
F2 happened but never why the juror missed it, which is the only information
that could fix F2.

Fixed forward by writing four separate facts:

| field | meaning |
|---|---|
| `verdictReasoning` | why the standing verdict is the verdict |
| `originalReasoning` | the model's reasoning, kept verbatim |
| `overrideReason` | the human's reason, kept verbatim |
| `deterministicEvidence` | structured facts at override time |

`originalReasoning: claim.originalReasoning ?? claim.verdictReasoning` — first
override wins, because a *second* correction corrects the human, not the model.

**The historical damage is not recoverable.** `originalVerdict` survives, so old
overrides can still be classified into F1/F2/F6 by direction. None of them can
explain *why*.

### `deterministicEvidence` is captured at override time

Not read back later. The override is the only moment when the facts and the
correction are known to describe the same run; a later read can see a claim
whose evidence summary has been regenerated.

The field is a bounded map in Firestore rules — 20 keys, fixed allowlist — so a
client-writable path cannot become a place to hide an arbitrary blob.

---

## 4.4.2 — the taxonomy

Six modes, split by which stage owns the fix:

| code | name | stage | signal |
|---|---|---|---|
| F1 | False positive contradiction | 2 | said CONTRADICTED, human said SUPPORTED; usually an absence read as a denial |
| F2 | Missed contradiction | 2 | said SUPPORTED, human CONTRADICTED; deterministic evidence weighed below prose |
| F3 | Extraction error | 1 | claim text does not say what the handoff said (hedging flattened to fact) |
| F4 | Wrong claim type | 1 | judged by the wrong type's rules |
| F5 | Abstraction loss | 1 | detail dropped from the summary Stage 2 sees |
| F6 | Deterministic evidence ignored | 2 | UNSUPPORTED while a structured field answered the claim |

Two things the taxonomy needed that the spec's prose does not supply:

**F1 and F2 are mirror images**, and a classifier that gets the direction wrong
sends the fix to the wrong stage — worse than not classifying at all, because it
looks like it worked. `expectedModeForDirection` derives the mode from the two
verdicts and refuses to guess for directions 4.4.2 does not name
(`STALE → SUPPORTED` is a real override with no code).

**The spec says `CONTRADICTORY`; the codebase says `CONTRADICTED`.** A strict
comparison against either spelling returns null for every F1 and F2 — an empty
distribution that reads as good news. Both are normalised, with a test for each.

### LLM classification needs a human, and the code enforces it

4.4.3 step 2 allows "LLM semi-automated, validated by a human".
`validateClassification` rejects any label without `humanValidated: true`,
including a *missing* flag. Without that, the prompt fix chases the
classifier's bias rather than the product's failure.

### A flat distribution names no top mode

Step 4 says to fix "the top failure mode". When six modes each have one case,
the top mode is a coin flip. `failureDistribution` returns `topMode: null` and
`flat: true` when the leader is under 35% or tied — so a month of thin data
produces "not enough signal" rather than an arbitrary prompt change.

---

## 4.4.3 — the monthly pipeline

| step | status |
|---|---|
| 1. `exportOverrides` → Cloud Storage | **built** — `functions/src/export-overrides.ts`, 09:00 UTC on the 1st |
| 2. classify F1–F6 (human-validated) | shape enforced; classification itself is a human+LLM task |
| 3. distribution | **built** — `failureDistribution` |
| 4. revise the top mode's prompt | human work; ships via `claim_extraction_prompt_version` |
| 5. evaluate: ≥80% on overrides AND no golden regression | **built** — `evaluateRevision` |
| 6. ship or iterate | process |

Two design decisions in the export worth recording:

**Windows come from the run instant, and are half-open.** A retry at 21:00 on
the 1st exports the same month as the run at 09:00. This is the 4.2.4
`reportWeek` bug — a job that recomputes its window from the wall clock inside
the query can, on retry, export a different and almost-empty period. Pinned by a
test.

**Overrides are dated by `updatedAt`, not `createdAt`.** A claim written in
August and corrected in October belongs to October: October is when the evidence
about the model's failure appeared.

The export needs a `claims` collection-group index on
`(humanCorrected, updatedAt)`; it is in `firestore.indexes.json`. Until it is
deployed the job fails loudly on the 1st rather than silently exporting zero.

### Step 5's gate has two independent halves

"≥80% on the override dataset AND no regression on the golden set." They fail
differently: the first says the fix worked on the cases that prompted it, the
second says it did not break everything else. A revision at 100% on twelve
overrides and worse everywhere else is exactly what the second half blocks.

Note the direction: the golden condition is **not** "improved", it is "not
worse". Requiring improvement would block every honest narrow fix.

---

## 4.4.4 — the golden set

`golden-set/v1.json`, 50 pairs, composition 15 SUPPORTED / 15 CONTRADICTED /
5 STALE / 10 UNSUPPORTED / 5 UNKNOWN — checked at load, not just documented,
because an accuracy number is only meaningful against the mix it was measured
on. A set that drifted toward SUPPORTED would report a healthy score while the
system got worse at the one case that matters.

**These pairs are authored, not harvested.** The file says so in its own
`provenance` field. Writing fifty plausible claim+evidence pairs is not the same
as fifty real ones: real overrides contain the ambiguities that make
classification hard, and authored pairs were written to be unambiguous — as
4.4.4 requires ("only high-confidence unambiguous cases") but worth stating,
since the accuracy number will read like a measurement of production behaviour
and is not one.

Each pair carries `failureModeIfWrong` where the mode is identifiable, so a
regression names the failure mode, not just the pair id.

**Missing verdicts count as misses.** A version that crashes on the hard half
must not report a perfect score on the half it answered.

Growth: +10/month, target 100 by end of Phase 4. Twenty-five pairs are
unambiguous enough to have a mode assigned; the rest are correctness checks
without a nominated failure mode.

---

## Open items

1. **No real override data exists.** Steps 2–4 of 4.4.3 cannot run until the
   demo produces some. The pipeline is ready; the input is not.
2. **The prompt revision itself (step 4) is unwritten.** It cannot be written
   without step 3, and writing it now would be inventing a fix for an
   unmeasured failure.
3. **`cloud_escalation_thresholds` must be published** to the project before
   the demo, or clients fall back to the legacy `0.7`. See docs/39.
4. **The `(humanCorrected, updatedAt)` index must be deployed** for the export
   to run.
5. **A confidence field is still missing from `ClaimDoc`**, which blocks the
   per-claim-type *tuning* in 4.4.5 — see docs/39 §5.
