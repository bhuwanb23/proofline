# 30 — The Interview Playbook (Phase 3.3.2)

> Scope: the operator's guide. What to do Monday through Friday for eight weeks,
> what to ask, how to pick who, and what to do with the answers.
>
> **This document has one correction to make before it can be executed.** See §1.

---

## 1. The arithmetic in the spec does not close

Spec 3.3.2 says three things that cannot all be true at once:

- **3 teams per week**
- **8 weeks**
- **rotate all 50 teams, every team at least once**

3 × 8 = **24**. To cover 50 teams in 8 weeks you need **6.25 per week**. The
shortfall is 26 teams — more than half the beta would never be interviewed.

This is not a rounding error, and the fix is a decision with a cost, so it is put
to the reader rather than silently resolved by rewriting the number:

| option | teams/week | call hours/week | + synthesis | covers 50? |
|---|---|---|---|---|
| A. As written | 3 | 1.0 h | 2.0 h | **no — 24** |
| B. Compress to 4 weeks | 6.25 | 2.1 h | **4.2 h** | yes |
| C. Extend to 17 weeks | 3 | 1.0 h | 2.0 h | yes, but past the decision point |
| D. 3/week + written interviews | 3 + async | 1.0 h | 2.0 h | yes, mixed quality |

**Recommendation: B, with D as the fallback for Wave 3.** Four hours a week of
interviewing is a real cost, but it is bounded, it is scheduled, and it lands
entirely inside the eight weeks that end at the decision record. Option C "works"
arithmetically while making the interviews useless: an interview in week 17
informs a decision made in week 8.

Option A is the one to reject loudly. Interviewing 24 of 50 teams is not a
reduced version of the plan — it is a plan that interviews whoever answers email
fastest, which in a three-wave beta means **Wave 1 warm contacts**. The teams most
likely to be positive are the ones who already know us; the cold teams — the ones
whose churn is the actual question — are the ones who never get called. The
result would be a confident read on the wrong population.

Everything below assumes **B (6.25/week, rounded to a Monday block of 6–7)**.
Where the mechanics differ under A, it is noted.

---

## 2. Who gets called, in what order

Priority is by **information value**, not by politeness. Each tier is exhausted
before the next begins.

1. **Every team that has given a 👎.** Highest-value group in the beta, and the
   only one with a specific thing to talk about. A team that thumbed down a
   verdict has already told us *something is wrong*; the call exists to find out
   what. Spec: prioritise 👎 givers.
2. **High-override teams** — those correcting verdicts most often. Overrides are
   expensive to the user, so a high rate means the product is costing them time
   and they are still using it. That combination is rare and worth an hour.
3. **Churned teams**, including `openedOnly` teams that signed up and never ran a
   handoff. `computeFeedback` in `packages/beta-metrics` names these explicitly;
   the instrument already knows who they are.
4. **Everyone else**, in signup order, so the schedule is not silently re-sorted
   toward the talkative.

Two rules on top:

- **Every team at least once, including the silent ones.** A team that has never
  replied is not a team with nothing to say; it is a team whose answer we do not
  have. Calling only the responsive is a selection effect that makes the beta look
  healthier than it is.
- **Nobody twice until everybody once.** With 50 teams and 8 weeks there is no
  room for a second round, and the temptation to re-call a friendly team in a thin
  week is exactly how coverage quietly drops to 30.

---

## 3. The week

### Monday — schedule

Send the booking link. Spec says Calendly in the beta welcome email; if the team
has been in the beta for weeks and never booked, this is the first Monday email
and it should say so plainly rather than pretending it is a reminder.

Six or seven slots, **Tuesday through Thursday, 20 minutes each**. Friday is
deliberately empty — see §4.

### Tuesday–Thursday — the call

Twenty minutes, hard stop. Four blocks:

| min | block | what happens |
|---|---|---|
| 0–1 | setup | Recording consent, one sentence on what this is for, "there are no right answers and you can't offend us." |
| 1–4 | usage recap | *"Walk me through the last handoff you actually used it on."* Not "how's it going" — a specific event they can remember. |
| 4–16 | questions | 4–5 of the eight in §5. Not all eight. |
| 16–20 | wrap | *"What's the one thing that would make this a daily habit?"* and the thanks. |

**Recap before questions.** Ask about a real handoff first. The recap is where the
specific problem surfaces; the scripted questions are where it gets classified.

### Friday — synthesise

Per spec: within 24 hours, per team, a **three-sentence summary**, quotes into a
running doc, tagged to a Phase 3 metric, bugs filed immediately, and any request
that ≥3 teams made goes to the roadmap with a vote count.

