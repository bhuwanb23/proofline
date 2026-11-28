# 32 — Override Rate & NPS: the two beta quality signals

> 3.3.4 and 3.3.5. Both arrived with definitions that do not survive contact with
> the database; the corrections are below and they are not cosmetic.

---

## 1. 3.3.4 — Override rate

`packages/beta-metrics/src/override-rate.ts`.

### 1.1 The spec's formula is not computable as written

The spec says:

```
Override Rate = (human-override Firestore updates) / (total AI-generated verdicts)
```

and instructs a daily job to count claims whose `verdictSource` changed
`cloud` → `human_override` in the last 7 days, divided by total claims created in
the same period.

I checked this against the actual schema before implementing it. `verdictSource`
really does transition `cloud` → `human_override` (the rules require exactly
that on the override path), so the field is right. Three things around it are
not.

**Problem 1 — the numerator counts updates, not claims.**

A user who overrides a verdict, reconsiders, and overrides again produces two
"human-override updates" for one claim. The rate can exceed 100%, which is the
result that gets capped in a dashboard and hides a bug. The module counts
**claims** whose current source is `human_override`, so each contributes once.

**Problem 2 — the denominator includes claims that were never graded.**

"Total claims created" counts claims whose classification is still running, or
failed, or was lost — those have `verdictSource: null`. They are not AI-generated
verdicts. Including them **dilutes the rate toward zero exactly when the system is
struggling**, which is the worst possible moment for a quality metric to flatter
itself.

**Problem 3 — the two windows are different windows.**

"Overridden in the last 7 days" over "created in the last 7 days" mixes cohorts.
A claim created on day 1 and overridden on day 9 sits in the numerator and not
the denominator. When usage grows the rate reads low; when it shrinks it reads
high — for an unchanged product. That is enough to send someone to re-tune a
prompt that was never the problem.

The module cohorts by `createdAt` on **both** sides. A claim is in the period or
it is not, and it is on exactly one side of the fraction.

### 1.2 What it produces

| output | what it is for |
|---|---|
| `overall` | the headline number and the gate |
| `byClaimType` | "which type has the highest override rate" — the spec's first triage step |
| `byAiVerdict` | "which verdict is overridden most" — grouped by the **AI's** verdict |
| `transitions` | `SUPPORTED->UNSUPPORTED ×12`, sorted. A pair names a failure mode; a count does not |
| `worstClaimType` / `worstAiVerdict` | where to point the prompt work |
| `window` | echoed into the stored document so the number is reproducible |

`byAiVerdict` groups by `originalVerdict`, not by the current verdict. For an
overridden claim the current verdict is the **human's**, so grouping by it
answers a different question — which verdict people replace things *with*,
rather than which verdict of ours gets replaced.

### 1.3 Two reporting rules that exist to stop the number lying

**Null at zero, never 0%.** A bucket with no claims has an *unknown* rate.
Reporting 0% makes a new claim type look perfect and a retired one look like a
catastrophe, and the fix people reach for is to remove the bucket from the
chart — which is how a product talks itself into a worse one.

**Small samples are labelled, not suppressed.** Below 30 graded claims a bucket
is marked `confident: false` and the Discord post carries a note. Suppressing
data is its own dishonesty; printing a 1-of-2 rate next to a 40-of-300 rate
without comment invites a comparison that means nothing.

### 1.4 The gate has three states, not two

```ts
overrideGate(overall) // "pass" | "fail" | "insufficient_data"
```

Below 30 graded claims the answer is `insufficient_data`, not `pass`. A beta with
nine claims has not demonstrated a 15% override rate; it has demonstrated
nothing, and calling that a pass is how a gate becomes decorative. The spec's
escalation procedure — break down by type, run the failure mode against the
prompt dataset, bump Remote Config — should not be triggered by nine claims
*either*, which is what the third state prevents in both directions.

### 1.5 The Monday Discord post

`formatWeeklyPost` produces the `#roadmap` message. It always prints the
denominator:

