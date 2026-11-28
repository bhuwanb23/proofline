# 31 — Analytics Event Architecture (Phase 3.3.3)

> `packages/firebase-layer/src/analytics.ts` — 16 events, 2 user properties,
> 26 tests. Inert without a `measurementId`, which the current build does not
> have. **Read §1 before assuming any of this produces data.**

---

## 1. The module is inert in production today

Firebase Analytics needs `measurementId` (`G-XXXXXXX`) in the app config, and
`getAnalytics()` throws `analytics/argument-error` without one. This project's
`FirebaseEnv` has no such field, and `.env.example` has no such variable.

The spec says to "add your Firebase config with the measurementId, call
`getAnalytics()`". Doing exactly that would throw on every page load in the
current build.

So the module probes for the id and, when it is absent, returns a **no-op
implementation** rather than initialising. Every call site is written
unconditionally; there is not one `if (analytics)` in the codebase, which is the
version of this design where one of twenty sites eventually forgets.

**Consequence, stated plainly:** this is architecture, not measurement. No event
in §3 has ever been sent to a real Analytics property, no dashboard in §5 has
ever been rendered, and the override-rate metric in Dashboard 3 does not exist as
a number. The instrumentation is correct and tested; the pipe is not connected.

Turning it on is one env var plus a Firebase console toggle:
`VITE_FIREBASE_MEASUREMENT_ID=G-XXXXXXX` → `getMeasurementId()` returns it →
`getAnalytics()` succeeds. Nothing else changes. That is deliberate — the switch
should not require a code change, because a code change is a reason to defer it.

---

## 2. Why a typed catalog and not `logEvent(name, params)`

Firebase's own API takes a string and a bag of numbers. That is maximally
flexible and it fails silently: a typo in the event name, or a param Firebase
rejects, produces **no error anywhere**. The sink swallows throws by design
(monitoring must never break the product), so a broken event is an event that
never arrives — indistinguishable from a feature nobody uses.

The catalog is a discriminated union:

```ts
analytics.emit({
  name: "verdict_received",
  params: { verdict: "SUPPORTED", claim_type: "test_result", ... }
});
```

- A misspelled event name is a compile error.
- A missing required param is a compile error.
- A param that is not on that event is an excess-property error.
- `params` has no index signature, so a typo inside it cannot hide.

Sixteen events is also well inside Firebase's 500-name ceiling, and the test
asserts it. That is not housekeeping: past 500, Firebase stops accepting new
names, so a sprawling catalog fails by going quiet.

### The param trap that this design exists to prevent

Firebase throws on a `null` param. It throws on an array param. Both throws land
in a `catch {}` that exists so monitoring cannot break the product.

Which means: `{ escalation_reason: null }` and `{ error_types: ["a","b"] }` are
events that vanish without a trace. The spec asks for `error_types: string[]`
directly — a shape Firebase cannot accept.

Both are handled explicitly:

| spec shape | what is sent | why |
|---|---|---|
| `escalation_reason: string \| null` | `""` when nothing escalated | `""` is a real state ("no escalation") and distinct from absent in a group-by |
| `error_types: string[]` | sorted, deduped, comma-joined | deterministic, so a group-by does not return one row per permutation |

`flattenParams` is the single choke point, and a test asserts that no value it
produces is ever an array, object, null, or undefined.

---

## 3. The catalog

### Activation funnel

| event | fires when | params |
|---|---|---|
| `handoff_verification_started` | the Verify button is clicked | `input_length_chars`, `diff_length_chars`, `test_output_length`, `truncation_applied` |
| `device_model_initialized` | `initializeDeviceModel()` resolves | `nano_available`, `init_duration_ms`, `escalation_reason` |
| `claims_extracted` | Stage 1 completes and Zod validates | `claim_count`, `inference_source`, `extraction_duration_ms`, `abstraction_confidence` |
| `evidence_parsed` | the WASM parser returns | `files_changed`, `tests_total`, `tests_failed`, `parse_errors_count`, `parse_duration_ms` |
| `verdict_received` | each cloud classification completes | `verdict`, `claim_type`, `inference_source_stage1`, `classification_duration_ms` |
| `verification_completed` | the handoff is set to `complete` | `total_claims`, five verdict counts, `total_duration_ms` |