The 24-hour deadline is not administrative neatness. An interview summarised on
the following Tuesday has been merged, by memory, with every other interview
conducted since. §4 is about why Friday exists at all.

---

## 4. Why Friday is not a call day

The spec schedules Tuesday–Thursday and synthesises Friday, which leaves seven
slots a week unbooked and four hours of synthesis after a three-day burst.

That is deliberate on both counts and worth keeping:

- **The gap makes the synthesis possible.** Four hours of calls on Tuesday and
  Thursday produce, by Friday, a set of impressions that have not yet been
  edited into a coherent story. That is the state in which the surprising thing
  is still visible.
- **Unbooked slots are the safety net.** Beta teams cancel and no-show at a rate
  that will not be known until week 3. Booking seven slots to fill six means a
  no-show costs nothing; booking six to fill six means one no-show makes the
  week, and the recovery is either a fourth call day (eating synthesis time) or
  dropping a team (eating coverage).

### The synthesis template

Every team, same shape, so that week 6 can read week 2 without a translator:

```
Team: <id> — <wave> — <tier>
Call:  <date>, <N> min, <recorded?>
1. <what they said they do with it>
2. <the problem, in their words>
3. <what they asked for, or "nothing">
Metric:   <phase 3 metric this bears on>
Bugs:     <filed: #1234, or none>
Requests: <topic> (+1)
Quote:    "<verbatim, with the swearing left in>"
```

The quote line is the one that gets cut when the hour is short, and it is the one
that matters most when the roadmap conversation happens in week 8. A summary
records what we concluded; the quote records what the user actually said, which is
the only version that can be re-read in hindsight without our own interpretation
baked in.

---

## 5. The eight questions

Ask 4–5. Never all eight — a twenty-minute call that reaches question eight has
not heard the answers to questions one through seven.

1. **"Walk me through the last handoff you used it on."**
   *Grounding. Produces facts, not opinions.*
2. **"What did you do with the verdicts?"**
   *The honest answer to "what did you do with the verdicts" is how we learn whether the verdict is the product or a screen people scroll past.*
3. **"Was there a verdict you disagreed with? What happened?"**
   *Asked even when the team has given no 👎. Disagreement that produced no feedback is the gap the widget exists to close, so finding it here is itself a finding.*
4. **"When you disagree, how long does it take to fix?"**
   *Override friction. If correcting is slower than reading the diff themselves, the verdict is decoration.*
5. **"Has it ever been wrong in a way that mattered?"**
   *The question people hesitate on. The hesitation is the answer; wait for it.*
6. **"What would have to be true for you to use this every day?"**
   *The wrap question. Answers this directly are the best roadmap input the beta produces.*
7. **"Who else on the team should be using it?"**
   *Seat expansion, and cheap.*
8. **"Anything I haven't asked that I should have?"**

Never ask: *"Do you like it?"* and *"Would you pay for this?"* Both produce polite
noise. If pricing comes up, let the user raise it and write down what they say.

---

## 6. What synthesis must produce

Within the 24 hours, per team:

| output | where | why |
|---|---|---|
| 3-sentence summary | `beta/interviews/` | The record |
| Running quotes doc | one file, appended | The week-8 artifact |
| Phase 3 metric tag | the summary | So the interview joins the instrument |
| Bug reports | filed the same day | A bug heard on Tuesday and filed on Friday is three days of another team hitting it |
| Requests at ≥3 mentions | roadmap, with vote count | Threshold, not vibes |

**"Filed immediately" means during the call.** A bug the user describes is a bug
they can be asked to reproduce while they are still on the line. The 24-hour
deadline governs the synthesis, not the bug.

### The rule about the count

If a request appears in three interviews it goes to the roadmap **with the vote
count attached**. Three of six teams saying the same thing in a given week is not
the same as three of fifty saying it across the beta, and the count is what
distinguishes the two. A roadmap item that says "requested by 4 teams" can be
argued with. One that says "users want this" cannot.

---

## 7. After week 8

The interviews feed the decision record (docs/24 §9, item 8). By then the
instrument has thumbs-down rates by verdict, source and claim type — and the
interviews are what make those numbers *say* something. A 22% thumbs-down rate on
`review_status` claims is a number. "Four teams said the review verdict doesn't
know when a review was requested and never done" is a diagnosis.

Which is the reframing §1 is really about: **50 interviews is not thoroughness, it
is the denominator.** At 24 interviews the numbers from `computeVerdictFeedback`
have sound behind them. At 50 they have a population.
