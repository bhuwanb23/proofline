# Phase 2.4 — performance baseline, instrumentation, optimisation

Covers spec section 2.4. Sections 2.1–2.3 are in
[`19`](./19-phase2-connectivity-parser.md) and
[`20`](./20-phase2-staleness-prompt-refinement.md).

**§6 is the honest part.** Half of the spec's measurement matrix needs a browser,
Gemini Nano and a live Firebase project. What could be measured was measured;
what could not is listed rather than estimated.

---

## 1. Instrumentation (`timing.ts`)

`packages/firebase-layer/src/timing.ts` records the spec's thirteen marks,
computes its nine intervals, checks them against the 2.4.4 budget, and emits
either a console table (development) or an Analytics event (production).

### Design decisions that are not obvious

**A module, not `console.time`.** A `console.time` call cannot be aggregated,
cannot be compared across conditions, and disappears when the tab reloads. The
spec asks for a baseline *and* a budget that holds — both need measurements that
outlive the tab that produced them.

**Missing marks are `null`, never `0`.** This is the single most important
property in the file. A missing `T6` reported as `0 ms` makes WASM parse look
instantaneous and therefore optimal, hiding the exact bug — a mark that was never
recorded — that the instrumentation exists to catch. `timingEventParams` goes
further and **omits** unrecorded intervals from the Analytics event entirely,
because a zero in an aggregate is a real data point in someone's percentile: a run
that never reached `T12` would pull time-to-all-badges downward and make the
system look faster than it is.

**Per-run recorder, not store state.** Marks are written from async paths
interleaved with `await`s. Putting them in Zustand would trigger a re-render per
mark during the exact window where the UI must stay responsive — the measurement
would perturb the thing it measures.

**First-wins on a duplicate mark.** Double-marking is realistic (a retry, a
double render). Second-wins would replace the true instant with a later one and
make the run look slower than it was, which biases toward optimising something
that is fine. Duplicates are reported so the instrumentation bug is still visible.

**`performance.now()`, with a `Date.now()` fallback only when `performance` is
entirely absent.** Monotonic time matters: an NTP correction mid-run would
otherwise produce a negative interval.

**The clock is injectable** (`now?: () => number`) so the tests are exact
arithmetic rather than tolerances.

### Budget scope — a deliberate departure from a flat table

`PERFORMANCE_BUDGET_MS` holds the five numeric targets. `BUDGET_SCOPE` decides
which conditions each applies to:

| Interval | A | B | C | D |
|---|---|---|---|---|
| `wasm_parse` | ✓ | ✓ | ✓ | ✓ |
| `handoff_write` | ✓ | ✓ | ✓ | ✓ |
| `first_verdict_latency` | ✓ | ✓ | ✓ | ✓ |
| `time_to_first_badge` | ✓ | — | ✓ | — |
| `time_to_all_badges` | ✓ | — | ✓ | — |

The spec states the badge targets for **Condition A with Nano warm**. Holding a
cold-start (B) run to them would make every B run "fail the budget" and send
someone optimising the model download — which no amount of app work removes.
Condition D is exempt for the same reason: a 2,000-line diff is where truncation
kicks in, and forcing it under a medium-input target would mean sacrificing
correctness on the large case to hit a number that was never about the large case.

**Boundaries are `>`, not `>=`.** Exactly 10.0 ms passes the 10 ms WASM budget. A
target of "under 10 ms" that fails at exactly 10.0 ms is un-ownable on a noisy
machine, and a flapping budget gets ignored.

### Where each mark is taken

All in `apps/web/src/hooks/useHandoffVerification.ts`.

| Mark | Site |
|---|---|
| T0 | first statement after the run guard, before any `await` |
| T1 | after `createHandoff` resolves |
| T2 | after `initializeExtractionDevice` — readiness *or* confirmed unavailability |
| T3 | immediately before `extractClaims` |
| T4 | after `extractClaims` resolves (it only resolves on a Zod-valid response) |
| T5/T6 | either side of `parseWithBestEngine` |
| T7 | after the batched claim write commits |
| T8 | after `buildVerdictRequests`, before `classifyAllClaims` |
| T9 / T11 | first and last verdict in the persistence callback |
| T10 / T12 | next `requestAnimationFrame` after the first / last verdict |

T10 and T12 are marked in `requestAnimationFrame`, which runs *before* the frame
paints but *after* React has committed the DOM for it. That is the closest
measurable approximation of "render complete" available to a web page, and it is
stated as an approximation rather than sold as an exact paint time.

