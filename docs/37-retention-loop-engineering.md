# 37 — Retention Loop Engineering (4.2)

**Phase 4.2.** The aha moment, the shortened path to it, the curated sample, the
weekly summary, the history view, and the loop those four form.

This document records what was built, and — more usefully — the three places
where the spec asked for something the product could not honestly deliver, what
was done instead, and what it cost.

---

## 1. The four deviations, up front

### 1.1 Recharts → hand-rolled SVG

4.2.5 names Recharts for the stacked bar. Measured before adopting:

| | |
|---|---|
| `recharts@3.11.2` tarball | **1.99 MB**, 920 files |
| its direct dependencies | `@reduxjs/toolkit`, `react-redux`, `immer`, `reselect`, `eventemitter3`, `decimal.js-light`, `es-toolkit`, `use-sync-external-store`, `tiny-invariant`, `victory-vendor` |
| and `victory-vendor` pulls | `d3-array`, `d3-scale`, `d3-shape`, `d3-time`, `d3-timer`, `d3-ease`, `d3-interpolate` + 7 `@types/d3-*` |

That is **10 direct + 7 transitive dependencies** to draw four stacked
rectangles. `apps/web` carries 19 dependencies; the submission's stated budget is
27. Adopting Recharts spends roughly a third of the remaining allowance on a
component whose arithmetic is already in this repo.

`apps/web/src/components/history/StackedWeekChart.tsx` is ~90 lines of SVG with
**zero dependencies**, and the arithmetic Recharts would have hidden lives in
`apps/web/src/lib/history/chart-data.ts` with 17 tests.

**What is lost, stated plainly:** animation, responsive measurement (replaced by
a fixed `viewBox` — see the note in the component), library tooltips (replaced
with native `<title>`), and library accessibility semantics (replaced with
`role="img"` + a text summary beside the chart).

### 1.2 TanStack `useInfiniteQuery` → `useHandoffHistory`

Same reasoning, weaker. `useInfiniteQuery` is one function whose job is holding
`{pages, pageParams, fetchNextPage, hasNextPage}`. The hand-rolled hook is ~50
lines and exposes the same contract. It also has one behaviour the library
version does not state: **an empty filtered page must still advance the cursor**,
or "load more" refetches the same twenty rows forever. That is written down in
the hook, in `listHandoffPage`'s doc comment, and in a test.

### 1.3 The curated sample cannot produce the specified verdicts

4.2.3 asks the sample to produce **2 CONTRADICTORY, 1 SUPPORTED, 1 UNSUPPORTED**.
Three things make that impossible as written:

**(a) The parser emits counts, not code.** `parseEvidence` returns
`diffStats{filesChanged, insertions, deletions, filePaths, modulesTouched}` and
`testStats{passed, failed, total, failedTestNames}`. It does not emit added
source lines — that is the privacy boundary, not an oversight. So a claim about
*what the code does* ("rotation is implemented") **cannot be SUPPORTED by the
diff**. Only *structural* claims can. A sample promising a SUPPORTED verdict on a
behavioural claim is promising an atom the product refuses to mint.

**(b) The spec's own fixture description is self-contradictory.** It asks for
"3 files in src/auth" and simultaneously "adds token rotation to session.ts but
touches no refresh-token file". Verified against the real parser: touching only
`session.ts` yields `filesChanged: 1`. A claim of "three files changed" against
that diff is itself CONTRADICTED — so the spec's single input would produce two
contradictions from the same fact counted twice, not from two independent lies.

**(c) Verdicts are model output.** The juror is remote and guarded; a
low-confidence classification is *designed* to degrade to UNKNOWN. "This sample
produces 2 CONTRADICTORY verdicts" is a claim about a model's behaviour on the
day, not a property of the fixture. A tour that promises a badge and finds a
different one is worse than a tour that promises nothing.

**What was built instead** (`apps/web/src/lib/onboarding/curated-sample.ts`):
4 claims, 3 files under `src/auth`, 3-of-4 tests passing — the spec's *numbers* —
arranged so that:

