# Phase 2.2.5 + 2.3 — staleness detection, prompt refinement infrastructure

Covers spec sections 2.2.5 and 2.3. Sections 2.1.5, 2.1.6 and 2.2.1–2.2.4 are in
[`19-phase2-connectivity-parser.md`](./19-phase2-connectivity-parser.md).

**Read §5 first.** §1–4 are the shipped code. §5 is what of 2.3 could not be
produced here, stated plainly, because the spec's accuracy targets are
meaningless until the dataset behind them exists.

---

## 1. Staleness detection (2.2.5)

### The distinction the whole feature rests on

A claim is STALE when the evidence is **real but outdated** — it supported the
claim when it was produced, and enough time has passed that it may not hold now.
That is not the same as UNSUPPORTED (no evidence either way) and not the same as
CONTRADICTED (evidence contradicts the claim).

Every design decision below exists to keep those three apart, because the model
cannot tell them apart on its own: the evidence statements it receives carry no
dates. Telling the model "this is old" without telling it *how* it knows invites
it to invent an age.

### Where the decision lives

**TypeScript, in `packages/firebase-layer/src/ai/staleness.ts`.** The Rust parser
produces raw timestamps and stops there (D-50). Business decisions belong where
they can be unit-tested and changed without a WASM rebuild, and staleness
thresholds are a business decision that Phase 4 makes configurable — the spec
says Remote Config owns them from then on, which is only true if they live
somewhere config reaches easily.

### Three signals, in priority order

| # | Signal | Fires when | Produces a measured delta? |
|---|---|---|---|
| 1 | `handoff.createdAt − evidenceTimestamp` | gap > 7 days (strong > 30) | Yes |
| 2 | Relative-time language in the claim | "last week", "yesterday", "on Friday we deployed" | No |
| 3 | `now − evidenceTimestamp` | gap > 7 days, **only if signal 1 could not measure** | Yes |

**Signal 3 never runs when signal 1 already produced a delta.** A handoff written
today about a 40-day-old diff is stale by signal 1, and the diff is also 40 days
old by signal 3 — but that is one fact, not two. Counting it twice would let a
single old commit produce a "very stale" reading.

**Signal 2 always runs**, even alongside a measurement, because it says something
a timestamp cannot: the *author* said this happened a while ago.

`evidenceTimestamp` is the **older** of `latestCommitTimestamp` and
`newestFileTimestamp`. A commit from three weeks ago with a file touched today is
contradictory input, and the older date is the honest floor on the evidence's age.
Taking the newer would understate staleness in exactly the case that matters.

### The nullable delta is load-bearing

```ts
interface StalenessSignal {
  detected: boolean;
  reason: string | null;
  deltaHours: number | null;
  strong: boolean;      // addition beyond the spec, see D-52
}
```

`deltaHours === null` means **"may be stale"** — a hint with no measurement behind
it. It is never synthesised. If a claim says "last week" and no timestamp exists
to check it against, the model is told to *prefer* STALE over SUPPORTED if the
evidence would otherwise support the claim; it is not told an age.

`strong` is set only by a measured gap over 30 days. A verbal marker never makes
a signal strong — "last week" is the author's estimate, not a measurement.

### Negative delta is clean, not stale

A diff newer than the handoff describing it means the handoff was drafted and the
diff regenerated. Reporting that as a negative staleness figure would be nonsense
the model cannot interpret, so it reports clean with `deltaHours: null`.

### Three sentences for three situations

Getting this wrong the first time is why the module has the tests it has. The
branch originally keyed on `detected`, which produced two bugs at once: "also
refers to past time" was printed when no prior finding existed, and a marker under
the threshold was silently dropped.

| Measurement | Marker | Reason text |
|---|---|---|
| fired | yes | `The evidence is 45 days older than this handoff.` + `The claim also refers to past time ("last sprint").` |
| under threshold | yes | `The claim refers to past time ("last week") but the evidence is only 2 days old — the two disagree.` |
| none | yes | `The claim refers to past time ("last week"), so this evidence may predate it.` |

