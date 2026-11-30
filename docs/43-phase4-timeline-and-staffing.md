# 43 — The Phase 4 timeline, and what of it is a commit

§4.7–4.10 are planning sections. §4.7 is a six-month calendar, §4.8 is a
staffing table, §4.9 is a risk register, §4.10 is an exit state. None of them
is code, and none of them can be *satisfied* by code — Month 4's deliverable is
"ICP document v1.0 published", which is a document about real GTM Designers, and
this repository contains no users.

So this page does the only honest thing available: it separates the deliverables
that are **built**, the ones that are **decided but not built**, and the ones
that no commit can produce, and it records where the calendar and the actual
dependency graph disagree.

---

## 1. §4.7's deliverables against the repository

Legend: **built** = code exists and is tested in this repository · **partial** =
some of it exists · **no code can do this** = an operational or market act.

| Month | Deliverable | State | Where |
|---|---|---|---|
| 4 | Retention cohort analysis complete | **built** | `pmf-measurement.ts`, `segmentation.ts` |
| 4 | ICP document v1.0 published | **no code can do this** | `docs/36` is the framing, not the document |
| 4 | Narrowing actions identified | **no code can do this** | — |
| 5 | Pre-loaded sample handoff shipped | **built** | `WelcomeStep.tsx` "Start with sample data first" |
| 5 | Onboarding optimized for aha | **built** (tour, sample path, `aha.ts` measurement) | `components/onboarding/`, `aha.ts` |
| 5 | Weekly summary email system live | **built** | `weekly-summary.ts`, `userPreferences` rules |
| 5 | Verification history UI live | **built** | `HistoryScreen.tsx`, `chart-data.ts` |
| 5 | VS Code extension shipped | **built** | `packages/vscode-extension`, 24 tests |
| 6 | GitHub App live (PR link → auto-fetch diff) | **built, one open hole** | `github-app.ts` — see §4 |
| 6 | Sean Ellis survey deployed | **built, not wired** | `SeanEllisDialog`, `firebase-layer/src/pmf.ts` |
| 6 | First quarterly PMF measurement | **built, no data** | `pmf-dashboard.ts` |
| 6 | Android scaffold + Firebase | **built, not compiled** | `apps/android/` — `docs/41` |
| 7 | Monthly override analysis cycle | **built, one cron short** | `export-overrides.ts` is monthly; analysis is manual |
| 7 | Prompt revision via Remote Config | **built** | 13 keys incl. 2 prompt/model versions, `shared-types/src/remote-config.ts` |
| 7 | Android three-layer pipeline | **partial** | Layers compiles for the ABI; UI uncompiled |
| 7 | Golden set at ~80 entries | **50** | `golden-set/v1.json` (50: 15/15/10/5/5) |
| 8 | Android beta to retained users | **no code can do this** | — |
| 8 | Confidence thresholds per claim type | **built** | `escalation-thresholds.ts`, keyed per claim type |
| 8 | iOS scaffold + Layer 2 static lib | **built, not linked** | `apps/ios/` — no macOS |
| 9 | iOS beta | **no code can do this** | — |
| 9 | Second Sean Ellis survey | **built** | quarter-keyed, so the second quarter is a new sample |
| 9 | Full PMF measurement | **built** | three metrics + gate |
| 9 | Gate decision | **built** | `evaluatePhase4Gate` |

**What this table says:** the *engineering* of Phase 4 is essentially complete.
Every row that is not "no code can do this" is built or partially built. The
rows that remain are three market acts (publish an ICP, run two betas, decide a
gate), one wiring job, two compile jobs blocked on missing toolchains, and one
30-entry golden-set extension.

That is a useful thing to know at submission time and a dangerous thing to
believe: the table measures *deliverables*, not *outcomes*. §4.10's exit state
is "PMF evidence — real numbers from real users, not projections", and every row
in the middle column can be green with zero users.

---

## 2. §4.7's calendar is not the dependency graph

The timeline orders work by month. The code has dependencies that do not respect
that order, and three of them run backwards.

### 2.1 Month 6 ships the survey; the sample it needs arrives in Month 9

§4.6.2 requires **n ≥ 40** before the Sean Ellis score is "reliable", and
`pmf-gate.ts` already emits a caveat below 25. Month 6's first measurement
therefore cannot be a *measurement* — it is a rehearsal of the instrument. The
timeline treats Month 6 and Month 9 as two samples of one instrument; they are
the first two of three (a third would be Month 12, which the plan only reaches
if the gate fails).

