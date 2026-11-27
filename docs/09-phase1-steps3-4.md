# Phase 1 — Steps 3 & 4: Remote Config and the on-device budget

**Status:** complete, verified green.
**Scope:** the two steps that sit between "the app can authenticate" and "the app
can talk to Firestore and WASM". Both are deceptively small and both contained
a bug that would have reached production silently.

| Deliverable | File | State |
|---|---|---|
| Remote Config fetch + typed accessors | `packages/firebase-layer/src/remote-config.ts` | done |
| Validated Remote Config schema | `packages/shared-types/src/remote-config.ts` | done |
| Template-drift tests | `packages/firebase-layer/tests/remote-config.test.ts` | 7 tests |
| Character-budget decision tree | `packages/shared-types/src/budget.ts` | done |
| Truncation schema | `packages/shared-types/src/schemas/budget.ts` | done |
| Truncation tests | `packages/shared-types/tests/budget.test.ts` | 13 tests |

Repo gates: lint `44 files, no fixes`; typecheck 4/4 packages; tests **43
passing**; web build 146.83 kB (47.49 kB gzip).

---

## 1. Remote Config — four API facts that are not in the docs

Step 3 of the plan reads as "call `fetchAndActivate`". In practice four things
about `@firebase/remote-config@0.10.0` differ from the mental model, and each
one fails *quietly*.

### There is no `setDefaults()`

The namespaced v8 API had `remoteConfig.defaultConfig = {...}` as a property, and
so does the modular API — but every tutorial written before v9 says
`setDefaults()`, which does not exist in the modular build. Calling it is a
`TypeError` at runtime, and a `TypeError` inside an async init function is an
unhandled rejection that leaves the app on a blank screen.

```ts
const rc = getRemoteConfig(app);
rc.defaultConfig = { /* ... */ };   // property, not a function
```

### `getRemoteConfig`'s second argument does not accept defaults

`RemoteConfigOptions` in this version has exactly two fields, both deprecated:
`templateId` and `initialFetchResponse`. Passing
`{ defaultConfig: {...} }` is silently ignored — TypeScript permits it if the
object is typed loosely, and the app then runs with no defaults at all. Defaults
must be assigned to the instance.

### `getAll()` returns strings, and `undefined` poisons arithmetic

`getAll()` gives `{ key: "0.7" }`. A `Number()` over a missing key yields `NaN`.
`NaN` compares `false` against every threshold, so
`confidence < minConfidence` is never true and **cloud escalation silently never
fires**. The app looks healthy; the hybrid routing that the entire submission is
judged on is dead.

`getNumber` / `getString` / `getBoolean` return the instance default when a key
is absent, which is the behaviour we want. They are used exclusively.

### `minimumFetchIntervalMillis` defaults to twelve hours

43,200,000 ms. On a development machine that means the first fetch of the day
succeeds and every subsequent change is invisible for twelve hours. Dev uses `0`;
production uses one hour. Neither interval throws.

### The validation layer

Because `NaN` is the realistic failure and it is indistinguishable from a valid
number after the fact, values are parsed with Zod at the boundary:

```ts
cloud_escalation_min_confidence: z.number().min(0).max(1),
```

A malformed parameter is recovered **per field** back to the compiled default
rather than throwing, so one bad console edit cannot blank the demo. Model IDs
are shape-checked rather than enumerated — the allowed list changes faster than
the app ships — but `gemini-2.x` is rejected outright, because that family shut
down in June 2026 and reroutes from **Dec 1 2026**, one day after submission.

### Template drift

`firebase/remoteconfig.template.json` is the only copy the Firebase console
shows. If it disagrees with the code defaults, the app behaves one way before
the first successful fetch and another after — and only in production, where the
fetch takes just long enough for a judge to notice. Three tests compare the two
objects key-by-key and value-by-value with type coercion.

---

## 2. The on-device budget — where three bugs were hiding

`budgetInputs()` decides what the on-device model actually sees. The plan
specifies the decision tree; implementing it exposed three defects, all of which
produced *valid-looking output with wrong content*.

### Bug 1 — truncation cut hunks in half

The documented approach truncates the diff to a character offset. A diff cut
mid-hunk reads as a *complete* change: the model sees `@@ -1,3 +1,4 @@` with four
of its eleven added lines and reports a structural fact that was never true.