### Engagement

| event | fires when | params |
|---|---|---|
| `evidence_drawer_opened` | View is clicked on a claim card | `verdict`, `claim_type` |
| `verdict_overridden` | a human override is saved | `original_verdict`, `new_verdict`, `claim_type`, `had_reason` |
| `handoff_exported` | Download or Copy is clicked | `claim_count`, `contradicted_count`, `overridden_count` |
| `verdict_feedback_positive` | thumbs up | `verdict`, `claim_type`, `inference_source` |
| `verdict_feedback_negative` | thumbs down, after the reason | `verdict`, `claim_type`, `inference_source`, `feedback_category` |

### Retention

| event | fires when | params |
|---|---|---|
| `session_start_with_prior_handoffs` | sign-in, and handoffs already exist | `prior_handoff_count`, `days_since_last_verification` |
| `new_handoff_started` | a verification that is not the user's first | `session_number`, `days_since_last` |

### Errors

| event | fires when | params |
|---|---|---|
| `extraction_failed` | Stage 1 throws or Zod rejects | `failure_type`, `inference_source`, `retry_attempted` |
| `classification_failed` | one Stage 2 call throws or fails validation | `failure_type`, `claim_type` |
| `wasm_parse_error` | the parser returns a **degrading** tag | `error_types`, `diff_format`, `test_format` |

---

## 4. Two decisions worth defending

### 4.1 `wasm_parse_error` delegates to the parser, it does not judge

The first version of this module kept its own `failure` / `advisory` table and
classified the parser's 19 literal tags by hand. That was wrong, and the drift
test caught it.

`parseErrorsToCodes()` in `packages/evidence-parser` already sorts the same tags
into `degraded` (the reading is affected) and `informational` (it is not). It is
a **richer** model than a binary split:

- `junit_xml_malformed` — genuinely changes the counts → degraded → failure
- `no_timestamp_in_diff` — fires on almost every real diff, and is deliberately
  *not* a warning because a permanent warning is indistinguishable from no
  warning → informational

My hand-written table missed both `junit_xml_malformed` and
`ci_exit_code_implied_failure` entirely, and it had `binary_files_only` and
`diff_truncated_by_parser` in the wrong buckets.

So the module now calls the parser. The rule: **when two components would
disagree about the same fact, one of them should be asking the other.** A second
hand-maintained table drifts on the first change and the drift is invisible — the
dashboard keeps working and quietly reports different numbers than the parser
believes.

A test reads `parse.ts`, extracts every tag it can push, and asserts the
Analytics view matches the parser's view tag by tag. The extraction is
deliberately naive-but-broad (scan every `errors.push(...)` for string literals)
because the parser writes tags in three shapes: a literal, a ternary, and a
template literal with a count.

### 4.2 Three of the five user properties are absent

The spec asks for `team_size_range`, `beta_wave`, and `primary_language`. None
of them has a data source in the client:

- **`team_size_range`** and **`beta_wave`** are collected by
  `packages/beta-metrics/src/screening.ts`, which runs **before** a team is
  admitted. That data never reaches the browser. The app has no team concept at
  all — `teamId` exists only as an optional client hint on feedback documents.
- **`primary_language`** is not known either. It could be *inferred* from diff
  file extensions, but Proofline is not a single-language tool and the guess
  would be wrong for every polyglot repo, which is most of them. A wrong
  segmentation is worse than none.

Emitting `"unknown"` for these would put a fifth of the user base into a bucket
meaning *"we did not implement this"*, and a dashboard grouped by it reads as a
finding about users rather than a gap in the instrument.

The two that remain — `nano_available` and `ci_system` — are both known to the
browser for real. `ci_system` reuses the parser's own `TestFormat` values
(`jest-vitest`, `pytest`, `go`, `maven`, `gradle`, `junit-xml`, `github-actions`,
`generic`, `none`), so the property and the `test_format` param cannot disagree.

If team-size segmentation becomes important, the join belongs server-side against
the screening data. It does not belong in a client property.

---

