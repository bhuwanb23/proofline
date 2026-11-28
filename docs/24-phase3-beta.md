# 24 — Phase 3: Beta

**Status:** instrument built and tested; the beta itself has not run.
**Date:** 2026-11-27

---

## 1. What this document is, and what it is not

Phase 3 is an eight-week programme to put Proofline in front of fifty real
engineering teams and decide, from evidence, whether Phase 4 happens.

Most of that work cannot be done from here. Recruiting fifty teams, running
interviews, responding to feedback within 48 hours, and shipping the fixes that
come out of it are human, calendar-bound activities. Anyone claiming to have
executed this phase from a sandbox would be lying.

What *can* be done from here — and what this document describes — is the part
that determines whether the beta answers its question or merely produces eight
weeks of activity: **the measurement instrument**.

The distinction matters because the failure mode of a beta is not that it goes
badly. It is that it goes *ambiguously*: the numbers arrive, they are squishy, the
thresholds were never written down, and the team either talks itself into a GO it
cannot defend or delays forever waiting for a cleaner signal. An instrument built
in advance is what makes week 8 a decision rather than an argument.

## 2. The beta question

Written before the first invite, per Principle 1:

> **Do engineering teams adopt handoff verification as a workflow habit, and does
> Proofline's AI accuracy meet the bar where they trust it?**

Two clauses, and both are load-bearing. A beta that measures only the first
produces a product people use and cannot trust. One that measures only the second
produces an accurate tool nobody opens twice. `decide()` refuses to return GO
unless both clear, which is the whole point of writing them into one sentence.

## 3. The four metrics, and why each is measured the way it is

Sign-ups are not measured. Sign-ups measure the ability to market.

### 3.1 Activation

**Definition.** A team is activated when it completes at least one handoff
verification (`firstVerification: true`). Opened-but-never-verified is reported
as its own number, `openedOnly`.

**The trap this avoids.** Counting "accounts created" as activation would let
fifty businesses that clicked a link look like fifty adopters. The gap between
`opened` and `verified` is the largest number in the whole beta and it is the most
useful one: it measures whether the first handoff is worth the paste.

**Denominator.** Teams with an `invited` event. Not `teams.length`. This was a
documented bug in the first implementation — a team whose invite had not been
written yet inflated the denominator and depressed the rate for a reason unrelated
to the product. A test caught it; the fix counts invite events explicitly.

**Time-to-first-value** is reported alongside activation as the median hours from
invite to first verification. Median, not mean: one team that verifies in 300
hours because they went on holiday should not move the number.

### 3.2 Week-2 retention

**Definition.** Of the teams that activated, the fraction that performed at least
one verification in the window **activation + 7 days to activation + 14 days**.

**Three deliberate choices.**

*Anchored to activation, not to invite.* A team invited on day 28 that activates
on day 35 has its retention window in week 6. Anchoring to invite would score
them as churned for not returning in a week they had not been invited for.

*Cohort excludes never-activated teams.* Retention is a question about teams that
adopted. Mixing in teams that never started answers "how many of the fifty
stayed", which is a different and much less useful question — and it makes an
activation problem look like a retention problem.

*A window, not a last-seen timestamp.* "Active in the last 14 days" is a snapshot
that changes every day. A fixed window is a property of the cohort and does not
drift, so the week-5 number and the week-8 number are comparable.

Retention is also split by wave. Wave 1 is warm contacts, Wave 3 is cold and
self-serve. A gap between them is a **distribution** finding — the product may be
fine and the channel bad — and reporting a single blended number would hide it.

### 3.3 Accuracy

**Definition.** Human-judged claims. For each verdict: precision and recall.
Overall accuracy across judged claims. `UNKNOWN` is a class like any other.

**The three inflation risks, and the guard for each.**

| inflation | how it would happen | guard |
|---|---|---|
| easy-mode | EXCLUDE `UNKNOWN` from scoring | `UNKNOWN` is scored; a model that says "cannot verify" to everything scores 0 |
| undecidable-swamp | drop claims the human could not judge | counted separately and reported (`undecidable`), never silently dropped |
| phantom precision | report precision as 1.0 for a class never predicted | `null`, which FAILS the gate — vacuously true is not true |