> **Override rate: 14.1%** — 9 of 64 AI verdicts corrected by a human.
> Target: under 20.0%. Status: within target.
> Most corrected claim type: `review_status` at 33.3% (3/9).
> Most common correction: `SUPPORTED->UNSUPPORTED` ×5.

"14%" is unfalsifiable. "9 of 64" can be argued with — and an argued-with number
is the entire point of posting it publicly.

### 1.6 The query needs indexes that did not exist

The daily job queries the `claims` collection group across every handoff.
There was no collection-group index on `claims` at all, so the query would have
failed at runtime with `FAILED_PRECONDITION` — not at build time, and not in any
test.

Added to `firebase/firestore.indexes.json`:

- `claims (createdAt, verdictSource)` — the numerator and denominator
- `claims (createdAt, claimType)` — the type breakdown
- `claims (createdAt, verdictSource, claimType)` — the breakdown restricted to graded claims

### 1.7 What is NOT built

**The scheduled Cloud Function.** There is no `onSchedule` function in
`functions/src/index.ts` — the codebase has no scheduler dependency and no
scheduled job of any kind. The computation is a pure function with 19 tests; the
daily job that queries Firestore, calls it, and writes `analytics/accuracy` is
not written.

That is the honest boundary of this step: the arithmetic is done and tested, the
scheduled trigger and the Firestore read are not. Writing the job without a
deployed project would produce code that cannot be run, and the query shape is
the part most likely to be wrong in a way only a real database reveals.

---

## 2. 3.3.5 — NPS

### 2.1 The scoring already existed

`computeNps` in `packages/beta-metrics/src/metrics.ts` already implements the
standard banding (9–10 promoter, 7–8 passive, 0–6 detractor) with exact integer
arithmetic and a `responseRate` that reports `null` at zero teams. It is tested.

What was missing is the **capture side**: no document shape, no rules, no write
path. That is what this step adds.

### 2.2 The document id is the round — and that is load-bearing

The spec says `users/{uid}/nps/{surveyId}`. The obvious `surveyId` is a random
id from `addDoc`.

That is wrong here, because the survey is shown **on sign-in**. A user who
ignores it and signs in again is shown it again. With a random id, each showing
can become its own response:

- user answers 3, then 9, then 6
- three documents, and the score is whichever they happened to submit last
- a score that depends on how many times someone logged in is not a measurement

So `surveyId` is the round — `mid` or `final` — and the document is **created
once** (`allow update, delete: if false`). A second submission collides with the
first and is denied.

**This has a real cost and the UI has to pay it:** a user who taps 3 by accident
cannot correct it. So the interface must not write on the score tap. It shows the
follow-up question (or a "Skip" for passives) and writes on that second
confirmation. The rules enforce the invariant; the UI's job is that the user
never notices it.

### 2.3 A field the spec's shape needed

The spec lists `score, followUpText, surveyRound, timestamp`. But it asks
**two different questions**:

- detractor: *"What's the main thing that would need to change for you to
  recommend Proofline?"*
- promoter: *"What's the specific thing Proofline does that you'd tell another
  team about?"*

These are read by different people for different reasons — detractor answers
become the roadmap, promoter answers become the marketing copy. Merging them into
`followUpText` alone means every future reader re-derives which question a
sentence answered.

So `followUpKind: "detractor" | "promoter" | null` is added, and the rules
enforce that it agrees with the score:

| score | `followUpKind` |
|---|---|
| 9–10 | `"promoter"` or absent |
| 7–8 | must be absent (asked neither question) |
| 0–6 | `"detractor"` or absent |

A promoter answering the detractor question is a client bug — and it is the kind
that puts a sentence in a marketing deck that the person never said. The rules
deny it. Written as implications rather than conjunctions, for the same reason as
3.3.1: a conjunction already excludes the null case, so the enum would never be
evaluated and would be dead while looking correct.

### 2.4 Rules summary