The second row matters: the author says a sprint, the evidence says two days. That
disagreement is a real finding and the 48-hour measurement is reported as the
number it is — not discarded, and not padded up to the threshold to make the text
tidier.

### Temporal markers are computed in code, not asked of the model

The extraction prompt is instructed never to infer or add. Asking it to also
classify temporal language would be one more thing for it to get wrong, and a
`temporalMarker` field that disagreed with the claim string it describes would be
unfalsifiable. `detectTemporalMarker` is a regex over text the model already
produced (`extraction.ts`, after `normalizeClaims`).

Excluded on purpose: **"today"** and **"this morning"** (a handoff written the
same day is the healthy case — flagging it would mark most good handoffs as stale
candidates, which is how a signal becomes noise), **forward-looking language**
("next week"), and **"recently"**, which appears in handoffs an hour old as often
as ones a month old.

### What the model is told

`stalenessPromptNote` appends to `buildVerdictPrompt` after the evidence block and
before the return instruction — read as a qualification of what it just saw, not a
preamble it skims.

> Staleness: The evidence is 21 days older than this handoff. Consider whether the
> claim might no longer hold — but only return STALE if the evidence itself is
> real and merely outdated. Do not return STALE for evidence that does not support
> the claim at all; that is UNSUPPORTED.

Without that second sentence, a model reading "this is old" returns STALE for
evidence that never supported the claim — turning a staleness hint into a false
accusation. With it, the STALE/UNSUPPORTED boundary is stated rather than assumed.

### Wiring

- `buildVerdictRequests` takes `latestCommitTimestamp`, `newestFileTimestamp`,
  `handoffCreatedAt` and `nowMs?: () => number`, and calls `computeStaleness`
  **per claim**. Per claim, not per handoff: the same diff can be fresh evidence
  for "tests pass" and stale evidence for "the auth migration is complete".
- `nowMs` is a function, not a number, so the clock is read when the request is
  built rather than when a long-lived closure was constructed.
- `useHandoffVerification` captures `startedAt` at the top of the run and uses it
  as `handoffCreatedAt`. A handoff is created and verified within seconds, so that
  is the same moment to any threshold measured in days, and it avoids a Firestore
  round-trip that would return a server timestamp equal to now anyway.
- The guard's truncation softening now **skips STALE**
  (`truncated && verdict !== "STALE" && (UNSUPPORTED || CONTRADICTED)`). Truncation
  makes absence unprovable; it says nothing about whether real evidence is old.
  Softening STALE there would erase the one verdict that survives truncation.

### A crash that would have been a missing field

`stalenessPromptNote` accepts `undefined`. `VerdictRequestSchema.staleness` has a
Zod `.default()`, but a default only fires when the schema **parses** — a caller
that hand-builds a `VerdictRequest` (the prompt tests do, and any future caller
skipping validation might) arrives with the field absent. Five prompt tests caught
this. Throwing there would make a missing optional input a crash in the one
function that must never be the reason a verdict fails.

---

## 2. Prompt versioning (2.3.3)

`packages/firebase-layer/src/ai/prompts.ts` (205 lines, one version) became:

```
src/ai/prompts/
  extraction-v1.0.ts      EXTRACTION_V1_0   frozen baseline
  extraction-v1.1.ts      EXTRACTION_V1_1   + E1 over-extraction fix
  extraction-v1.2.ts      EXTRACTION_V1_2   + E2 under-extraction, E5 hedging
  judgement-v1.0.ts       JUDGEMENT_SYSTEM_INSTRUCTION  (not Remote-Config-versioned)
  registry.ts             EXTRACTION_PROMPTS, builders, lookup
  index.ts                public surface
  CHANGELOG.md            per version: changes, metrics, remaining issues
```

`prompts.ts` was imported as the bare specifier `./prompts` from five places, so
the directory took the module's place and **no import changed**. Callers can ask
for an instruction by version string but cannot reach in and grab a constant,
which is what keeps the version files an implementation detail.

