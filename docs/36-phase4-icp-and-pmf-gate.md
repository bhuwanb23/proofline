# 36 — Phase 4: ICP discovery and the PMF exit gate

> Phase 4 is a market phase, and most of its instructions are things no commit can
> do: interview users, form a hypothesis about who retains, narrow the product.
> What CAN be built is the measurement — and measuring it honestly turns out to
> require contradicting 4.1's opening claim.

---

## 1. The claim that does not survive contact

4.1.2 opens with:

> All data already exists from Phase 3 instrumentation. No new collection needed.

Of the six segmentation dimensions in 4.1.3, **one** is measured in the product.

| Dimension | Spec says | Reality |
|---|---|---|
| Team size | "Already set at onboarding" | Screening form only. The app has no team concept — `teamId` on feedback is a client hint and nothing else. Needs a manual join. |
| Handoff trigger | (implied: derivable) | **Absent.** No field records why a handoff exists, and claim types describe what a handoff *asserts*, not what occasioned it. |
| Process maturity | — | **Absent.** Not collected anywhere. |
| CI system | "Already set at onboarding" | **Measured.** The one true row. |
| Remote vs in-person | — | **Absent.** No question anywhere. |
| Primary language | — | **Inferable** from file extensions, wrong for polyglot repos. |

`analytics.ts` already recorded why three of these are missing as *user
properties* (Key Result 18): a property with no data source must be dropped, not
defaulted to `"unknown"`. The same reasoning applies to segmentation, and
`DIMENSIONS` in `segmentation.ts` is that audit made executable — with a test
asserting only `ci_system` is `measured`, so a later phase that wires up location
data breaks the test and is forced to update the ICP document with it.

**What this means for the phase:** the ICP produced from Phase 3 data alone can
be three dimensions wide at best, two of them with caveats. 4.1.5's qualitative
validation is therefore not a nice-to-have on top of the quantitative work — it
is carrying four of the six dimensions by itself.

---

## 2. The statistical problem in 4.1.4

4.1.4 says:

> The ICP is the intersection of the highest-retention buckets across all 6
> dimensions.

With ~50 teams this is arithmetic, not discovery:

| Top bucket holds | 6-way intersection | Teams (of 50) |
|---|---|---|
| 40% of teams | 0.41% | 0.2 |
| 50% of teams | 1.56% | 0.8 |
| 60% of teams | 4.67% | 2.3 |

Even at an implausible 60% per bucket the ICP contains about two teams — and
those two teams match the profile partly because they *are* the data the profile
was derived from. Then eighteen buckets were compared to produce it, with no
correction for the fact that one of them is extreme by chance.

So `findIcp` does not intersect. It:

1. computes each dimension's top reportable bucket;
2. **counts tiers** — how many teams match all N conditions, N−1, and so on;
3. recommends the largest condition count that still holds `MIN_ICP_SEGMENT` (10)
   teams;
4. emits a multiple-comparisons caveat whenever more than eight buckets were
   compared.

The answer is usually "two of three conditions, 14 teams", not a six-clause
sentence describing two users. **That narrowness is the finding**, and it is the
thing a phase spent on ICP discovery is supposed to produce.

### 2.1 Two smaller rules that keep the number honest

- **Buckets under `minBucket` (5) report `rate: null`.** A 2-of-2 bucket prints as
  100%, and that is how a two-team coincidence becomes a roadmap.
- **Teams with no value for a dimension are counted, not dropped.** Dropping them
  shrinks the denominator and makes the cohort look cleaner than it is. The count
  surfaces as a caveat.
- **Unrecognised bucket labels are kept.** A cohort arriving with `"remote"`
  instead of `"fully_remote"` is a real data problem; folding it into `other`
  hides the mismatch inside a shrinking bucket.

---

## 3. A fourth thing called "retention", and why it is the third

The package now has three distinct measures, all reasonably called retention:

| Function | Question | Denominator |
|---|---|---|
| `computeRetention` | Did the team come back a week after activating? | Activated teams |
| `weeklyActiveRate` (Phase 3 gate) | Is the cohort still alive, averaged over weeks 5–8? | Teams in the window |
| `computeRetentionWindow` (4.1 + Phase 4 exit) | Who is in the habit — 6 of the last 8 weeks? | All tracked teams |

All three produce different numbers from the same events, and none is wrong. The
hazard is a report that says "retention" without saying which one, so:

- the functions are named for their questions rather than uniformly;
- the ICP document **prints the definition** next to the number
  (`Retained = verified in 6 of the last 8 weeks`);
- the Phase 4 exit gate **delegates to the same function as 4.1** rather than
  reimplementing it — otherwise the gate that ends the phase could disagree with
  the ICP the phase was built on.

### 3.1 The window is shared, not per-team

"The last 8 weeks" counts backwards from one anchor for every team. A per-team
trailing window would let a brand-new team reach six "active weeks" on one good
week, and would compare a veteran and a newcomer on different calendars.