`match /users/{uid}/nps/{surveyId}`:

- read: own only
- create: own only; `surveyId in ['mid','final']`; `surveyRound == surveyId`;
  score an integer 0–10; `createdAt == request.time`; `followUpText` ≤ 1,000;
  band/kind agreement; `hasOnly` five keys
- update, delete: denied

17 new rules tests (89 total in `packages/security`), mutation-checked: removing
the passive clause fails exactly the passive test, neutering the promoter clause
fails exactly the promoter/detractor test.

### 2.5 The follow-up is truncated on the write path

`submitNpsResponse` slices `followUpText` at 1,000 characters before writing.
The rules cap at 1,000 and a longer string is a `PERMISSION_DENIED`, which the
user experiences as their survey quietly not saving after they wrote a paragraph.
A length limit belongs on the path that writes the document, not on whichever
textarea remembered to set `maxLength`.

### 2.6 What is NOT built

**The survey UI.** There is no modal. `submitNpsResponse` exists and is tested;
nothing calls it. The spec's timing ("week 4 for Waves 1–2, week 8 for all") is
also not implementable as a client decision — see the next section.

---

## 3. The scheduling problem neither spec solves

Both specs depend on **when** something happens, and the client cannot know it.

**NPS timing.** "Week 4: Wave 1 and 2 users only." The client does not know which
wave a team is in — `beta_wave` is screening-form data that never reaches the
browser (see docs/31 §4.2, where the same gap removed a user property). Nor does
it know the team's start date. A modal that fires on sign-in at week 4 requires
the app to know both.

**Override rate timing.** A daily job needs a schedule, which means the Blaze
plan or a manual trigger.

The clean solution to both is the same and it is **server-side**: a scheduled
function reads each team's cohort from the screening data, decides who is due a
survey, and writes a `users/{uid}/npsRequest` flag (or sets a Remote Config
user-attribute). The client then renders the modal when the flag is present — no
date arithmetic in the browser, and no `beta_wave` in the client bundle.

That is a design note, not an implementation. Both halves are blocked on the same
missing piece: **no Firestore project and no scheduler are deployed**, so there is
nothing to write the flag and nothing to run the daily job.

---

## 4. Test counts

| suite | before | after |
|---|---|---|
| `packages/beta-metrics` (override rate) | 73 | **92** |
| `packages/security` (NPS rules) | 72 | **89** |
| `packages/firebase-layer` (NPS write + rules agreement) | 251 | **260** |
| `packages/shared-types` (NPS schema) | 86 | 86 |

The rules-agreement test lives in `firebase-layer`, not `security`, because
`packages/security` has no `@proofline/shared-types` dependency — the same class
of gap as the missing `firebase` devDep found in 3.3.1. It is the one file that
holds both the payload builder and the rule constraints, and putting it in the
package that already depends on both avoided adding a dependency purely to
discover a mismatch.

Mutation testing on the rules: 2 mutations, 2 caught, each by the specific test
that covers it.

---

## 5. Honest status

| item | state |
|---|---|
| Override rate computation | **done**, 19 tests, pure function |
| Override rate Firestore query | needs 3 new indexes — **added**, unverified against a real database |
| Override rate scheduled job | **not written** |
| `analytics/accuracy` document | **not written** |
| Weekly Discord post formatter | **done**, tested |
| NPS scoring | already existed in `beta-metrics` |
| NPS document schema + rules | **done**, 11 rules tests, mutation-checked |
| NPS write path | **done**, 6 tests |
| NPS modal UI | **not written** |
| NPS scheduling (who, when) | **blocked** — needs server-side cohort data |

The pattern across 3.3.3, 3.3.4 and 3.3.5 is the same and worth naming: the
**decision logic is built and tested, and the plumbing to a live Firebase project
is not**. Every number in these three documents is a computation that has been
run against fixtures; none has been run against a real user's data, because there
is no deployed project to hold any.

**Coverage is not evidence.**