| # | claim | evidence surface | outcome |
|---|---|---|---|
| 1 | "All unit tests are passing." | test summary arithmetic | **CONTRADICTED — deterministic** |
| 2 | "Three files were changed." | `filesChanged` | **SUPPORTED — deterministic** |
| 3 | "The refresh token rotation has been implemented and tested." | failing test *name* | **CONTRADICTED — by name** |
| 4 | "Deployed to staging." | none exists | **UNSUPPORTED** |

Claim 1 is a property of the text: it holds on every run, every model, with the
network down. That is the only part of "guaranteed contradiction" that can be
guaranteed, and it is guaranteed. Claims 2–4 are aimed at, and the tour reads the
*actual* distribution via `coverageFromCounts` (which already skipped overlays
whose target was absent) rather than vouching for it.

The Phase 1 fixture is **kept and untouched** — swapping it would invalidate the
demo video's numbers and `demo/e2e.test.ts`. The curated sample is a second
fixture with a different job, and the test asserts they are not the same text.

### 1.4 `evidence_drawer_opened` fires once per run, not once per open

The aha analysis splits teams by "did this happen in the first seven days". A
second and third open on the same handoff adds nothing to that split and would
let one enthusiastic run look like a habit. Fired on the first open, per
verification screen. If that judgement is wrong, the fix is a second event, not
a changed one.

---

## 2. 4.2.1 — the aha moment

`packages/beta-metrics/src/aha.ts`, 13 tests.

For each of the five candidates: split the cohort by "did E happen within 7 days
of **first use**", compare 4-week retention, report the gap. Widest gap = the
aha proxy.

**The method measures correlation, and the module says so.** For each candidate
the caveat is *specific*, because "correlation is not causation" in the abstract
is a sentence people skip:

- `first_evidence_drawer_opened` — direction is genuinely ambiguous; engaged
  teams may be the ones who bother to open it.
- `first_contradicted_verdict` — confounded by job: a team whose PRs contain
  more false claims gets more contradictions *and* may retain for unrelated
  reasons.
- `first_verdict_overridden` — two-sided; a wide **negative** gap points at the
  opposite fix, so it is reported rather than hidden.
- `first_handoff_exported` — downstream of a good result; possibly a symptom.
- `first_verification_completed` — the cohort itself; a large gap here means the
  cohort definition is wrong.

**Decisions worth recording:**

- **The window is measured from first use, not signup.** Signup is not in this
  data, and a team that signed up in week 1 and first verified in week 3 did the
  behaviour on day one *of using the product*.
- **Events before first use count as exposed.** A team that opened the drawer on
  the landing page then verified is the most early-exposed team there is;
  discarding negative offsets files them as "never opened the drawer".
- **`MIN_COHORT_PER_SIDE = 10`**, both sides. At n=10 the 95% CI on a 50% rate is
  roughly ±30 points — wider than any gap being looked for. A candidate with no
  exposures is reported as `unobserved`, i.e. *missing instrumentation*, not
  absence of behaviour.

### The instrumentation this required

Three of the five candidates had **zero emit sites** before this change:

| event | where it now fires | note |
|---|---|---|
| `verdict_received` | per claim, in the classification callback | records the **guarded** verdict, so a badge downgraded to UNKNOWN is recorded as UNKNOWN |
| `evidence_drawer_opened` | first open per run | carries verdict + claim type; a drawer on a CONTRADICTED verdict is a different behaviour from one on a SUPPORTED |
| `handoff_exported` | on **download** | not on copy — a copied string is indistinguishable from a glance |

`verdict_received` had to be emitted from the classification callback rather than
the render path for the same reason the existing tally is built there: it is the
one place that sees the post-guard verdict exactly once per claim.

---

## 3. 4.2.2 — the path to aha

The spec's audit list, and what was already true after Phase 3:

| step | before 4.2 | after |
|---|---|---|
| signup → sign-in | 1 click, Google | unchanged |
| 90s video | once, skippable, `ONBOARDING_VERSION` | unchanged |
| 3-step paste | **now optional** — "Try with sample data" pre-fills | unchanged, sample improved |
| wait | staged progress with real timings | unchanged |
| verdicts | appear while Stage 2 runs | unchanged |
| **auto-open drawer on first CONTRADICTED** | absent | **not implemented** — see below |