ISO week *numbers* are also avoided: they restart each January and a 53-week year
exists, so two verifications either side of New Year could be credited as
adjacent or as far apart depending on the year. Counting backwards from the
anchor has no boundary.

---

## 4. The Phase 4 exit gate did not exist

Sean Ellis, the exit retention number, and organic growth had **no code at all**.
Phase 4 could not have ended for a mechanical reason rather than a market one.
`pmf-gate.ts` is that gate.

### 4.1 Sean Ellis needs a denominator the spec does not mention

The question is standard: *how would you feel if you could no longer use this?*
The score is `% very disappointed`. But the standard survey excludes respondents
who have not used the product enough to have an opinion, and respondents outside
the ICP — because PMF is a claim about a market, not about everyone who signed up.

Both exclusions are implemented and both **counts are reported**, so a reader can
disagree with the exclusions rather than with the result. When no ICP is supplied,
the score still computes and carries a caveat saying it describes everyone who
answered.

40% exactly is a **failure**. The spec says `>40%`, and a threshold an
exactly-on-target value passes is not a threshold — same rule as the override
rate's 20% in Phase 3.

### 4.2 "Organic growth" is undefined, and the definition matters

The spec gives `>20%` without a vocabulary for acquisition channels. That
vocabulary has to exist before the metric can be computed, and the choice of
denominator decides what the number means.

Nine channels, split into organic (referral, word-of-mouth, content, open source,
organic search), non-organic (paid, outbound, partner), and `direct_unknown`.

- `direct_unknown` **counts as NOT organic** and is **excluded from the
  denominator** but counted in the caveat. Including it in the denominator would
  mean "we failed to attribute this" lowers the rate and "we recorded it properly"
  raises it — making the metric a measure of the CRM rather than of the market.
  Counting it as organic would let a founder who hand-emailed fifty people report
  100% organic growth.

Also recorded as a deviation: 4's ">20%" most naturally reads as a **share of
signups**, not a period-over-period growth rate. The share is what the channel
vocabulary supports; a rate needs a window definition the spec does not give, and
inventing one would make the metric unrecomputable by anyone else.

### 4.3 No close-enough tier

3.6.6 allowed "3 of 4 met, fourth within 10%". Phase 4's gate has no such clause
and none was added: a repeatable motion with one of three legs short is the thing
you spend a phase disproving, not shipping past. Two of three is `CONTINUE`.

---

## 5. What 4.1.7 asks the product to change, and where that stands

4.1.7 lists five narrowing actions. They depend on an ICP that does not exist yet
(the beta has not run), but two of them can be *prepared* so the change is a
one-line edit rather than a rewrite when the ICP lands:

| Action | Status |
|---|---|
| Default handoff type pre-selected | No handoff type exists to pre-select — see §1, Dimension 2 |
| Onboarding sample uses the ICP trigger | **Blocked by the same gap.** The sample is the Phase 1 fixture verbatim, and `sample.ts` documents why one fixture beats two |
| Landing page copy | Not code |
| Feature prioritisation | Process |
| Marketing channels | Process |

The first two are the ones worth flagging: 4.1.7 assumes an ICP that names a
trigger, and the trigger dimension is exactly the one with no data. **The
narrowing actions cannot be executed until 4.1.3's Dimension 2 is collected**,
which means the first thing Phase 4 needs is a question on the survey asking what
occasioned the handoff — not a code change.

---

## 6. Tests

`packages/beta-metrics` went 127 → 168 (+41): 22 segmentation, 19 PMF gate.

Mutation-tested, because a suite that passes first time deserves suspicion:

| Mutation | Caught by |
|---|---|
| Count events instead of distinct weeks | `counts WEEKS, not verifications` |
| Report rates for undersized buckets | `reports no rate for a bucket below the minimum size` |

Plus two bugs found by *rendering the output* rather than by testing:

- **`primary_language` was a profile condition**, contradicting the dimension's
  own note ("never used to exclude a team from the ICP"). The document printed
  "matching 3 of 3" with `typescript` as one of the three. Inferred dimensions are
  now analysed but never become conditions.
- **A test fixture passed `{many}` where the helper reads `{ci}`**, so `spec.ci`
  was undefined and three tests failed with a `TypeError` from inside the code
  under test. Third time this session that a plausible-looking line did nothing.

---

## 7. What a reviewer should check first

1. **`DIMENSIONS`** — the availability audit, and the test that pins
   `measured === ["ci_system"]`. This is the honest answer to "the data already
   exists".
2. **`findIcp`'s tiers** — why it does not intersect, with the arithmetic in
   §2 above.
3. **`computeSeanEllis`'s two exclusions** — and that both counts are reported.
4. **`isOrganic("direct_unknown") === false`** — one line, and it decides whether
   the exit gate can be passed by hand-recruiting fifty people.
5. **The ICP document's `[NO DATA]` slots** — four of six, with reasons.
