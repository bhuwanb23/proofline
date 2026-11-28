# 28 — The test suite that failed one run in five

**Date:** 2026-11-28
**Found while:** adding documentation, i.e. not looking for it.
**Fixed:** two flaky perf tests, a missing devDependency, and a CI job that could
never have passed.

---

## 1. How it surfaced

I ran `pnpm test` as part of a routine gate check. It failed. I ran it again. It
passed. I ran it three more times: all passed. That is the shape of a flake, and
the honest response to "it passed on retry" is not relief.

So I ran it fifteen times.

```
recursive run 1 exit=0
recursive run 2 exit=0
recursive run 3 exit=0
recursive run 4 exit=0
recursive run 5 exit=1        ← the reproduction
recursive run 6 exit=0
```

**~1 failure in 5 runs.** Every green run before this had a 20% chance of being
followed by a red one, and the only reason it had never been seen is that nobody
had run the full suite six times in a row.

## 2. Why the error message was useless

The failure was reported as:

```
TypeError: Map.groupBy is not a function or its return value is not iterable
    at formatErrorAttempts (vitest/dist/chunks/cli-api.js:9404:17)
    at DefaultReporter.printTaskErrors
```

`Map.groupBy` is a Node 22 builtin. The sandbox runs Node 20. **vitest's default
reporter crashes while trying to PRINT a failure**, and the crash message replaces
the failure. The real assertion was invisible.

This is a known wart in this project's notes. Reaching an actual error required
running the six workspaces concurrently with `--reporter=json`, which bypasses the
broken reporter and writes structured results even when tests fail:

```bash
for pkg in packages/*/ apps/web; do
  (cd $pkg && npx vitest run --reporter=json --outputFile=/tmp/$(basename $pkg).json) &
done; wait
```

That produced the real message in one shot:

```
evidence-parser: adversarial input cannot hang the parser
                 bounds deeply repeated markers :: TestTimeoutError: Test timed out in 5000ms.
```

## 3. Root cause: 6 processes, 2 cores, wall-clock assertions

`pnpm test` is `pnpm -r --if-present test`, which runs **all six workspaces
concurrently**. The machine has **2 cores**. So six vitest processes — each with
its own worker pool — contend for two cores while `packages/evidence-parser` asserts
wall-clock time limits.

Measured directly, for `bounds deeply repeated markers`:

| condition | measured | budget | |
|---|---|---|---|
| idle, single process | 178 ms | 900 ms | 5× headroom |
| 4 CPU burners + tsx process | 347 ms | 900 ms | fine |
| inside `pnpm test` (6 concurrent suites) | **~1.6 s** | 900 ms → 5 s timeout | **fails** |

The budget was never wrong. The assumption that a wall-clock measurement is a
property of the parser — rather than of the parser *plus whatever else is on the
box* — was wrong.

CI does the same thing: `ubuntu-latest` is a 2-core runner and `pnpm test` is a
single step. **This test would have flaked in CI at the same rate**, and the
project has never run CI (nothing has been pushed), so nobody found out.

## 4. The second flake, which is worse

Once the pathological tests were fixed, three more failures appeared in the same
fifteen runs, pointing at a different test:

```
× scales roughly linearly rather than quadratically  85ms
```

That test asserts a **ratio**: parse 25 files, parse 50 files, divide. Measured
over 25 trials:

| condition | median ratio | max ratio | over 4.0 budget |
|---|---|---|---|
| idle | 2.06 | 2.71 | 0 / 25 |
| 4 CPU burners | 2.08 | **8.31** | **3 / 25** |

A ratio of two noisy wall-clock numbers inherits both noises multiplied, and a
momentarily slow *divisor* sample inflates every ratio in that pass.

**The tempting fix is wrong.** Raising the budget from 4 to 8 would stop it
failing — and would also hide the quadratic regression the test exists to catch,
because 25→50 files under true O(n²) behaviour is roughly 4×. You would replace a
noisy test with a useless one.

## 5. What the fix actually is