**Auto-open is deliberately not implemented.** Opening the evidence drawer
against the user's will at the moment of a contradiction is the single most
interruptive thing this product could do, and it fires at the exact moment the
user is reading the accusation. The alternative — a pulsing affordance on the
first CONTRADICTED badge — gets the same discovery without seizing the screen.
Recorded as a disagreement rather than quietly dropped.

**"Reduce mandatory fields"** was already done in 3.4 (test output optional).
**"Animate the three provenance badges"** — the badges animate on mount from
Phase 2.

---

## 4. 4.2.4 — the weekly summary

### What is code and what is deployment

| thing | where | testable |
|---|---|---|
| selection, week boundary, aggregation, body text | `packages/beta-metrics/src/weekly-summary.ts` | **yes**, 30 tests |
| the scheduled function | `functions/src/weekly-summary.ts` | no — needs an emulator |
| the cron expression | `onSchedule("0 9 * * 1", {timeZone:"Etc/UTC"})` | no — it is the deployment |
| Trigger Email extension | **not a dependency; not called** | no |

### The Trigger Email extension, exactly

Per 4.2.4, the SendGrid SDK and a custom mail service were rejected. The
extension (`firebase/firestore-send-email`) watches a `mail` collection and sends
whatever documents appear. This code writes:

```ts
db.collection("mail").add({
  to: email,
  message: { subject, text: summary.body },
  prooflineWeek: `${ownerUid}/${isoWeek}`,
});
```

The app therefore holds **no mail credentials**, and swapping the transport is an
extension reconfiguration rather than a code change. Console steps:

1. `firebase ext:install firebase/firestore-send-email`
2. Set `MAIL_COLLECTION` = `mail`, `SMTP_CONNECTION_URI` = your SendGrid
   credential (`smtps://apikey:SENDGRID_KEY@smtp.sendgrid.net:465`), `DEFAULT_FROM`.
3. Deploy functions: `firebase deploy --only functions:generateWeeklySummary`

### The bug the tests caught

The first draft derived the report window from the **run instant**. The job fires
Monday 09:00 — which is inside the ISO week that began seven hours earlier. It
would have scanned a nine-hour-old week, found nothing, and sent nothing. Every
week. Silently.

Fix: `selectWeeklyRecipients` takes an explicit `reportWeek` instant (the caller
passes `now − 1 day`, always the Sunday of the week being reported) and has **no
default**. The regression test asserts that passing the run instant instead gives
a different, empty answer — so a future "simplification" that defaults it fails.

### The IS0-8601 week, and why the label matters

`{isoWeek}` as the document ID is what makes the write idempotent: a retry
overwrites the same document instead of creating a second one and emailing twice.
`isoWeekLabel` is hand-implemented (nine lines) rather than pulling a fourth date
library in, and the test pins the case naive implementations get wrong:
**2027-01-01 is `2026-W53`**.

### Known limitation, recorded not hidden

The summary document is idempotent; the **`mail` document is not**. A retry at
the extension level could double-send. Fixing it needs a deterministic document
ID on `mail` plus the extension's dedupe behaviour, which is not guaranteed.
Flagged in the function's comments.

---

## 5. 4.2.5 — `/history`

Route added, header entry point, three regions.

### The schema change both 4.2.4 and 4.2.5 needed

`handoffs` had **no per-handoff verdict tally** — verdicts live only in the
`claims` subcollection. Both features need "how many contradictions did this
handoff surface", so:

- `HandoffSchema.verdictCounts` and `HandoffSchema.overriddenCount` added.
- Written once by `updateHandoffVerdictTally` when classification completes.
- 20 reads for a history page instead of 21, and a weekly job that does not scan
  every claim of every handoff.

A handoff with `classifiedCount: 0` is **not** "no contradictions" — it is "not
yet checked", and the chart draws it as neither.

### Pagination

Cursor on `createdAt`, `limit(20+1)` so "is there more" costs one extra read
rather than a second aggregation query.

