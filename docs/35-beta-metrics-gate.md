# 35 — Beta metrics and the decision gate

> 3.6. The measurement instrument existed before this phase started
> (`packages/beta-metrics`, 118 tests). 3.6 added the gate on top of it, and in
> the process found that **every analytics event in the product was catalogued
> and none were emitted.**

---

## 1. What was already there, and what was not

`packages/beta-metrics` shipped through Phases 3.1–3.3: `computeActivation`,
`computeRetention` (with `retentionByWave`), `computeNps`, `computeFeedback`,
`computeAccuracy`, `computeOverrideRate`, and `decide()` over pre-registered
`THRESHOLDS`.

So 3.6 was not a build-from-scratch. What it added:

| Spec section | Status before 3.6 | Now |
|---|---|---|
| 3.6.5 weekly report format | prose spec only | `formatWeeklyReport()` |
| 3.6.6 four-tier gate | binary GO/ITERATE only | `evaluatePhase3Gate()` |
| 3.6.6 completion checklist | prose checkboxes | `PHASE3_CHECKLIST` (data) |
| 3.6.6 public decision post | prose instruction | `formatDecisionPost()` |
| 3.6.3 activation funnel | **events never emitted** | instrumented §2 |

---

## 2. The finding that matters: every event was catalogued, none were emitted

3.6.3 computes activation from a Firebase funnel:

```
Event 1: login (auto-collected)
Event 2: handoff_verification_started
Event 3: verification_completed
```

Grepping for emit sites:

```
handoff_verification_started: 0
verification_completed:       0
claims_extracted:             0
verdict_received:             0
verdict_overridden:           0
… all 17 events:              0
```

**All seventeen events in the 3.3.3 catalog had zero emit sites.** The catalog,
the typed param maps, the inert-analytics fallback, the queue — all of it was
real and tested. Nothing ever called `emit()` in the app.

This is worth stating plainly: **the analytics layer was a well-tested
instrument that nothing was wired to.** docs/31 §1 already admitted the module
was "inert in production today", but attributed it to a missing
`VITE_FIREBASE_MEASUREMENT_ID`. That was half the story. The other half is that
even with a measurement ID, no code path would have called it.

Found by grepping for emit sites rather than trusting the catalog — the same
method that found the missing `importCache` rules and the `defineSecret` error
in docs/33.

### 2.1 What was wired in 3.6

Five events, at the points where each is true:

| Event | Site | Why there |
|---|---|---|
| `handoff_verification_started` | `useHandoffVerification`, after validation | A run rejected for empty input is not a start |
| `claims_extracted` | after `extractClaims` resolves | Extraction is where the funnel leaks |
| `verification_completed` | after the last verdict is stored | A failed run must not count as activation |
| `verdict_overridden` | `VerifyScreen.handleOverride`, after the write | An override that did not persist is not a disagreement |
| `handoff_import_used` | 3.4's import panel | — |

Each is wrapped in `try/catch` with a comment saying analytics must never break
the feature it measures. That is not defensive habit; a metrics layer that can
fail a verification is a metrics layer that will be removed the first time it
does.

**Ten events remain unwired** (`device_model_initialized`, `evidence_parsed`,
`session_start_with_prior_handoffs`, `new_handoff_started`, `handoff_exported`,
`evidence_drawer_opened`, `extraction_failed`, `classification_failed`,
`wasm_parse_error`, and the two feedback events are wired). They are not in the
3.6 gate, so they stay catalogued-but-unemitted and are listed in the checklist
as a blocker rather than quietly counted as done.

---

## 3. The spec's query has a bug 3.3.4 already fixed

3.6.1 says:

> Query Firestore for all handoffs with `status: "complete"`

`HANDOFF_STATUSES` is `["draft", "classified", "reviewed", "exported", "error"]`.
There is no `complete`. A query for it returns zero rows and a retention report
that says every team churned.

The gate avoids this entirely by consuming `BetaEvent` streams
(`verified`, `invited`, `opened`) rather than querying handoff documents. That
is also why `teamId` is on the event: the spec's "group by `ownerUid` → map to
team via `users/{uid}/teamId`" needs a join that does not exist, and storing the
team on the event removes it.

3.6.2's override query has the cohort bug 3.3.4 corrected: numerator by
`updatedAt`, denominator by `createdAt`, so a claim created ten days ago and
overridden yesterday lands in the numerator only and the rate can exceed 100%.
`phase3-gate.ts` does no counting of its own — it consumes
`computeOverrideRate`'s output, so there is exactly one definition.

---

## 4. The gate: four tiers, and the order they are checked in

3.6.6's listing puts the STOP condition **last**:

```
IF Retention ≥ 60% AND Override < 20% AND Activation ≥ 70% AND NPS ≥ 30 → PROCEED
IF 3 of 4 met AND 4th within 10%                                        → PROCEED WITH PLAN
IF 2 or fewer met                                                        → EXTEND
IF Retention < 30% AND NPS < 0                                           → STOP
```