**Why per-class precision and not just accuracy.** A false `SUPPORTED` tells a
team a lie is verified. A false `UNSUPPORTED` withholds a blessing. They are not
equally damaging, and averaging them hides which one the model is doing. The gates
reflect this: SUPPORTED precision must clear 0.85, higher than the 0.75 overall.

**What is never claimed.** There are no live-model accuracy numbers in this
repository. The replay baseline is a hand-authored prediction set used to exercise
the harness; it is not model output and its numbers are not a measurement of the
model. Beta accuracy comes from human judgements of real claims against a real
model, and nothing less counts.

`disagreementsByVerdict()` turns the confusion matrix into an interview agenda:
the largest disagreement class is the first thing to ask a team about, because it
is the case where the product's opinion and the human's opinion diverged.

### 3.4 NPS

**Definition.** Standard −100..100, reported with its **response rate**, always
together.

**Which is the real signal.** NPS from 19 of 50 teams is not the same claim as NPS
from 45 of 50, and a bare score hides that. Below a 40% response rate the report
labels the number `ANECDOTE` — it is a story, not a measurement.

**NPS never blocks a GO.** Fifty teams is too small a sample for four loud
detractors to veto a product twenty teams use weekly. NPS is reported, not
enforced; the decision criteria mark it `blocking: false`.

One formatting bug is worth recording because it was visible the instant the
report ran: the first version passed NPS through a percentage formatter and
printed `0.0%` against a bar of `3000.0%`. Rates are fractions of one; NPS is
points in −100..100. They must not share a formatter.

## 4. Pre-registered thresholds

These were written down **before** data collection, which is the only time a
threshold means anything. Moving them after seeing the data is how a beta becomes
a justification.

| criterion | threshold | blocking |
|---|---|---|
| Week-2 retention | ≥ 0.40 | yes |
| Cohort (activated teams judged) | ≥ 10 | yes |
| Overall accuracy | ≥ 0.75 | yes |
| SUPPORTED precision | ≥ 0.85 | yes |
| NPS | ≥ 30 | no — informational |

### The decision function

```
INSUFFICIENT_DATA  if cohort < 10, or no judged claims
ITERATE            if any blocking criterion fails
GO                 otherwise
```

**INSUFFICIENT_DATA is not a soft no.** It is the answer in week 5 when six warm
teams are all retained and the instinct is to call it "on track". Six teams is not
evidence, and the function says so out loud rather than letting an enthusiastic
mid-point read become a Phase 4 green light. It is deliberately distinct from
ITERATE: one means "not yet", the other means "not this".

**ITERATE names its blockers.** The output is a list of criterion names, not a
verdict with a rationale attached afterwards. A decision that says "retention"
cannot later be remembered as "people loved it, we just need more time".

## 5. Screening (spec 3.1.2)

Seven questions in the form; five scored criteria:

| criterion | test |
|---|---|
| team size | 3–50 |
| PR volume | ≥ 5 per week |
| CI | GitHub Actions or CircleCI |
| **specific failure story** | see below |
| role | tech lead, senior engineer, or EM |

Accept at 4–5. Waitlist at 3. Decline below 3.

**The failure story is the most important signal and the least obvious.** A team
with every operational box ticked that says "handoffs are just a bit annoying" has
not felt the pain hard enough to change behaviour. They will be polite, they will
use it twice, and they will churn silently — and their retention will read as a
product failure when it was a recruitment one.

Detection is a **concrete-marker** check: a PR/branch/merge/ticket reference, a
filename, a number, or a failure verb (broke, regression, rolled back, hotfix).
Length alone is a bad proxy — three vague sentences pass a length check. The
length floor exists only to reject "no" and "dunno", and it was calibrated by a
test: an earlier floor of 40 characters rejected *"We rolled back a release
because of it."* (39), which is about as specific as the form will get.

**Warnings never change the score.** Bitbucket is a warning — those teams can paste
`git diff`, onboarding just has to say so. A CTO applicant is a warning and an
out-of-ICP role, both true at once. Conflating "flagged" with "declined" turns a
filter into an unfair one.

`screenAll()` reports accept rate **per channel**. If only 30% of applicants pass
screening, Wave 3 cannot be filled from the funnel, and that is worth knowing in
week 2 rather than week 6.

## 6. The report pipeline

