# 42 — PMF measurement (4.6)

**Status:** built. The scoring maths already existed from Phase 3
(`packages/beta-metrics/src/pmf-gate.ts`, 19 tests); §4.6 added the measurement
layer — who gets asked, what counts as active, and how a response is classified —
plus the storage rules, the weekly function, and the dashboard.

This page records the four places where §4.6's text, implemented literally, would
have produced a number that was wrong or a gate that could not pass.

---

## 1. Four defects in the spec, and what replaced them

### 1.1 The retention query uses the wrong field

§4.6.3 defines "active this week" as:

> Count distinct `ownerUid` in `handoffs/` where `status == 'complete'` AND
> `createdAt` within the last 7 days

`createdAt` is when the handoff was **created** — when someone pasted a diff and
pressed go. §4.6.3's own definition of retained is "completed ≥1 verification",
so a handoff created eight days ago and completed this morning is a verification
completed this week, and the `createdAt` filter misses it. The user reads as
churned.

The document carries `createdAt` and `updatedAt` and **no `completedAt`**. For a
completed row, `updatedAt` is the completion instant: it is written on the status
transition, and `complete` is terminal. So `updatedAt` stands in.

**Residual inaccuracy, recorded rather than hidden:** a completed handoff that is
later reviewed or re-annotated gets a fresh `updatedAt` and counts as activity for
the week of the *edit*. That over-counts returned users. The correct fix is a
`completedAt` field written by the classification Function, which is a schema
change too late in Phase 4. `pmf-measurement.ts` states this at
`ACTIVITY_FIELD_NOTE`; the regression test is
`computeRetentionSnapshot > REGRESSION: a handoff created last week but completed this week counts`.

### 1.2 The 90-day cooldown double-counts respondents

§4.6.2 sets the cadence as **quarterly** and the cooldown as **"no response in 90
days"**. Both together allow two answers from one person inside one quarter — and
§4.6.2's own formula divides by a **count of responses**:

```
score = very_disappointed / (all responses except "no longer use")
```

Two answers from one person means they are two responses in a sample of forty: one
respondent carrying 5% of the score.

The cooldown is therefore **per quarter**, and `classifySurveyResponses` keeps only
the latest answer per respondent as a second line of defence. Tests:
`shouldSurveyNow > does NOT re-ask inside the same quarter` and
`classifySurveyResponses > keeps only the LATEST answer per respondent`.

### 1.3 "Organic" means two different things, and they must not be merged

| Definition | Where | What it counts |
|---|---|---|
| Funnel organic | `pmf-gate.ts` `isOrganic` | Any channel nobody paid for: content, search, open source, word of mouth |
| §4.6.4 organic | `pmf-measurement.ts` `isWordOfMouth` | **Only** `colleague` |

Both are right for their job. §4.6.4 is not asking "did we pay for this user", it
is asking **"are users telling each other"**. A product whose entire growth is one
viral Hacker News post has 100% organic acquisition and 0% word-of-mouth.
Conflating them lets a launch spike satisfy a gate that exists to detect a
repeatable motion.