The contradiction filter **cannot** be a `where` clause: Firestore allows an
inequality on one field, already spent on `createdAt`. So it filters client-side,
which means **a filtered page can be empty while matches exist further down**.
The cursor therefore advances from the *raw* page, not the filtered one. Getting
this wrong makes infinite scroll fetch the same page forever — tested.

---

## 6. 4.2.6 — the loop

```
        ┌─────────────────────────────────────────────────────────┐
        │                                                         │
        ▼                                                         │
   ┌─────────┐    ┌─────────┐    ┌──────────────┐    ┌────────────┐
   │ TRIGGER │───▶│ ACTION  │───▶│   VARIABLE   │───▶│ INVESTMENT │
   │         │    │         │    │    REWARD    │    │            │
   └─────────┘    └─────────┘    └──────────────┘    └────────────┘
        ▲                                 │                  │
        │                                 ▼                  │
        │                     ┌────────────────────┐          │
        └─────────────────────│  does the verdict  │◀─────────┘
             next handoff     │  fire this time?   │
                              └────────────────────┘
```

| beat | what it is | where it lives |
|---|---|---|
| **Trigger** | A PR is ready for review. The handoff is written anyway; the question is whether the claims survive. | external — the user's workflow |
| **Action** | Paste the handoff, diff, test output. 90 seconds to verdicts. | `/`, `useHandoffVerification` |
| **Variable reward** | *Not* a random reward, but a genuinely uncertain one: whether this handoff contains a contradiction is unknowable until the run finishes. A team that has been caught twice keeps running it. | `VerifyScreen` |
| **Investment** | Corrections accumulate. An overridden verdict is stored with the AI's original preserved, so the team's judgement compounds — and the weekly summary shows the corrections back to them. | `EvidenceDrawer` → `overriddenCount` → weekly summary |
| **Trigger (again)** | Monday's digest. "4 claims contradicted." The next PR is the next trigger. | `generateWeeklySummary` |

### Why the reward is genuinely variable, and why that is not a dark pattern

Variable reward is the mechanism behind slot machines, so it deserves the
distinction: the uncertainty here is **epistemic, not random**. The user is not
pulling a lever for a chance at a prize; they are finding out whether something
they were about to say was false. The uncertainty is in the world, not in the
machine — and the machine's answer is checkable, atom by atom, in the drawer.

If the aha analysis (§2) finds that `first_contradicted_verdict` **negatively**
predicts retention — plausible: being contradicted at work is unpleasant — the
loop is broken at the reward beat, and the finding points at the fix. That is
what the analysis is for, and it is why §2 refuses to *assume* the hypothesized
candidate is the winner.

---

## 7. Verification

| check | result |
|---|---|
| JS/TS tests | **1,036 / 1,036** (was 954) — beta-metrics 211, shared-types 86, evidence-parser 166, security 100, firebase-layer 336, web 97, functions 40 |
| Rust | 56 — untouched, no `.rs` changed |
| Biome | **0 errors**, 28 warnings (all `noNonNullAssertion`, test files only) |
| Typecheck | 0 across 5 packages |
| Docs | 24 pages, 0 broken |
| Mutations caught | aha: 2 (day-7 boundary, pre-use exclusion) · curated sample: 2 (file count, failure count) |

---

## 8. What is still open

1. **4.2.1 cannot run yet.** `aha.ts` is ready and tested, but the analysis needs
   a cohort that has been using the product for **four weeks**. No such cohort
   exists. Everything here is the instrument, not the reading — same position as
   Phase 4.1's `[NO DATA]` slots.
2. **Trigger Email is unverified in this environment.** The function writes the
   correct document shape; whether the extension delivers depends on a SendGrid
   key and a deployed project, neither of which exists here.
3. **The demo never shows `/history`.** The video script predates it.
4. **The rules suite is 105 tests, not 87.** The 18 new ones cover
   `userPreferences`, `weeklySummaries` and the denormalised tally, and they run
   against a live Firestore emulator rather than asserting the rule text. One of
   them was wrong on the first run: it asserted a client could not read its own
   weekly summary, which contradicted the rule as written. The **rule** was
   right — the history screen shows the user their own summary — and the test
   was corrected. Recorded because a rules test that fails in the safe direction
   is still a test that was wrong.