**Rollback is a config flip.** Every version this build contains stays in the
bundle and is independently addressable — asserted in
`tests/prompt-versions.test.ts`, because a rollback target that had been
tree-shaken away would make a flip a no-op that looks like it worked.

An unknown version string falls back to a real prompt, not an empty one. The
failure that prevents: Remote Config points at `v1.3`, the build has v1.0–v1.2,
the model receives an empty system instruction and answers with no constraints —
zero claims for every handoff, which looks like a model quality problem and is
actually a deployment skew.

### The three versions

Each step is **additive** — no rule was weakened — and each file states what it
changed, and nothing else:

- **v1.1 / E1 (over-extraction).** Rule 1 tightened: split only where each part is
  separately checkable. New rule 8: granularity follows the evidence. A false claim
  is worse than a missing one, because it gets judged and reported as UNSUPPORTED,
  which reads to the user as the *author* being wrong when the extractor invented
  the assertion.
- **v1.2 / E2 + E5.** Rule 9: a claim with a caveat is still a claim. Rule 2
  extended: hedges are part of the claim — "should be fine" is not "is fine".
  v1.1's tightened rule 1 read as licence to drop whole sentences when part was
  conditional, and v1.0–v1.1 rewrote hedges into assertions that were then
  CONTRADICTED against evidence that was never disagreeing with them.

v1.0's text is frozen and asserted in the test that it keeps "Do not judge" and
does *not* contain later rules, so historical scores stay comparable.

---

## 3. Evaluation harness (2.3.1 / 2.3.2 / 2.3.4)

### Split: pure scoring, separate transport

| Path | Role |
|---|---|
| `src/ai/evaluation/metrics.ts` | precision/recall/F1, claimType accuracy, per-verdict accuracy + precision + recall, confusion matrix, gate |
| `src/ai/evaluation/dataset.ts` | Zod schema for annotations, coverage/shortfall report |
| `src/ai/evaluation/match.ts` | token-overlap similarity, greedy best-match |
| `src/ai/evaluation/harness.ts` | case assembly, dataset pooling, scorecard rendering |
| `eval/dataset.v1.json` | 9 annotated handoffs, 33 claims |
| `eval/replay-v1.0-baseline.json` | hand-authored prediction set (see §5) |
| `scripts/eval-prompt.ts` | dev-only CLI: `--dry-run`, `--replay`, `--version` |

The harness **never calls a model**. It takes predictions as plain data, which is
the only reason the scoring code can be tested — and an untested scorer silently
reports whatever its bug computes. The model-running half is a script that refuses
to run in CI, because a score that moves when a model is retrained underneath it is
not a regression anyone can act on during a pull request.

### Matching is similarity, not equality

Jaccard over stemmed content tokens, stopwords dropped, threshold 0.5, greedy
highest-score-first. Two annotators reading one handoff will not produce identical
text and neither will the model; exact matching would measure wording luck.

It is strict about **polarity** — "tests pass" and "tests fail" score below
threshold. A metric that conflated them would count the most important failure (a
polarity inversion, C1) as a correct extraction and then mark its verdict wrong,
which splits one bug across two metrics and hides it.

Greedy rather than optimal (Hungarian): the sets are small, the two differ only on
ambiguous cases, and an algorithm the reader cannot check by hand is a bad
instrument for a number people will argue about.

### Two scoring rules that are not obvious

**Verdicts are scored only on matched claims.** A verdict attached to an invented
claim is an E1 extraction failure. Charging it again as a verdict error would bill
one mistake twice, after which "extraction got worse" and "verdicts got worse"
cannot be told apart.

**Pooled, not averaged per entry.** Averaging entry-level ratios gives a one-claim
handoff the same weight as an eight-claim one, letting a single easy file drag the
number up. It also keeps the confusion matrix meaningful.

### Null is not zero

A metric with no denominator is `null`, never `0` — "we measured nothing" and "we
measured zero" are different claims and only one is a regression. **The gate
treats a null metric as a FAILURE**: "we did not measure CONTRADICTED precision" is
not evidence that it hits 0.90, and leaving that as a pass is how an unmeasured
release ships.