```
beta/cohort.json        ─┐
beta/judgements.json     ├─→  pnpm beta:report  ─→  beta/decision-record.md
packages/beta-metrics/  ─┘      (pure functions)      (committed)
```

`pnpm beta:seed` generates a **synthetic** cohort so the pipeline can be proven
before a real team exists. It prints `*** THIS IS NOT BETA DATA ***` and writes
`.synthetic` filenames. The scenario it encodes is deliberately unflattering —
retention clears, accuracy does not — because a smoke test that says GO tests
less than one that says ITERATE.

Raw cohort and judgement files are gitignored: they contain team identifiers and
verbatim feedback, and this repository is public. The decision record — numbers and
reasoning, no identities — is committed.

## 7. The Beta Agreement (3.1.4)

`beta/agreement/BETA-AGREEMENT.md`, implemented as `packages/beta-metrics/src/agreement.ts`.

The document is easy. The measurement is where the value is, and it exposed a
design flaw in what I built in the previous step.

### The flaw: only one column was measurable

The instrument as first written recorded `invited`, `opened`, `verified`,
`feedback` and `nps`. Every one of those is something the **beta user** does. The
agreement has two columns, and the second column — what *we* commit to — had no
event types at all. Not because I forgot them, but because the spec's four metrics
are entirely user-side and it is easy to mistake "the metrics" for "the
measurement".

The concrete failure: *"Response to bug reports within 48 hours"* is a promise made
to fifty teams, and with the original schema there was no way to know whether it was
being kept. In week 6, the founder has no reliable memory of which of forty reports
got answered. An unmeasurable promise made to fifty people is the kind of thing that
gets discovered at the exit interview.

Three kinds were added: `interview`, `bug`, `bugResponse`. Two fields were added
for a subtler reason — see §7.2.

### 7.1 Their side, measured

| commitment | measurement | the trap it avoids |
|---|---|---|
| 3 real handoffs/week | weeks meeting the floor ÷ weeks **observed from invite** | A Wave 3 team joining in week 6 cannot have a six-week streak. Scoring them against one reports the recruitment calendar as a compliance failure. |
| 👍/👎 on ≥50% of verdicts | **distinct claims judged** ÷ claims shown | Thumbing one verdict five times is one opinion. Counting events would let a team hit 50% by pinning a good result. |
| one interview/month | completed ≥ floor(days ÷ 30) | A three-week-old team is expected to have done zero, not one. |
| report bugs | teams with ≥1 `bug` event | — |

### 7.2 The field the coverage metric forced

`claimId` on `feedback` events, and `claimsShown` on `verified` events.

Neither was in the original schema, and both are required for the 50%-coverage
commitment to mean anything. The seed generator then produced a *third* insight: it
first generated claim ids as `${teamId}-c${n}`, so a team with eight runs showing
six claims each judged the "same" six claims repeatedly — 48 verdict displays
collapsed to 4 judgeable claims, and reported coverage came out at 8% against a
50% bar. That looked like a damning product finding and was a generator bug.

The rule that came out of it, now fixed in `beta/schema/events.md`: **a claim id is
per verdict *instance*, not per claim text.** The same claim across two runs is two
verdicts, and "half the verdicts you see" is per display.

### 7.3 Our side, measured — and why the unanswered report is the whole point

```ts
computeBugResponses(teams, now?)   →  { reports, medianHours, breaches, unanswered, slaMet }
```

`now` is an optional reference point, and it is the single most important parameter
in that signature. Without it, an unanswered report has **no duration** — so a report
filed last Tuesday and never opened has the same computed latency as one filed an
hour ago (none), and the naive implementation reports `breaches: 0` and `slaMet: true`
while a report rots. The function distinguishes:

- replied in 20 h → not a breach
- replied in 49 h → breach
- **never replied, 72 h old → breach** ← the one that actually happens
- never replied, 1 h old → unanswered, not yet a breach (and `slaMet` is still false)

`unanswered` is reported separately from `breaches` because a report nobody answered
is worse than a late one, and an SLA that only measures the reports somebody got
round to answering is a measurement of diligence at easy questions.

A `bugResponse` with no matching `bug` is ignored. A reply to nothing is not a
response to a bug, and counting it would let a stray event improve the SLA.