## 5. The dashboards, and what each can and cannot answer

These are documented so the queries are written down even though none has been
built. Each names the trap.

### Dashboard 1 — Activation funnel

`handoff_verification_started` → `verification_completed` → `handoff_exported`.

**Trap:** the drop from started to completed is not all abandonment. A user
whose extraction failed never reaches completion and is correctly counted as a
drop, but the cause is in Dashboard 5's error events, not in the funnel. Read
them together or the funnel will be misdiagnosed as a UX problem.

### Dashboard 2 — Verdict distribution

Count of `verdict_received` grouped by `verdict`.

**Trap:** this is a distribution over **claims**, not over handoffs. One handoff
with forty claims outweighs forty handoffs with one claim each by a factor of 40.
For the per-handoff view, use `verification_completed`'s counts.

### Dashboard 3 — Override rate

`verdict_overridden` events ÷ the claim count from `verification_completed`.

**Trap:** this is a proxy for inaccuracy, and a leaky one. It misses wrong
verdicts the user did not notice, and it includes correct verdicts the user
overrode for stylistic reasons. It is the best client-side signal available and
it is **not** ground truth. `JudgedClaim` in the live eval (docs/26) is ground
truth. Do not let the two be reported as the same number — see docs/29 §4 for
why mixing a satisfaction signal with an accuracy signal produces phantom
regressions.

### Dashboard 4 — Retention cohort

Cohort on users whose first `verification_completed` was in week 1; retention is
the share completing one in week 2, 3, 4.

**Trap:** a fifty-team beta. Cohort analysis on a base this small produces
numbers that move by 20 percentage points when one team churns. Use it for
direction, quote absolute counts, and never quote a percentage without the
denominator.

### Dashboard 5 — Inference source distribution

`claims_extracted` grouped by `inference_source`, plus the `nano_available` user
property.

**Trap:** `on_device` is not better or worse by nature — it is what happened when
the cloud was unreachable or the model was available. Comparing verdict accuracy
across the two is **not a controlled experiment**: the populations are assigned
by circumstance (docs/29 §4). Use this to understand availability, not quality.

---

## 6. Testing

26 tests, in `packages/firebase-layer/tests/analytics.test.ts`.

The ones that matter:

- **Param validity.** No value `flattenParams` produces is an array, object,
  null, or undefined — the silent-vanish class.
- **Inertness.** No `measurementId` → no event, no throw. No app → same.
- **Queue behaviour.** Events logged before the support probe resolves are held,
  not dropped (the cold-start run is the one worth measuring), and the queue is
  bounded at 64, dropping the **oldest** so the run-completion events survive.
- **A throwing SDK never reaches the caller.**
- **Parser agreement.** Every tag the parser can emit, cross-checked against the
  parser's own severity, read from its source.
- **Label drift.** Verdicts, claim types, inference sources, and feedback
  categories compared against `shared-types` and `beta-metrics`. These enums are
  restated in the catalog rather than imported, because they are an external
  contract with the dashboards — so a rename must fail here instead of splitting
  a group-by two ways in the console.

Mutation-checked: changing one verdict label in the catalog fails the drift test.
Making the analytics severity table disagree with the parser fails the agreement
test.

---

## 7. Known gaps

| gap | consequence |
|---|---|
| No `measurementId` | nothing is sent; §1 |
| 15 of 16 events have no call site | the catalog is built; only the two feedback events are emitted, from 3.3.1 |
| No dashboards built | §5 is a specification, not a screenshot |
| No consent surface | Analytics loads without a cookie/consent prompt. Acceptable for a closed beta invite; **not acceptable before public launch in the EU/UK** |
| Circular `firebase-analytics` ↔ `firebase` chunk warning | pre-existing, verified by building at HEAD; the chunk is still lazy and 4.43 kB gzip so 2.4.4 is unaffected, but the `manualChunks` rules should be reconciled |

The honest summary: **this is the schema, the encoding rules, and the tests. The
instrument is not yet reading anything.** That is a deliberate stopping point per
the 3.3.3 scope decision (catalog + typed emitters + tests; call sites follow in
3.3.4), and it is stated here rather than left to be discovered.