Both tests now take the **minimum** of several rounds, with a pause between rounds
so the rest of the suite gets a window on the CPU:

```ts
async function medianUnderLoad(fn, runs, budgetMs, rounds = 4): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let round = 0; round < rounds; round++) {
    if (round > 0) await yieldToTheBox();   // setTimeout(0) — let others run
    best = Math.min(best, median(fn, runs));
    if (best < budgetMs) break;
  }
  return best;
}
```

Why the minimum is the right statistic here, and not a cheat: **contention can only
make a measurement slower, never faster.** The slowest samples are contaminated by
other processes; the fastest sample is the closest available estimate of the
parser's own cost. A genuine algorithmic regression is slow in *every* round, so it
inflates the minimum too and still fails the budget.

That asymmetry is what makes this different from loosening a threshold. The budget
values are unchanged: 5 ms, 120 ms, 400 ms, 900 ms, ratio < 4.

Adversarial tests also got an explicit 30 s timeout, so a real hang still fails the
run but reports *milliseconds* instead of dying of timeout with no number attached.

**Result: 0 failures in 15 consecutive runs**, from ~3 in 10 before.

## 6. Two things this exposed about CI, which has never run

Investigating the flakes required a Firestore emulator. That led to two findings
that have nothing to do with timing:

### (a) `firebase-tools` was never a dependency

`.github/workflows/ci.yml` line 184 ran:

```yaml
pnpm exec firebase-tools emulators:start --only firestore
```

`firebase-tools` appears in neither `package.json` nor `pnpm-lock.yaml`. It was
never installed. **That command fails with "Command not found", the emulator never
starts, and the wait-for-emulator loop after it would have caught it** — line 190
loops 60 seconds and then exits 1. So `test-integration` would have failed on its
first step every time.

Fixed: `firebase-tools@13` is now a root devDependency, and CI invokes
`pnpm exec firebase` (the binary the package actually ships).

### (b) The unit-test job could not have passed either

`test-ts` runs `pnpm test`, which includes `packages/security`. Thirty-six of those
tests connect to Firestore at `127.0.0.1:8080`, and `requiresEmulator()` **throws**
when it is absent — deliberately, with a long comment explaining that a security
suite which skips silently reports coverage that does not exist. `test-ts` has no
emulator. So it would have failed 36 tests.

Both jobs were written to fail, in opposite directions: one had a missing tool, the
other had a missing service. Neither was discovered because **nothing has ever been
pushed to a remote**. Every CI claim in this repo's docs is a claim about a YAML
file that has never been executed.

Fixed by splitting the scripts honestly:

| script | runs | needs emulator |
|---|---|---|
| `pnpm test:unit` | all workspaces; `security` runs only its offline files | no |
| `pnpm test` | everything, complete | yes |

`test-ts` now runs `test:unit`; `test-integration` runs `pnpm test` with a real
emulator. 599 tests without one, 635 with.

## 7. The uncomfortable summary

Three defects, none of them found by reading code:

1. Two perf tests that measured the machine as much as the parser.
2. A devDependency that was invoked but never installed.
3. A CI job that required a service it did not start.

All three share a cause: **assertions that were true only on an idle machine, and a
green suite that had never been run on a busy one.** `pnpm test` was run many times
during earlier phases, always once, always alone. A single run of a flaky test tells
you almost nothing — which is exactly why "it passed when I tried it" is not a
verification.

The reproduction method is worth keeping: **run the full suite ten times and count
failures.** It costs four minutes and it is the only way to distinguish "fixed" from
"didn't happen this time."

## 8. Files changed

| file | change |
|---|---|
| `packages/evidence-parser/tests/perf.test.ts` | `medianUnderLoad`, min-of-rounds ratio, 30 s adversarial timeouts |
| `package.json` | `firebase-tools@13` devDependency; `test:unit` script |
| `packages/security/package.json` | `test:offline` script |
| `.github/workflows/ci.yml` | `pnpm exec firebase`; `test-ts` runs `test:unit` |