### 7.4 No blended agreement score, on purpose

`betaHealth()` returns the two columns and a `summary` string, and there is
deliberately no `agreementScore: 0.77`.

A blended number lets our four missed bug responses be averaged away by fifty teams
who filled in a survey. The asymmetry is real: we wrote the terms, we recruited them,
we owe them a reply. If both columns must become one sentence it is *"16 of 50 teams
are on track; we owe 4 replies"* — two facts, not a percentage. A test pins this:
ten fully-compliant teams plus three ignored bug reports must produce a summary
matching `/WE OWE 3/`.

### 7.5 "If you're not hitting the commitments, nothing happens"

Written into the agreement explicitly, along with the reason: the most likely cause
of a team drifting is that we made something too hard to use. A team that misses the
commitments and tells us why is worth more than one that hits them silently.

This is also why the spec's note that enforcement is social is correct rather than
cynical. The enforcement is selection: Wave 1 know us, Waves 2–3 applied and were
chosen partly for describing a real failure. That is a real mechanism, and pretending
otherwise by adding a compliance score would substitute a metric for a relationship.

---

## 8. Community infrastructure (3.1.5)

`beta/community/DISCORD-SETUP.md`, plus `bug-report.md` and `changelog.md` templates.

The spec's six channels, the Discord-over-Slack reasoning, and the daily/weekly
cadence are adopted as written. Three additions, each of which addresses a way the
spec's version fails in practice:

### 8.1 `#findings` — there is no private place for findings, and there must be

The spec's six channels are all public. That reads as transparency and is actually a
trap, because **the most valuable sentence a beta team will write cannot be said in
public.**

*"Proofline told us the auth change was verified and it wasn't — we're not sure we
can trust this"* is the single most useful thing you will hear in eight weeks. It
will not be written where forty-nine other teams can see it, and it should not be
expected there.

So: a team-only `#findings` channel, and a synthesis rule — what reaches public
`#roadmap` is *"three teams reported trust-breaking verdicts on auth changes this
week"*, never the team that said it.

### 8.2 `#triage` — the cadence has no failure state

*"Daily: respond to `#bugs` and `#feedback`."* This describes a system where nothing
notices when the response doesn't happen. Week 5 arrives, shipping is busy, two
reports sit for 40 hours, and the only mechanism that would catch it is a line in a
document.

`#triage` (team-only) logs each report the day it arrives, with the report timestamp
and the reply timestamp. It is the only reason the 48-hour clause in the agreement is
a commitment rather than a hope, and it costs about ninety seconds a day.

### 8.3 `#announcements` publishes our own SLA numbers

The spec says changelog + features + known issues. Add one row: reports received,
median hours to reply, and breaches named.

This is uncomfortable, which is why it works. Three reasons it belongs there:

1. **A missed SLA we report costs one line. A missed SLA a team notices costs
   trust.** By week 6 somebody will have kept the copy of the promise and counted.
2. **It makes the agreement symmetric in public.** We ask for 50% feedback coverage;
   every Monday the teams see our hit rate first.
3. **It is the only thing that makes the numbers in §7.3 real.** Internal-only SLA
   reporting is a metric we grade ourselves on. Public reporting is a commitment.

The changelog template has a filled-in example of missing the SLA — 51 hours, named
case, process fix stated — because the first week it happens is week one or two, and
a template that only anticipates success is a template that gets abandoned.

### 8.4 On Discord, stated plainly