Now: the diff is split on `diff --git` boundaries and whole file sections are
kept or dropped. If a single file is larger than the whole allowance, it is cut
at `@@` hunk boundaries instead — hunks are independent, so a complete hunk is
honest evidence where a partial one is not. A `[DIFF TRUNCATED — N lines
omitted]` marker is appended so the model knows the view is partial.

### Bug 2 — the shrinker deleted the summary line it existed to preserve

Test output was shrunk by walking candidate lines in document order under one
running budget and stopping when it ran out. With a 200-line Jest log, the
`✓ does thing N` chatter consumed the entire budget **before** reaching
`Tests: 1 failed, 3 passed, 4 total` at the end. The function designed to keep
the counts deleted the counts.

Now selection is by priority, not document order:

1. count lines (`Tests:`, `Test Suites:`, `passed`, `failed`, …)
2. failure names (`● auth › refreshes token`, `--- FAIL: TestX`, `FAILED tests/…`)
3. the tail, for formats that put context there

Counts and failure names survive at any budget above a few hundred characters.

### Bug 3 — a long handoff deleted the test log entirely

The test allowance was `40% of what remains after the handoff`, with no floor.
An 8,000-character handoff against a 9,000-character budget left a
**0-character allowance** for test output. `shrinkTestOutput` then returned the
empty string, and the pass/fail counts vanished.

Worse, fixing this by adding a floor of 400 characters produced a second
problem: the diff was squeezed to 361 characters while the test log kept 400.
That is arithmetically valid and analytically useless — a token fragment of a
diff invites confidently wrong conclusions about the 49 files the model never
saw.

The resolution makes priority explicit and takes the diff's share **first**:

```
handoff  >  minUsefulDiff (500)  >  test log  >  leftover
```

```
remainingAfterHandoff = budget − handoff
diffReserve           = min(500, remainingAfterHandoff)
testAllowance         = min(testLen, remainingAfterHandoff − diffReserve)
availableForDiff      = budget − handoff − usedByTests
```

If `availableForDiff` is still below 500, the extraction escalates to cloud with
`escalationReason: "diff_too_large"` and a message that says plainly that source
context leaves the browser. It does not silently send a fragment.

### A fourth, smaller one

`truncateDiffAtFileBoundary` reported `droppedFiles: 0` while returning text
over budget, because the marker it appended pushed the result past the limit.
It now distinguishes "nothing was removed" (returns the input untouched,
`truncated: false`) from "everything was removed", and the caller never sees a
false claim of completeness.

### Guarantees the tests pin

- A surviving section is always a complete file section or a complete hunk.
- The marker is always appended when anything is dropped.
- `omittedLines` matches what was actually removed.
- The count line and at least one failure name always survive shrinking.
- A non-empty input never produces an empty output.
- `usedChars ≤ budgetChars`, always.
- A truncated diff caps absence-dependent verdicts at `UNKNOWN`.

---

## 3. Deviations added this batch

| ID | Deviation | Why |
|---|---|---|
| D-31 | Diff truncation cuts on file/hunk boundaries, never character offsets | A partial hunk reads as a complete change |
| D-32 | Test output is shrunk *before* the diff, with a reserved diff floor | A 40,000-line log can consume the whole budget |
| D-33 | Remote Config values are Zod-validated with per-field fallback | `NaN` silently disables escalation |
| D-34 | Selection by priority, not document order, in `shrinkTestOutput` | The naive version deleted the summary line |

---

## 4. Known limitation, stated plainly

`shrinkTestOutput` keeps the tail 25 lines and every line matching a summary or
failure pattern. For a format that prints neither — a bespoke CI script emitting
freeform text — the result is a slice of the tail plus nothing useful. It never
returns empty, and it never claims to be complete, but it can be uninformative.
The generic parser in Step 5 is the real answer; this function only has to avoid
destroying evidence, which it now does.

Budgeting is in **characters**, never tokens. `countTokens` is explicitly
unusable in hybrid mode — the docs state the count differs between on-device and
cloud models, so there is no honest fallback. Characters are the only
defensible unit, and `max_diff_chars` is named accordingly.

---

## 5. Next

Step 5 (Rust/WASM deterministic parser) and Step 6 (Stage-1 claim extraction).
