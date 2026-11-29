# 39 — Per-claim-type escalation thresholds (4.4.5)

**Status:** implemented, not yet tuned. **Shipped in:** this commit.

The spec for 4.4.5 describes a small change: turn one number into a
per-claim-type map, read it from Remote Config, compare confidence against it.
Two of its premises do not survive contact with the code, and one of them
would have disabled escalation silently in production. This page records both,
because the second is the kind of bug that is invisible until someone asks why
the cloud juror never runs.

---

## 1. The `getNumber` trap

4.4.5 says the key "key type remains string (JSON-encoded)". It was not a
string. `firebase/remoteconfig.template.json` declared
`cloud_escalation_min_confidence` as `valueType: NUMBER` with value `"0.7"`,
and `remote-config.ts` read it with `getNumber`.

That combination fails in the worst available direction:

```
getNumber(rc, key)  where the value is '{"default":0.7,...}'
  -> 0        // not an exception; the SDK returns 0 for a non-numeric value
```

Sources: firebase-ios-sdk issue #6188 (`numberValue` can never be nil and
returns 0 when `stringValue` is nil or unparseable); react-native-firebase
(`asNumber()` returns 0 when the value is not numeric); nativescript-firebase
(the same sentence for its `asNumber`).

Then, one line later:

```
confidence < 0   // never true, for any confidence in [0,1]
```

So escalation stops. Permanently. With no error, no log line, and a TypeScript
type that still says `number` — which is why nothing catches it. The old test
suite would have kept passing: it asserted the threshold was a number in
`[0,1]`, and `0` is a number in `[0,1]`.

The fix is to read the value as a **string** and parse it:

```ts
parseThresholds(getString(rc, key))    // accepts {"default":0.7,...}
                                      // and the legacy "0.7"
```

`parseThresholds` treats a bare number as `{default: n}` so every client that
still has the old value cached keeps working, and a bad single field is dropped
back to `default` rather than reverting the whole object.

## 2. A Remote Config parameter cannot change its type

4.4.5's plan was to change the existing parameter's value to a JSON string.
The template declares that parameter `NUMBER`, and:

- `valueType` is per-parameter (STRING | NUMBER | BOOL | JSON, default STRING).
- Changing a parameter's `valueType` is **not documented as supported**. No
  Firebase page states that a live `NUMBER` parameter can become `JSON`.
- Clients that already fetched `"0.7"` have it in their session cache anyway.

Deploying that change on the strength of an undocumented behaviour, two days
before a deadline, on the code path that decides cloud spend, is not a trade
worth making. So 4.4 adds a **new key**:

| key | type | value | status |
|---|---|---|---|
| `cloud_escalation_min_confidence` | `NUMBER` | `"0.7"` | **deprecated, frozen** |
| `cloud_escalation_thresholds` | `JSON` | `{"default":0.7,"completion":0.65,"test_result":0.5,"review_status":0.75,"deployment":0.8,"other":0.7}` | active |

The old key is left exactly as it was. A client built before 4.4 reads it and
behaves as it always did. A client built after 4.4 reads the new key, and falls
back to the old one if the new one is missing or malformed
(`resolveEscalationThresholds`). A test asserts the two keys ship the same
`default` so precedence cannot change behaviour.

Nothing in the app writes to `cloud_escalation_min_confidence` any more. It is
kept only because the template declares it and cached clients read it.

## 3. The decision is per run, the thresholds are per claim type

4.4.5's snippet is:

```ts
const threshold = thresholds[claim.claimType] ?? thresholds.default;
const shouldEscalate = abstractionConfidence < threshold;
```

That cannot run as written. `abstractionConfidence` is a property of the whole
abstraction — Stage 1 emits one abstraction per handoff, with one confidence,
and many claims of different types underneath it. At the moment of the
escalation decision there is no `claim` in scope.

So N claim types have to collapse to one threshold, and the collapse is a
product decision, not a detail:

- **MAX** (chosen) — escalate if any claim type present would escalate.
- MIN would be cheaper and is wrong. A run containing one `deployment` claim
  (threshold 0.8) and three `test_result` claims (0.5) contains a claim whose
  evidence base is weakest: "deployed to staging" has no atom it can cite.
  Taking the minimum keeps that claim on-device at confidence 0.6, which is
  exactly the case the juror exists for.

The asymmetry decides it. A needless cloud call costs a fraction of a cent; a
wrongly-kept local verdict is a wrong accusation in someone's PR review. MAX is
also monotone — adding claim types can only move the run toward *more*
escalation, never less.

Implemented as `escalationThresholdForRun` in
`packages/beta-metrics/src/escalation-thresholds.ts`.

## 4. Tuning is advisory, and its first version was backwards

4.4.5 asks for monthly tuning from override data. That data does not exist yet,
so what ships is the *computer*, not a tuned table: `tuneThresholds` takes
per-claim-type observations and returns suggestions with a stated reason. It
writes nothing.

The first implementation compared the above-threshold and below-threshold
override rates **relatively** — "above is not lower than below, so the
threshold is not separating anything, raise it". A test caught it: with 30%
above and 5% below, that condition was satisfied, so it raised the threshold on
a claim type whose threshold was working perfectly. **The rates differing is
evidence the threshold works, not evidence it does not.**

The rule is about absolute rates, and 4.4.5's words ("high", "low") have to
become numbers somewhere:

| constant | value | meaning |
|---|---|---|
| `ABOVE_WRONG_BAR` | `0.20` | one confident claim in five being overridden means confidence carries no information → raise |
| `BELOW_RIGHT_BAR` | `0.10` | fewer than one unconfident claim in ten overridden → the low-confidence band is mostly right too → lower |
| `THRESHOLD_STEP` | `0.05` | one step per month |
| `MIN_TUNING_SAMPLE` | `30` | per bucket, per claim type, before anything is suggested |

Both bars are judgement calls with no data behind them, and the code says so.

## 5. Not computable as written

4.4.5's tuning rule needs the *extraction confidence* of each claim that was
later overridden, to bucket overrides into "above threshold" and "at/below
threshold". `ClaimDoc` does not store a confidence — not on the claim, not on
the handoff. The escalation **decision** is recoverable (`verdictSource`,
citation counts), but the continuous value that drove it is not.

Recorded rather than papered over: `ThresholdObservation` takes the buckets as
input, and filling them needs a confidence field added to the handoff write in
a later phase. Nobody should assume the numbers in the tuning table were
measured.

## 6. What to check before the demo

- The template's `cloud_escalation_thresholds` must be published to the
  project, or every client falls back to the legacy `0.7` — which is correct,
  but not the point of the feature.
- `getNumber` must not appear against either key. `grep getNumber` finds it
  only on `max_diff_chars`.
- The boundary is strict `<`: confidence exactly at the threshold does **not**
  escalate. Pinned by a test, because moving it to `<=` escalates a whole
  confidence band that currently stays on-device.