This is fine, and it is worth stating in the decision record: **Month 6's
number should be archived and not argued about.** A 36% from twelve respondents
is a signal to go interview the "somewhat disappointed" users, which is exactly
what 4.9's Sean-Ellis-stuck mitigation says to do.

### 2.2 Month 5's onboarding optimisation needs Month 4's ICP, which needs a cohort

Onboarding cannot be optimised for the aha moment without knowing which cohort
the aha belongs to. `aha.ts` computes `first_verification_completed` across all
users; segmenting it by ICP is Month 4's job, and Month 4's job needs a cohort
of users that Month 5 has not yet retained. At 50 teams the month-4 cohort
analysis is over a sample where one team is 2%.

4.9 lists this as a risk ("the 50-team sample may be too small for segment
analysis") with the mitigation "broaden the beta to 100+ teams before
concluding". That mitigation moves the schedule, not just the conclusion: at 100
teams the cohort analysis in Month 4 is measurable, and at 50 it is anecdote.
**The risk register and the timeline contradict each other** and the register is
right.

### 2.3 Month 8's Android beta depends on Month 6's scaffold compiling

`docs/41` records that the Android app is written but has never been compiled:
this environment has a JDK and no Android SDK. The Rust layer it calls is
verified — the `.so` builds, exports the right symbols, and the JNI contract is
proven from a real JVM against the host build. The Compose UI, the Firebase AI
Logic wiring, and ARM device behaviour are not.

A Month 8 beta on a Month 6 scaffold that has never been built once is a
four-week integration risk compressing into a two-week slot. The mitigation from
4.9 (cloud fallback) is the right one, and it is already the design: without
`firebase-ai-ondevice`, `PREFER_ON_DEVICE` silently resolves to cloud, which
means the fallback path is the tested one.

---

## 3. §4.8's staffing claim, checked against the architecture

4.8 asserts the team is small because of the shared architecture: "one Rust
parser, one Firestore schema, one set of Cloud Functions, one set of prompts."

The architecture does support the claim, and the evidence is countable:

| Claimed shared | Count | Where |
|---|---|---|
| One Rust parser | 1 crate, 4 targets | `packages/evidence-parser` — `docs/41` |
| One Firestore schema | 13 collection paths | `firestore.rules` |
| One set of Cloud Functions | 6 callables/schedules | `functions/src/index.ts` |
| One set of prompts | 13 Remote Config keys, 2 of them prompt/model versions | `shared-types/src/remote-config.ts` |
| One metrics package | 17 modules | `packages/beta-metrics/src` |

What the table does **not** show is the cost the sharing imposes, and 4.8's
estimate should be read against it:

- **The Rust boundary is where the bugs are.** §4.5 found three: a null `jstring`
  that broke "null means empty" across the JNI boundary, `System.loadLibrary` in
  a `companion object` caching its own failure, and optional dependencies
  entering the wasm feature graph even when the module was `cfg`'d out. One
  shared parser means a single fix, but it also means the *platform engineers*
  each need Rust-adjacent skills or a dependency on the 0.5 FTE Rust engineer.
- **Two mobile apps are two UI codebases.** Jetpack Compose and SwiftUI share
  nothing. The 4.8 table budgets 1.0 + 1.0 for them, which is honest; what is
  not reflected is that both are *uncompiled* here, so both estimates are
  unvalidated.
- **The 0.5 FTE Rust engineer is on the critical path for two platforms at
  once.** Month 6's Android work and Month 8's iOS static lib both need
  `cargo-ndk` / `cargo-lipo` targets. At 0.5 FTE that is a scheduling
  constraint the table shows as a fraction.

None of this contradicts 4.8. It says the total is right and the *shape* is
riskier than the total suggests: five of the seven roles converge on one
boundary in Months 6–8.

---

## 4. §4.9's mitigations, checked one by one

Three of the seven mitigations are instrumentation claims, which means they are
checkable. They were checked.

| Risk | Mitigation | State |
|---|---|---|
| ICP shows no segment retains | Broaden beta to 100+ before concluding | **operational** — and it moves the timeline (§2.2) |
| Apple Foundation Models API changes | Cloud-only first, on-device later | **already the design** — `PREFER_ON_DEVICE` falls back, `docs/41` |
| Gemini Nano coverage too low | Track `nano_available` to measure coverage | **built** — `nano_available` is a live user property in `analytics.ts` |
| Override data insufficient | Supplement with 👍/👎; treat thumbs-down as soft override | **partial, and the spec's version would corrupt a number** — §4.1 |
| Sean Ellis stuck at 30–35% | Interview the "somewhat disappointed" users | **operational**; the instrument to find them is built |
| Retention drops as base grows | 28-day cohort is the primary metric | **built** — `gateRetentionRate` reads cohort only |

### 4.1 The thumbs-down mitigation contradicts `verdict-feedback.ts`

4.9 says:

> Treat thumbs-down as a soft override signal even without verdict correction.

`verdict-feedback.ts` argues the opposite, at length, and the argument is
correct:

> A 👎 is NOT a correctness label. […] Feeding 👎 counts into an accuracy
> denominator would produce a number that falls when the product gets better at
> disagreeing with people.

The code enforces this: `isAccuracySignal()` returns true only for the two
reasons that are claims about the model's reading of the evidence, and
`computeVerdictFeedback` reports thumbs-down **rates** per verdict, source, and
claim type — never an accuracy figure.

So the mitigation is half-built, and it is the safe half:

- **Built:** thumbs-down is captured with a reason, attributed to a verdict, and
  broken down by verdict/source/claim type. That is enough to answer "where
  should we look" and it is already attributable to a specific claim.
- **Not built:** any promotion of a thumbs-down into the override corpus or the
  golden set. Nothing in `functions/` or `firebase-layer/` routes feedback into
  the prompt-improvement loop.

**The distinction that makes the mitigation workable:** a thumbs-down can be a
*candidate generator* — "this claim is worth a human looking at" — without being
a *label*. The corpus grows by someone reviewing the candidate and assigning a
verdict, which is the only way ground truth enters. Written that way, 4.9's
mitigation and `verdict-feedback.ts`'s warning are both satisfied; written as
"feed thumbs-down into the override data", the second is violated and the
accuracy number Phase 3's gate rests on becomes unfalsifiable.

That is the design constraint for Phase 5's first week, and it is recorded here
because the mitigation as written reads as an instruction to do the unsafe
thing.

---

## 5. §4.10's exit state: what is measurable, what is not

§4.10 lists six things Phase 4 leaves behind. Each is restated below as the
question a reviewer should ask, because the original list reads as a status
claim when it is a target.

| §4.10 says | The question that decides it | Machine-checkable? |
|---|---|---|
| A named, specific ICP | Can you name the team size, trigger, and handoff type without saying "developers"? | No |
| A measured, optimised retention loop | Did the cohort retention rate rise over two consecutive months? | **Yes** — `analytics/retention/weeks` |
| Workflow integrations | Does a PR link produce a classified handoff with no paste? | Partly — `fetchPRData` exists, unverified end-to-end |
| A prompt improvement system | Did an override change a prompt and did the golden set stay green? | **Yes** — `export-overrides` + `golden-set` |
| Three platforms | Did the Play Store listing and the App Store listing both ship? | No |
| PMF evidence | Are all three green on real users for one period? | **Yes** — `evaluatePhase4Gate` |

Three of the six are decidable by a query. That is a better ratio than most
exit criteria, and it is worth noting that all three of the decidable ones were
built in 4.6 and 4.4 — the measurement arrived after the deadline it was meant
to inform, which is the normal shape of this problem and the reason the gate is
worth building even though Phase 4's *evidence* cannot be produced here.

---

## 6. What is not in this repository, stated plainly

- **No users.** The beta directories (`beta/`) contain `.synthetic.json` files
  only. Every metric in this package is tested against fixtures built by hand.
- **No ICP v1.0.** `docs/36` is the analysis of what an ICP would have to
  measure; it is not the document, because the document describes a segment of
  people who are not in this sandbox.
- **No deployed functions.** Six callables are type-checked; none has run
  against Firestore beyond the rules emulator.
- **No compiled mobile apps.** `docs/41` states this; it remains true.
- **No PMF numbers.** Everything in §4.6 computes correctly and has no input.

The submission claim is therefore *implementation of the measurement system*, not
*measurement*. Saying anything else would be the one failure mode this project
has consistently refused.