**Failed runs emit nothing.** The report is created after the last `await`. A run
that threw never reaches it — deliberate, because an aborted run's timings
describe a path the user did not take, and emitting them as normal runs would drag
every percentile toward "fast".

---

## 2. Production monitoring

`createAnalyticsTimingSink(app)` in `packages/firebase-layer/src/timing-sink.ts`
sends each completed report to Firebase Analytics as
`handoff_verification_timing`.

Four things it does deliberately:

1. **Lazy SDK load.** A static `import "firebase/analytics"` put ~4.4 kB gzipped
   into the first-paint bundle for a module that is not needed until a
   verification *completes*. It is a dynamic import, in its own chunk.
2. **Events queue until the support probe resolves.** The first run of a session
   is the cold-start run — precisely the one worth measuring — so dropping its
   event would bias the baseline toward warm runs. The queue is capped at 32.
3. **`isSupported()` is checked.** Firefox and privacy-hardened Chromium reject
   Analytics init outright; calling `getAnalytics` there throws from inside a
   click handler, which the user sees as "verification failed" with no
   explanation.
4. **A throwing sink is swallowed.** Instrumentation must never break the feature
   it measures. A rejected `logEvent` — ad blocker, consent, quota — would
   otherwise surface as a failed verification with a stack trace in performance
   code.

---

## 3. Optimisations

### Opt 1 — WASM binary size: applied, and the 80 KB target is NOT met

`scripts/optimize-wasm.sh`, wired into `build:wasm`.

```
147,646 B → 137,880 B   (−9,766 B, −6.6%)   gzip 60,319 → 58,999 (−1,320)
```

**The spec's <80 KB target is not met, and cannot be met by optimising.** Three
concrete reasons, each measured rather than argued:

- **`-Oz` is within 0.2% of `-O3`** (137,880 vs 137,635 B). The binary is not
  bloat that a better pass removes; it is the code that is there.
- **The code is not removable.** The crate is 11 parsers + the Rust runtime
  (formatting, `dlmalloc`, panic machinery). Trimming further means deleting
  parsers, which is not an optimisation.
- **`opt-level = "z"` was measured in Phase 1 and rejected** — 96,686 B vs
  107,840 B, but parse throughput collapsed 2–4x. The full table is in
  `Cargo.toml`.

What the target got wrong: **it optimises the wrong number.** The budget that
matters is *transfer* size, and the binary gzips to 59 kB against a 208 kB
Firebase chunk that loads on the same critical path. `wasm-opt` was still applied
— 1.3 kB off the wire is free — but the 80 KB figure is recorded as missed rather
than chased.

**The flags are load-bearing.** `wasm-opt` 117 refuses rustc 1.100 output without
`--enable-bulk-memory --enable-nontrapping-float-to-int`: those proposal features
are on by default in LLVM and off by default in the binaryen validator. Without
them the command prints a validator dump and **produces no output file**, so the
build appears to succeed while shipping the unoptimised binary. The wrapper fails
loudly instead, and refuses to install output that is larger than its input or
under 10 KB.

### Opt 2 — classification parallelism: already done in Phase 1

`classifyAllClaims` calls `Promise.all` over every request. Verified, not
re-implemented. T8 is marked once at the fan-out, not per request.

### Opt 3 — Stage 1 → Stage 2 overlap: deliberately skipped

The spec itself calls this minor ("WASM is so fast it's not meaningful"). Measured
here, WASM parse is **0.38 ms at 500 lines** — against a cloud round trip of
1–3 s. The overlap would save under a millisecond and would require classifying
before the evidence exists, which is exactly the failure the two-stage split
prevents.

### Opt 4 — Firestore write batching: applied

`createClaimsBatch` commits every claim in one `writeBatch`. Both paths now build
their payload from one `claimPayload()` function, so a field added to one cannot
be forgotten in the other.

The tradeoff the spec identifies is real and was resolved the way the spec
suggests: a batch commits atomically so claims appear together. **Verdicts stay
progressive** — those are where watching results land tells the user the system is
working.

### Opt 5 — Remote Config caching: applied

On a failed fetch, values are restored from a `sessionStorage` cache written by
the last *successful* fetch, and a single background retry is armed at 30 s.

Decisions worth recording:

- **`sessionStorage`, not `localStorage`.** The spec's concern is that a failed
  fetch leaves defaults in place for a session. Local storage would carry a stale
  prompt version across days, so a rollback done today would not reach a tab
  opened tomorrow until its next successful fetch. Session storage bounds
  staleness at exactly the lifetime the spec cares about.