Implemented in that order, a cohort with 20% retention and NPS −10 would hit the
"2 or fewer met" branch and be told to extend — the stop sign would never be
read. **STOP is checked first here**, because a stop condition a nearer branch
can shadow is decoration.

Then insufficient data, then 4/4, then 3-of-4-close, then extend.

### 4.1 "within 10%" is ambiguous, and the ambiguity changes the decision

| metric | target | −10% relative | −10 points |
|---|---|---|---|
| retention | 60% | 54% | 50% |
| activation | 70% | 63% | 60% |
| NPS | 30 | 27 | 20 |

Ten percentage points on retention and seven on NPS — enough to flip a real
cohort between PROCEED_WITH_PLAN and EXTEND. **Relative is used**, because it
means the same thing on every metric including one as unnatural as NPS: "within
a tenth of the bar" is coherent, "−10 points on a −100…100 scale" is arbitrary.
Recorded as a deviation rather than picked silently.

### 4.2 The retention measure is weekly-active, not week-2 survival

3.6.1's target is "≥60% of active teams verify at least once per week in Weeks
5–8". The spec's own sample report prints both numbers and then compares the
weekly-active one (58%) to the 60% bar.

`computeRetention` measures week-2 **survival** — a different question with a
different denominator. Reusing it for this gate would have reported 66% where
the real number was 60%, which is a pass versus a tie.

So `weeklyActiveTeams` is averaged across the window, and the fallback to
`retention.rate` carries a caveat saying it is a different measure. Two tests
pin the difference: one where the mean fails and a single peak week would
have passed (50, 10, 10, 10 → 20%), one where the mean is short of the bar
despite a 90% week-2 retention figure.

### 4.3 NPS is blocking here and not in `decide()`

`decision.ts` argues NPS should be informational — with ~50 teams a handful of
responses cannot carry a gate. That argument is still right. But 3.6.6 explicitly
gates on it, so it gates, and the caveat (response rate, response count) travels
with the verdict **always**, so a decision cannot cite an NPS of 60 from four
people without that being visible in the same sentence.

---

## 5. Two bugs found by running the thing, not by testing it

### 5.1 The weekly report crashed on a realistic cohort

`OverrideRateResult.byAiVerdict` is typed
`Record<OverrideVerdict, RateBucket>`. The real computation only produces entries
for verdicts that occurred, so a cohort with no STALE verdicts has `null` there.
`formatWeeklyReport` dereferenced `.rate` unguarded and threw a `TypeError`.

**The type said it could not happen; the type was wrong.** Found by running the
formatter against a realistic cohort rather than by writing another unit test
against the fixture I had invented. A regression test now passes the partial map
the type fails to describe.

### 5.2 Guessing at param shapes instead of reading the catalog

Writing the funnel instrumentation, I invented `diff_size`/`test_size` and a
`duration_ms` field that do not exist. The catalog declares
`input_length_chars`/`diff_length_chars`/`test_output_length`/`truncation_applied`
and six counts for `verification_completed`. tsc caught all of it.

The related mistake: I emitted `handoff_verification_started` before `const app`
was declared, and read `outcome.verdict` when the string is at
`outcome.verdict.verdict` (the guard decorates the response rather than replacing
it). Three compile errors from one paragraph of guessed code — the lesson is that
a typed catalog is only useful if you read it.

---

## 6. The checklist is data, and it says "not complete"

3.6.6 lists 26 checkboxes in prose. They live in `PHASE3_CHECKLIST` because a
checklist in a document is checked by whoever read it last, and this one decides
whether Phase 4 starts.

As of Phase 3 close: **10 done, 16 blocked.** Every blocked item carries a
reason, and a test asserts none is missing one.

The known blockers, with the phase that produced each:

- **Linear import** — needs a server-side token store (docs/33 §4)
- **GitHub Actions logs** — 403 unauthenticated (docs/34 §2)
- **CircleCI** — the spec's design puts the token in the client (docs/34 §3)
- **DebugView verification** — needs a live project; the module is inert without
  a measurement ID (docs/31 §1)
- **Weekly override rate on a schedule** — `computeOverrideRate` works;
  no `onSchedule` exists to run it
- **Beta items** — recruitment, interviews, week-8 report: the beta has not run

`complete` requires every box **and** a gate decision, per 3.6.6's own wording. A
phase where all the code shipped but nobody looked at the numbers is not
complete, and the signature makes that unrepresentable.

---

## 7. What a reviewer should check first

1. **`evaluateChecklist()` returning `complete: false`** — if this ever reads
   `true` without a beta having run, something is being marked done that is not.
2. **The STOP ordering** in `evaluatePhase3Gate` — checked first, not last.
3. **`weeklyActiveRate`** — the mean across the window, with the fallback caveat.
4. **`formatWeeklyReport`'s NPS line** — points, never percent. The specific bug
   `beta-report.mts` records is NPS 30 printing as "3000%".
5. **The emit sites** — `grep -rn 'name: "verification_completed"' apps/web/src`
   should return one hit. It returned zero for every event before this phase.