The dashboard shows the narrow number (4.6.1's metric); the gate receives the
funnel shape, mapped explicitly at one point in `pmf-dashboard.ts`.

### 1.4 The dashboard cannot read the collections the spec names

§4.6.5 says the page reads "directly from the `analytics/` and `surveys/`
collections". It cannot:

- `analytics/**` is `allow read, write: if false` for clients, because those
  documents aggregate **across users**. A per-user read grant on an aggregate is
  how an aggregate leaks.
- `surveys/{uid}/responses` is owner-readable only. A dashboard reading every
  user's answers needs a rule permitting it — which permits *every client* to read
  every other client's answers.

So the aggregation runs in a callable (`getPmfDashboard`) behind the `pmfAdmin`
custom claim, with the Admin SDK. §4.6.5's other constraint — "no separate
analytics infrastructure" — is met: this is a function over the same Firestore,
not a pipeline into a warehouse.

**Recharts is also not used**, though §4.6.5 names it. The dependency was measured
in Phase 3 as 1.99 MB and 920 files (`apps/web/src/lib/history/chart-data.ts`),
for charts this page draws with divs. The history screen already does this and the
two pages now match.

---

## 2. What is stored, and what may write it

| Path | Shape | Client may |
|---|---|---|
| `surveys/{ownerUid}/responses/{id}` | `{question:"sean_ellis_v1", answer, verificationCount, createdAt}` | **create only** |
| `userAttribution/{ownerUid}` | `{source, otherText, createdAt}` | **create only** |
| `analytics/retention/weeks/{isoWeek}` | `{cohortRate, cohortSize, cohortActive, allTimeRate, totalActivated, activeThisWeek, computedAt}` | nothing |
| `analytics/retention/activated/{YYYY-MM}` | `{ownerUids[], computedAt}` | nothing |

Both client-writable paths are **create-only**. An answer that can be edited after
seeing the dashboard is not an answer, and attribution that can be re-answered
lets a user move a number about the market in response to seeing it. Rules tests:
`surveys — an answer is given once and never edited` (7 cases),
`userAttribution — the signup answer` (6 cases), `analytics — aggregates no client
may read` (3 cases).

`otherText` is bounded at 200 characters because the dashboard renders it and an
unbounded client-writable string an admin views is a place to put a payload.

---

## 3. The gate reads cohort retention, not all-time

§4.6.6 says the 28-day cohort is the primary decision metric. The arithmetic
reason is worth keeping: the all-time denominator **can only grow**, so the
all-time rate falls every month as early users churn. A number that declines for
structural reasons cannot answer "is retention improving" — which is the only
question the exit gate asks.

`gateRetentionRate` exists solely so the gate cannot accidentally read the other
field. A test asserts the two rates differ on that fixture
(`gateRetentionRate reads the COHORT rate, not the all-time one`); without that,
the assertion would pass whichever field the function read.

---

## 4. §4.6.6's four diagnoses, in the product

The dashboard does not leave the diagnosis to the reader. `diagnose()` in
`apps/web/src/lib/pmf-view.ts` returns §4.6.6's pattern:

| Pattern | Diagnosis shown |
|---|---|
| SE low, retention high | Deepen the aha; double down on the **CONTRADICTORY** verdict |
| SE high, retention low | Shorten time-to-verify, add integrations, improve the weekly summary |
| Organic low, others hold | Add a share mechanism — "Verified by Proofline" footer |
| All low | Revisit the ICP; this is the case that permits a pivot |

Pairwise diagnoses are checked before the all-low one: "revisit the ICP" is the
diagnosis of last resort, and reaching it while a specific actionable pattern fits
wastes a quarter.

---

## 5. Test counts added by §4.6

| Suite | Tests | What it covers |
|---|---|---|
| `beta-metrics/tests/pmf-measurement.test.ts` | 34 | Survey gating, quarter cooldown, retention fields and cohorts, attribution vocabulary |
| `security/tests/rules.test.ts` (new block) | 16 | Create-only immutability, forgery, cross-user reads, aggregate secrecy |
| `web/src/lib/pmf-view.test.ts` | 24 | Null-vs-zero, three-state badges, shared chart scaling, the four diagnoses |

The `pmf-gate.test.ts` 19 tests are unchanged — §4.6 extended the gate, it did not
replace it.

---

## 6. What is not verified

- The Cloud Functions are **type-checked, not deployed**. `computeWeeklyRetention`
  and `getPmfDashboard` have no emulator execution test; the Firestore queries
  inside them need a composite index (`handoffs`: `status` + `updatedAt`) that is
  declared but not exercised.
- The dashboard renders in a **browser** but has not been seen; the component has
  no DOM test (this app has no DOM test infrastructure, and adding it to assert
  three formatting functions was a poor trade — the functions are tested directly).
- The survey modal and attribution prompt are **not wired into a route**. The
  components and the client functions exist; the screens that host them do not.
- No email/claim actually grants `pmfAdmin`. Setting it is an operational step
  (`admin.auth().setCustomUserClaims(uid, {pmfAdmin: true})`).