- **The cache is used only when nothing is activated.** A throttled fetch still
  has the previous activation in place, which is newer than anything this session
  wrote — overwriting it would be a downgrade dressed as a recovery.
- **Validated on read.** A cache written by a previous build can have a shape
  this build rejects; an unvalidated cache is a way for an old deploy to keep
  running inside a new one.
- **The retry is single-shot, and never on a throttle.** Re-fetching into a
  throttle interval earns another throttle; the SDK's own timer is better.

### Opt 6 — WASM lazy loading: **this one found a real bug**

The spec proposes moving the WASM load from app startup to the click. It was
already off the first-paint path — but nothing in the app called
`initWasmParser()` outside the diagnostics screen. Because `parseWithBestEngine`
is synchronous and only uses the WASM engine when a module is *already resolved*,
**every real verification silently ran the TypeScript parser**. The WASM was
built, hashed, listed in the build report, and never used.

Fixed by starting the load at T0. That fixes the bug *and* satisfies the spec's
intent better than the spec's own suggestion: the fetch and instantiation overlap
model initialisation and Stage 1 inference (seconds), so it costs nothing on
T0→T12 while staying off the page-load path. Not awaited — a failed load is a
legitimate outcome and awaiting would add the 3 s WASM timeout to every run on a
machine where it cannot load.

---

## 4. Measurements

### What this environment can measure

`scripts/perf-baseline.mts`, Node v20.20.2, linux/x64, WASM engine, 9 iterations
per row with the first (JIT warm-up) discarded, median reported:

| Workload | Input | Median | Min | Max |
|---|---|---|---|---|
| Medium diff (≈500 lines), WASM | 5 KB | **0.38 ms** | 0.32 | 2.89 |
| Large diff (≈2000 lines), WASM | 20 KB | **1.25 ms** | 0.62 | 1.30 |
| 10,000 lines, WASM | 101 KB | **2.50–5.31 ms** | 2.19 | 9.78 |
| Medium, TS reference | 5 KB | 0.43 ms | 0.34 | 2.97 |
| Large, TS reference | 20 KB | 1.12 ms | 0.81 | 1.78 |

**WASM parse budget (<10 ms at 10,000 lines): PASS**, with margin. The 10k row
varies between 2.5 and 5.3 ms across runs on this shared sandbox; the worst single
sample observed was 9.78 ms, which is why the reported figure is a median and why
the budget is not claimed as "comfortable".

The TS reference is not slower than WASM on these inputs, which is worth stating:
at realistic input sizes both are well under a millisecond and the WASM's value is
consistency and a single implementation across tiers, not raw speed.

### What this environment cannot measure

| Interval | Requires |
|---|---|
| T0→T2 model init | Chrome + Gemini Nano (present or absent on real hardware) |
| T2→T4 Stage 1 | a live Firebase AI Logic call |
| T6→T9, T8→T11 verdicts | the same |
| T9→T10, T0→T10, T0→T12 | all of the above plus a real paint |
| Condition A vs B | a warm vs cold Nano download |

**No numbers are given for these.** The spec gives expected ranges (3–8 s to first
badge in A, 8–20 s in B); repeating them here as if measured would be fabrication,
and a fabricated baseline is worse than none because it gets quoted as a target.

**Consequence for the product claim, stated plainly:** ProofLine cannot currently
claim a latency number it has not measured. The three badges-and-render budgets
are hypotheses supported by the spec's estimates and by the parts that *were*
measured — WASM parse at 2.5 ms and a batched claim write mean the non-network
portion of T0→T12 is under 10 ms total — but the network and model portions, which
dominate, are unmeasured.

`perf-baseline.mts` prints exactly this list on every run, so the gap is visible
to whoever runs it rather than being buried in a doc.

### The measurement protocol that is still owed

Four conditions × 5 iterations, median, per spec 2.4.1:

- **A** — Nano pre-downloaded and warm, 100 Mbps+, medium input
- **B** — Nano just downloaded, first inference
- **C** — Nano unavailable (`strict_local_only` false, cloud routing)
- **D** — 2,000-line diff, truncation active

Run from the app with the browser console open; each run prints a timing table and
the `condition` field is passed into `verify()` as its second argument. Record the
medians in §5.

---

## 5. Performance budget status (2.4.4)

| Target | Status |
|---|---|
| Initial page load (TTI) < 3 s on 4G | **Not measured.** Needs Lighthouse against a real build. Unchanged from Phase 1. |
| Time to first verdict badge < 10 s (A, warm) | **Not measured.** Needs Nano + Firebase. |
| Time to all verdict badges < 15 s (A, warm) | **Not measured.** |
| WASM parse < 10 ms for < 10,000 lines | **PASS** — 2.5–5.3 ms median, worst sample 9.78 ms. |
| Firestore write (create handoff) < 500 ms | **Not measured.** Needs a project. |
| Cloud classification < 3 s per claim (P95) | **Not measured.** |