Targets from the spec, in `ACCURACY_TARGETS`: F1 ≥ 0.80, claimType ≥ 0.85, overall
≥ 0.75, CONTRADICTED precision ≥ 0.90, SUPPORTED precision ≥ 0.85.

### A scoring bug worth recording

The first harness pushed missed truth claims into `missedTexts` **only**, so they
never reached the metric. The effect was the worst possible bias: an extractor that
output *one* claim scored recall 1.0, and the score **improved as the model
extracted less**. That would have rated v1.1's over-extraction fix as a huge
success purely because it dropped claims.

Fixed by emitting a false-negative case per missed claim. A missed claim also takes
a slot in the claimType denominator (it can never score there, since no type was
predicted) — otherwise an extractor keeps its type accuracy high by dropping
exactly the claims it would mis-type, which is the same bias in another metric.

Verified: a replay with two entries removed now reports P 100.0% / **R 72.7%** /
F1 84.2%, TP 24 / FN 9, where the buggy version reported R 100.0%.

### Dataset

9 handoffs, 33 annotated claims, all four languages, all four team brackets, all
three formats, all five verdicts and all five claim types present. Every entry is
`synthetic: true` and `reportDiversity` says so, along with everything else it
still lacks.

The schema refuses the spec's own word: `expectedVerdict: "CONTRADICTORY"` fails
to parse, because the shipped enum is `CONTRADICTED` (D-18). A dataset written
from the spec text must fail loudly rather than silently annotate nothing.

---

## 4. Results

| Gate | Before | After |
|---|---|---|
| Unit tests | 405 | **462** |
| — shared-types | 86 | 86 |
| — evidence-parser | 161 | 161 |
| — security | 25 | 25 |
| — firebase-layer | 107 | **164** |
| — web | 26 | 26 |
| e2e | 16 | 16 |
| Rust | 12 | 12 |
| **Total** | **433** | **490** |
| Lint (files clean) | 118 | 135 |
| Typecheck | 0 errors | 0 errors |
| Build | OK | OK |

+37 in firebase-layer: 20 staleness, 12 metrics, 9 prompt versions, 16 evaluation
(overlapping counts because some files were extended, not all created).

Bundle, gzip:

| Asset | Before | After |
|---|---|---|
| app | 69.07 kB | **70.81 kB** (+1.74) |
| react | 120.41 kB | 120.41 kB |
| firebase | 207.05 kB | 207.05 kB |
| CSS | 6.47 kB | 6.47 kB |
| WASM | 60.25 kB | 60.25 kB |

+1.74 kB for staleness, three prompt versions and the evaluation module. The
evaluation module is tree-shaken out of the app bundle except for what
`index.ts` re-exports — it is a dev tool.

---

## 5. What of 2.3 is NOT done, and cannot be done here

The spec's 2.3 has two halves. One is infrastructure; the other requires things
this environment does not have.

**Built (this document, §2–3):** version files + registry + CHANGELOG, the dataset
schema with coverage checks, pure accuracy metrics with a spec-target gate, a
dev-only harness with string similarity, and the failure-mode taxonomy in §6.

**Not built, and the reason:**

| Spec requirement | Status |
|---|---|
| 20+ **real** handoffs (own PRs, high-quality OSS PRs) | **Not done.** No repository access and no real PRs of the author's to survey. The 9 entries are synthetic and labelled so. |
| Human-annotated expected claims/verdicts for 20+ | **Not done.** 33 claims are annotated across 9 entries; the spec wants 20+ entries. |
| ≥5 expected CONTRADICTED, ≥5 UNSUPPORTED, ≥3 all-five-type entries, ≤50% synthetic | **Not met.** 3 CONTRADICTED, 11 UNSUPPORTED, 0 all-five-type, 100% synthetic. `reportDiversity` prints each shortfall on every run. |
| Run v1.0 against the set, record raw output, classify divergences (2.3.2) | **Not done.** Requires live Gemini calls through Firebase AI Logic with a real API key and a Firebase web app context. No key here, and it is a billed call. |
| Actual metric numbers for v1.0/v1.1/v1.2 and the promote/rollback decisions | **Not done.** No numbers exist to compare, so no version is promoted. `CHANGELOG.md` says "pending evaluation" for v1.1 and v1.2 and they ship disabled. |

