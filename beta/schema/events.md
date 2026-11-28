# Beta event schema

Every measurement in `packages/beta-metrics` is a pure function of two arrays:
`TeamStream[]` and `JudgedClaim[]`. Nothing reads a clock. Nothing reads a database.
That is what makes the decision record reproducible.

## `TeamStream`

```jsonc
{
  "teamId": "t-0042",        // opaque; never an email, never a company name
  "wave": 1,                 // 1 | 2 | 3 — the recruitment wave
  "events": [ /* BetaEvent, unordered; the metrics sort them */ ]
}
```

`events` may arrive in any order. Every metric sorts by `at`. A stream with no
`invited` event is **not** counted in the activation denominator — see below.

## `BetaEvent`

| field | required | meaning |
|---|---|---|
| `teamId` | yes | matches the enclosing stream |
| `kind` | yes | `invited` \| `opened` \| `verified` \| `feedback` \| `nps` |
| `at` | yes | ISO-8601 UTC timestamp |
| `wave` | on `invited` | `1` \| `2` \| `3` |
| `firstVerification` | on `verified` | `true` on exactly one event per team |
| `sentiment` | on `feedback` | `up` \| `down` |
| `score` | on `nps` | integer 0–10, or `null` for "declined to answer" |

### The five kinds, and what each one is allowed to mean

- **`invited`** — access was granted. Not "signed up": there are no accounts to sign
  up for. This is the denominator for activation.
- **`opened`** — the team loaded the app. `opened` without `verified` is
  **opened-only**, and it is its own reported number, not a failure to hide.
- **`verified`** — a handoff verification actually completed. With
  `firstVerification: true` this is the activation event.
- **`feedback`** — written feedback arrived. Counts RECEIVED. Principle 5's 48-hour
  response is tracked in the issue tracker, not here, and a feedback count is not
  evidence of a response.
- **`nps`** — a 0–10 answer. `null` score means they were asked and declined;
  that is different from never answering, and the response rate is computed
  accordingly.

## Two distinctions the code refuses to collapse

**Not invited ≠ invited and bounced.** A team with an `opened` event but no
`invited` event does not enter the activation denominator. This was a real bug
(`computeActivation` used `teams.length`); the reported rate would have dropped for
a reason unrelated to the product. Same principle as reporting `rate: null` rather
than `rate: 0` when the cohort is empty.

**Declined ≠ unanswered NPS.** `score: null` counts as a response for the response
rate and is excluded from the score. Dropping it entirely would inflate a rate by
hiding the people who ignored the question.

## `JudgedClaim`

```jsonc
{
  "claimId": "c-0913",
  "teamId": "t-0042",
  "modelVerdict": "SUPPORTED",   // SUPPORTED|UNSUPPORTED|CONTRADICTED|STALE|UNKNOWN
  "humanVerdict": "CONTRADICTED",// same enum, or null when undecidable
  "note": "handoff said the handler was added; diff only touched tests"
}
```

`humanVerdict: null` means a human looked and could not decide. These are counted
as `undecidable` and **excluded from accuracy**, visibly, rather than dropped
silently. Claims where the model answered `UNKNOWN` are a normal class and are
scored like any other — otherwise a model that says "cannot verify" to everything
would score perfectly on the questions it declined.

## Why no clock

`decide()` takes computed metric objects, not events. `computeRetention` anchors
the window to each team's **activation**, not its invite, and takes no "now". A
metric function that read `Date.now()` could not be tested against a fixed cohort,
and a decision that cannot be re-derived is not a decision record.

## The agreement kinds (`interview`, `bug`, `bugResponse`)

Added when 3.1.4 arrived, because the agreement is two-sided and the original five
kinds only described the user's side. See `docs/24` §7.

```
interview    team completed a 20-minute call.  USER commitment.
bug          a bug report.                      USER commitment ("don't go silent").
bugResponse  we replied.                        OUR commitment — the 48-hour clause.
```

Two fields exist only to make coverage measurable:

- **`claimId`** on `feedback`. Distinct claims judged is the numerator of the
  "👍/👎 on ≥50% of verdicts" commitment.
  **A claim id is per verdict INSTANCE, not per claim text.** The same claim across
  two runs is two verdicts. Generating ids per claim text was a real seed bug that
  turned 48 displays into 4 judgeable claims and reported 8% coverage against a
  50% bar — a generator defect that read as a product finding.
- **`claimsShown`** on `verified`: how many verdicts that run put in front of the
  team. The denominator. Recorded at write time because it is a property of that
  run and the diff is gone afterwards.

**`caseId`** correlates `bug` with `bugResponse`. Response latency is computed from
the two timestamps and never stored as a precomputed hours field — a duration
written by the thing being measured can be wrong in the flattering direction.

### The unanswered report rule

`computeBugResponses(teams, now?)` takes an optional reference time, and this is the
single most important parameter in the module. Without it an unanswered report has
no duration, so a report from last Tuesday and one from an hour ago are
indistinguishable and both report as zero breaches. With it:

| state | breach? |
|---|---|
| replied in 20 h | no |
| replied in 49 h | yes |
| **never replied, 72 h old** | **yes** ← the one that actually happens |
| never replied, 1 h old | not yet — but `slaMet` is still `false` |

A `bugResponse` with no matching `bug` is ignored.