**Three of six are unmeasured, not failed.** The instrumentation that will measure
them is now in place and running on every verification, in development and
production. What is missing is a browser and a project, not code.

---

## 6. Bundle effect

| Asset (gzip) | Before | After | Δ |
|---|---|---|---|
| app JS | 70.81 kB | 72.71 kB | +1.90 |
| react | 120.41 kB | 120.41 kB | — |
| firebase | 207.05 kB | 207.72 kB | +0.67 |
| firebase-analytics | — | 4.43 kB | **new, lazy** |
| CSS | 6.47 kB | 6.47 kB | — |
| **WASM** | 60.25 kB | **59.22 kB** | **−1.03** |

The +1.90 kB on the app chunk is `timing.ts` plus the batch-write and Remote
Config code. The Analytics chunk is **not** on the first-paint path — it was,
briefly: `vite.config.ts` had a blanket `manualChunks` rule folding every
`@firebase/*` package into one eager chunk, and Rollup honours `manualChunks` over
dynamic-import splitting. Adding a more specific rule for `@firebase/analytics`
restored the split, and the main Firebase chunk went back to 207.72 kB.

---

## 7. Two tooling bugs worth recording

Both cost significant time and both are the kind that recur.

### `biome check --write --unsafe` silently deletes `console.log`

`noConsoleLog` is configured as `warn`, but biome classifies its fix as *unsafe*
and `--unsafe` applies unsafe fixes. Every `console.log` in the perf harness was
rewritten away, leaving `for (const r of rows) {}` — empty loops. The script then
ran, exited **0**, and printed nothing. Three separate debugging passes went into
"why does this exit silently" before the empty loop was spotted by reading the
file instead of the output.

Fixed by disabling `noConsoleLog` for `scripts/**` in `biome.json`, where console
output *is* the interface. The general lesson: `--unsafe` is not a formatter, and
a linter that rewrites code should be diffed before it is trusted.

### `npx` fetched a different `tsx` than the workspace had

`tsx` was not in `devDependencies`, so `npx tsx` downloaded a fresh copy into
`~/.npm/_npx/…` on every invocation. That copy's esbuild rejected `.mts` input in
ways the workspace never reproduced, and the resulting failure presented as a
**silent exit with code 0** rather than a stack trace. `tsx` is now a real
devDependency and the harness is invoked through `node_modules/.bin/tsx`.

### And one genuine bug the harness caught

While wiring opt 6, the measurement header said `wasm loaded` while every row
said `engine: typescript`. That disagreement — not any single number — is what
exposed the fact that the seam was being installed into a *different module
instance* than `parseWithBestEngine` closes over. If the table had printed only
timings, the run would have looked fine.

---

## 8. Results

| Gate | Before | After |
|---|---|---|
| Unit tests | 462 | **494** |
| — shared-types | 86 | 86 |
| — evidence-parser | 161 | 161 |
| — security | 25 | 25 |
| — firebase-layer | 164 | **196** |
| — web | 26 | 26 |
| e2e | 16 | 16 |
| Rust | 12 | 12 |
| **Total** | **490** | **522** |
| Lint (files clean) | 135 | 142 |
| Typecheck | 0 errors | 0 errors |
| Build | OK | OK |

+32 in firebase-layer: 23 timing, 5 claims-batch, 4 Remote Config cache.

## 9. Known limitations

1. **The 80 KB WASM target is missed at 137.9 kB.** Explained in §3/opt 1 with
   measurements; the transfer size is 59 kB gzipped, which is the number that
   affects load time.
2. **No browser-measured latency exists.** Every interval that involves a model
   call, a network round trip or a paint is unmeasured. §4 lists them.
3. **Condition B is unexercised by construction.** Distinguishing warm from cold
   Nano requires clearing the model cache on a real device; nothing in the app can
   detect it, so `condition` is passed by the caller.
4. **T10/T12 are `requestAnimationFrame` approximations,** not paint timestamps. A
   `PerformanceObserver` on `largest-contentful-paint` would be more accurate and
   would not tell you which badge painted.
5. **The 10k parse figure varies 2.5–5.3 ms** on this shared sandbox. It is well
   inside the budget under any sample observed, but the variance is real and a
   dedicated machine should be used before publishing a number.