**Consequence, stated plainly:** the Phase 2 exit targets (F1 ≥ 0.80, claimType
≥ 0.85, overall ≥ 0.75, CONTRADICTED precision ≥ 0.90, SUPPORTED precision ≥ 0.85)
are **not met and not known**. The gate that checks them works and, run against the
only data available, returns **FAIL** on two counts. That is the correct output for
this state, not a bug.

The spec's instruction for a missed target is to document which failure modes
persist, surface them as known limitations, and prioritise them in Phase 3 — never
to silently proceed. §7 does that.

### What the replay file is, and is not

`eval/replay-v1.0-baseline.json` is a **hand-authored** prediction set for the 9
seed handoffs. It is not model output. It exists to prove the scoring pipeline
computes what it claims to and to establish the shape of a scorecard. The
CHANGELOG says so in the entry itself, because a scorecard with a version number on
it is exactly the artifact someone later quotes out of context.

It does already show one real thing: the replay never returns CONTRADICTED or
STALE even where the evidence clearly refutes the claim (2 of 4 tests failing; a
failed `TestBackoffCapped`). SUPPORTED recall 100% against SUPPORTED precision
73.7% is the signature of **anchoring on a claim-shaped evidence summary** — C3 —
and **C1 (false SUPPORTED) is the critical failure in the taxonomy and it is
already present**. Whether the live model does the same is what the 20-entry run
has to answer.

---

## 6. Failure-mode taxonomy (2.3.2)

Recorded here as the shared vocabulary the harness output is classified in.

**Extraction**

| Code | Failure | Detected as |
|---|---|---|
| E1 | over-extraction: claims the handoff does not assert | false positives |
| E2 | under-extraction: assertions missed | false negatives |
| E3 | wrong claimType | `typeMismatches` |
| E4 | granularity mismatch: one claim split in two, or two merged | one FP + one FN on the same sentence |
| E5 | rephrasing that drops hedging ("should be fine" → "is fine") | `verdictMismatches` where truth is softer |

**Classification**

| Code | Failure | Detected as |
|---|---|---|
| C1 | false SUPPORTED — the critical one | SUPPORTED precision |
| C2 | false CONTRADICTED | CONTRADICTED precision |
| C3 | anchoring on the evidence-summary wording | SUPPORTED recall ≫ precision |
| C4 | UNKNOWN overuse | UNKNOWN share of total predictions |

E4's signature — one false positive and one false negative on the same sentence —
is why the harness reports `falsePositiveTexts` and `missedTexts` side by side
rather than only aggregate counts. The aggregate cannot distinguish E4 from one
spurious claim plus one missed claim elsewhere.

## 7. Known limitations to carry into Phase 3

1. **C1 (false SUPPORTED) is unmeasured on a real model and is the highest-risk
   failure.** The seed replay exhibits it. Priority 1 in Phase 3.
2. **No dataset entry contains a claim of all five types**, so the "≥3 handoffs
   covering all five claim types" requirement is unverified by construction.
3. **The seed set is 100% synthetic and 9/20 in size.** Metrics computed on it
   would be legitimate arithmetic over an illegitimate sample — which is why none
   are quoted.
4. **STALE has 2 annotated claims.** Enough to exercise the code path, nowhere near
   enough to know whether the staleness prompt note changes model behaviour. It is
   an untested hypothesis about model behaviour, not a validated feature.
5. **`claim_extraction_prompt_version` still selects v1.0.** v1.1 and v1.2 exist,
   are unit-tested for registry integrity, and have never been run against a
   model.
6. **Thresholds are ±`>` not `≥`:** exactly 7 days is not stale. Documented in the
   code; recorded here because a boundary nobody wrote down is a boundary someone
   later "fixes".