The spec's four reasons are sound. Two it omits: search across the server is the
archive (Slack's free tier has neither), and threads keep `#bugs` a list of reports
rather than a wall.

The real cost: **Discord is a chat room and chats decay.** Anything that becomes a
decision gets copied into `beta/decision-record.md` or an issue. The channel is where
the conversation happens, not where it is kept. That division has to be enforced or
week 8 is a scrolling exercise.

---

## 9. What only a human can do

This is the list the instrument is waiting on. It is not a caveat; it is the work.

1. **Recruit.** 50 teams over 3 waves. Warm network first, then channels, then
   self-serve. Expect 10–20% reply on personalised outreach.
2. **Run the screening form** and be willing to decline people. The instrument
   scores; a person has to say no.
3. **Judge claims.** Human verdicts are the ground truth for accuracy. This is
   hours of careful reading per cohort, and it cannot be automated without
   defeating its purpose: the model cannot grade itself.
4. **Interview.** Especially the `openedOnly` teams and the silent ones —
   `computeFeedback` names them explicitly.
5. **Honour Principle 5.** 48-hour response to every piece of feedback; a fix or
   an explicit decision within two weeks. `computeBugResponses` measures the SLA on
   bug reports; it cannot make anyone open the inbox.
6. **Run the Discord** (§8): daily triage, Monday changelog with our own SLA
   numbers, and the discipline of logging every report the day it lands.
7. **Send the agreement before access** (§7), and adjust it when a team says the
   commitments don't fit their week. The terms are the start of a conversation, not
   a gate.
8. **Write the decision record** at week 8 and act on it.

## 10. Honest status

| item | state |
|---|---|
| Instrument (`packages/beta-metrics`) | built, 41 tests, typecheck clean |
| Pre-registered thresholds | written, in code, before data |
| Report pipeline | runs end to end on synthetic data |
| Screening | implemented, tested against the 3.1.2 rules |
| Beta Agreement | written and shipped as `beta/agreement/`; both columns measurable |
| Community infra | channel plan + templates written; **server not created** |
| **Beta recruitment** | **not started** |
| **Real cohort** | **does not exist** |
| **Human judgements** | **none** |
| **Interviews** | **none** |
| **Bug reports filed** | **zero — no reports exist because no teams exist** |

The instrument is real. The beta has not happened. Any document that blurred those
two sentences would be the exact kind of unverified claim this project has spent
Phase 2 learning not to make.

---

## Appendix C: defects found while building this

Recorded because they are the same class of error as items 1–5 in `docs/23`: a
number that looks right and is measured wrong.

1. **`computeActivation` used `teams.length` as the denominator.** A team with an
   `opened` event and no `invited` event inflated it. Caught by a test at 19/20
   before any report was generated.
2. **NPS rendered as a percentage.** `0.0%` against a bar of `3000.0%` — a
   category error, visible in the first generated report.
3. **A 40-character floor rejected a specific failure story.** See §5.
4. **`noUncheckedIndexedAccess` was off in the package.** Array access typed as
   `number` rather than `number | undefined`, so the median calculation has an
   unchecked index. Turning it on surfaced seven sites across source and tests.
5. **`scripts/*.mts` was outside every tsconfig.** All build tooling — including
   the report generator that produces the decision record — was unchecked. Now
   covered by `tsconfig.scripts.json`.
6. **The instrument only measured one side of a two-sided agreement.** The first
   schema had no event type for anything *we* promise, so "48-hour bug response" was
   unmeasurable. §7 is the fix.
7. **The seed generated claim ids per claim text, not per verdict instance.** 48
   verdict displays collapsed to 4 judgeable claims and coverage reported as 8%
   against a 50% bar — a generator bug that read as a damning product finding.
8. **`1/0` interviews rendered as a score.** A team with no interview due yet was
   showing as "1 done out of 0 expected", which reads as beating a bar that does not
   exist. Now renders in words.
9. **`scripts/test-budget.mjs` reported a missing binary as a timeout.** `pnpm`
   and `cargo` were not on the subprocess PATH; `ENOENT` and a killed process both
   have `status === null`, and the script checked status before code. The wrong
   label sent me looking for a hang that did not exist for several minutes.

## Appendix D: test count

```
Rust native                     39
Rust WASM bindings               8
TS unit — shared-types          86
TS unit — evidence-parser      161
TS unit — security              49
TS unit — firebase-layer       215
TS unit — apps/web              26
TS unit — beta-metrics          56   (41 metrics + 15 agreement)
Functions (integration + rate)  25
Demo scenario                   16
Playwright E2E                  11
─────────────────────────────────
Total                          692
```

Budget: 16.4 s of the 300 s allowed, excluding E2E.

**Correction to earlier totals.** Phase 2 reported 636. The functions number 25 is
the *combined* total of `integration.test.ts` (16) and `rate-limit.test.ts` (9),
while `test:integration` alone runs the former — the 25 was right, but the two
files were being conflated in my notes. With 41 new beta-metrics tests the honest
figure is **677**. The agreement work (§7) adds 15 more for **692**, verified
per-suite in this run.
