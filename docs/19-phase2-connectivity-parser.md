# Phase 2.1.5–2.2 — Connectivity, App Check, and the Parser Expansion

This batch did three things that had nothing to do with each other except that all
three were about surviving real input: offline behaviour, App Check failure modes,
and four new parser capabilities.

---

## 2.1.5 — Firestore offline and connectivity

### What actually works offline

Worth stating plainly, because the whole design follows from it:

| Works offline | Does not |
|---|---|
| Reading previously loaded data from cache | First load of data never fetched |
| Real-time listeners firing from cache | Transactions (need a server round-trip) |
| Writes queueing and syncing on reconnect | Cloud Function calls (HTTPS) |
| Pending writes reflected immediately (optimistic) | Auth token refresh over a long outage |
| | `serverTimestamp()` — null until synced |

That asymmetry is why the app blocks *starting* work offline but allows
*correcting* it. A verification needs a Firestore write and two AI calls; all
three need a network. An override is a Firestore update, which queues. Blocking
the second would throw away work the user can actually complete — and the promise
that a human can always correct the machine is the product's whole thesis, so it
is the last thing that should ever become connectivity-gated.

### Two sources of truth, neither trusted

`navigator.onLine` is free and immediate and it lies: it reports `true` for a
captive portal, a VPN that dropped its route, and a laptop with an associated but
dead Wi-Fi link. Its `false` is trustworthy; its `true` only means an interface is
up.

Firestore's connection state is authoritative *for Firestore* but says nothing
about whether an AI call will work, and takes seconds to settle after a change.

So the reducer (`deriveConnectionState`) treats them asymmetrically:

- `navigator.onLine === false` is believed **immediately** — it is the direction
  that does not lie.
- Coming back online is **immediate**; going offline waits **5 s**.

The delay is deliberate and asymmetric for a reason that is about people rather
than networks. A one-second blip from a Wi-Fi handoff should be invisible:
flipping a banner on for 800 ms is worse than never showing it, because the user
notices the flicker and has to re-decide what they were doing. But an extra five
seconds of a *disabled button* after reconnecting is a support ticket. Five
seconds on one side, zero on the other.

A third state exists because two sources can disagree: `unstable` — the browser
claims a network and Firestore says it cannot reach the server. That is a captive
portal, and it gets its own message rather than being reported as offline,
because "changes will sync when you reconnect" is not true when the connection is
being intercepted.

### What the UI does

- **Banner** with two different messages for `offline` and `unstable`. Never shown
  during the first five seconds.
- **Submit button disabled** offline, with the reason stated in the copy beside
  it — a disabled control must always explain itself.
- **Export hidden**, not disabled. A disabled button implies "not yet"; this is
  "not until you reconnect", and the banner already says so.
- **Results, drawer and override keep working.** The listener serves from cache.
- **Export falls back to the local report** — and says which one it is producing.
  The Phase 1 copy blamed the Cloud Functions billing plan for every failure;
  that is the wrong explanation for an offline user, who would go looking for a
  billing problem that does not exist.

### A bug found while writing the tests

The confirmation timer was initially armed inside a Zustand subscriber by
returning a cleanup function from it. `subscribe` ignores its return value, so
every state change leaked a timer and the delay could fire repeatedly. The fix
tracks the timer in the effect scope, where the cleanup actually runs. This is
the kind of bug the tests would not have caught (it needs a real event loop and
repeated state changes) but a careful read of the subscribe contract did.

---

## 2.1.6 — App Check failure modes

Four modes, four different recoveries, and the entire point is keeping them apart:

| Mode | Symptom | Recovery | What the user is told |
|---|---|---|---|
| Misconfigured site key | Every AI call fails immediately | none — deployment bug | "Service temporarily unavailable." No App Check detail. |
| Token refresh failed | Works for an hour, then fails | force refresh + retry once | Nothing; it is silent |
| Bot false positive | Real user rejected (VPN, privacy tools) | user disables the tool | "We couldn't verify your browser. If you're using a VPN…" |
| Wrong-app token | Dev token in production | CI check at build time | Nothing; it never ships |

The tempting shortcut — one `catch` saying "app check failed, please refresh" —
gives the wrong advice in three of the four cases. Telling a user to disable
their VPN to fix a broken deployment wastes their time and no amount of trying
will work; alarming them about a transient hiccup that a retry fixes silently is
worse than saying nothing.

Two implementation details that matter:

**`getToken(appCheck, true)`** — the second argument forces a network round-trip.
Without it the SDK returns the cached token, the same rejected one, and the retry
cannot possibly succeed. That silent no-op is exactly the bug the recovery path
exists to prevent.

**The CI guard** (`auditAppCheckBuildEnv`) catches failure mode 4 before it can
ship. A debug token is registered for one browser; a production build carrying
one means every judge presents an unregistered token and gets a 401 that looks
exactly like an App Check outage — which they would report as the app being
broken.

---

## 2.2 — Parser expansion

### 2.2.1 JUnit XML

The Phase 1 parser read the **first `<testsuite>` tag** and stopped. That is wrong
in four ways that all produce plausible numbers: multi-module builds emit one
suite per module (so a 400-test run reported 12); `<testsuites>` roots carry
authoritative aggregates; nested roots are legal and appear in Maven output; and
`skipped` lives on `<testcase>` children, so passed counts were inflated.

Replaced with an element scanner (no XML library — see below) that aggregates
every suite, honours root aggregates, counts `<skipped>` children, handles CDATA,
and falls back to a labelled regex pass on broken XML.

**The counting rule it took two attempts to get right:** suite attributes own the
**counts**; testcase elements own the **names**. Counting elements looks more
trustworthy and is wrong. Runners legitimately serialise fewer testcases than they
ran — trimmed reports, `--quiet`, some Gradle configurations omitting passing
tests — so counting what was serialised understates the denominator and turns
"3 of 4 passed" into "1 of 1 passed". That is a false confirmation, the one
direction that must never happen. Elements supply counts only when no totals are
declared at all.

A fixture keeps the mismatch case permanently: a suite declaring `tests="4"` but
serialising one testcase. The attributes win, and `junit_xml_count_mismatch` is
recorded so a verdict built on those numbers can see the document was
inconsistent.

### 2.2.2 GitHub Actions

Two shapes, handled differently on purpose:

- **Summary markdown table** — counted directly. ✅/❌ rows give counts and names.
  But a table cannot tell 4 tests from 4 suites, so it is a *fallback*, used only
  when no runner output survived.
- **Workflow log** — the `##[group]` / `##[command]` / `##[error]` markers are
  stripped and the inner log goes back through the existing runner parsers. One
  source of truth per format, rather than a hand-written GHA parser that silently
  disagrees with the Jest parser on any run containing both.

The one piece of information the runner output cannot contain is the **exit code**.
It is used in exactly one way: if CI reports a non-zero exit and the parsed
failure count is zero, the count is raised to 1. `Math.max` semantics, never
assignment — it can correct a zero upward and must never overwrite a real count
with the number 1.

### 2.2.3 CircleCI

Timestamp-prefixed lines and step markers are stripped, then the standard parsers
run. Two corrections to the first attempt:

**Timestamps alone are not sufficient.** Many CI systems prefix an ISO timestamp;
`sanitizeTerminalOutput` already handles those generically. Treating every
timestamped log as CircleCI meant a prefixed pytest run got unwrapped twice and
reported `circleci_wrapper_stripped` for output that never came from CircleCI — a
log line that would send someone hunting for a config that does not exist. A
CircleCI paste must also carry `====>>` or `Exited with code exit status`.

**Detection has to read the raw text.** The sanitizer strips the very markers
these detectors look for. Running detection after sanitisation meant real
GitHub Actions and CircleCI logs arrived looking like ordinary output and
reported "0 passed, 0 failed" for a failing build. This was the same bug in both
implementations, and both had to be fixed twice.

### 2.2.4 Diff timestamps

Three sources, in priority order: `Date:` from `git log -p` (the commit's own
timestamp), `+++ b/file<TAB>timestamp` (the new file's mtime), and
`--- a/file<TAB>timestamp` (the *original* file's mtime — the weakest signal,
since a file untouched for a year and edited today has one of each).

**The rule that matters: a missing timestamp stays `null`.** Never "now", never
zero. A plain `git diff` has no dates at all — the common case — and inventing
"now" would make every undated diff look maximally fresh, turning the absence of
evidence into a confident positive. That is the exact failure this product exists
to prevent, committed by the layer that is supposed to be incorruptible.

Two bugs found by writing the tests:

1. **`line.slice(4).trim()` on `--- a/file<TAB>2026-11-27...` left the whole
   timestamp glued to the path.** One real change was reported as three files,
   with two fabricated paths in evidence a judge is asked to trust. Fixed by
   splitting on the TAB, which is the only place git ever puts it.

2. **The Rust timestamp parser rejected the `git log` format.** It asserted
   `value[4] === '-'` up front, and `Mon Nov 25 14:32:00 2026 +0000` has no
   hyphen at index 4. TypeScript parsed it correctly; Rust returned `None`. The
   parity gate is the only reason that was caught before a user saw a diff
   described as undated.

No date crate: converting a civil date to Unix seconds is the days-from-civil
algorithm, about twenty lines, exact for the whole proleptic Gregorian calendar.
`chrono` would add tens of kilobytes to the module and its handling of the
nine-digit fractional seconds git emits differs between versions.

---

## Two structural decisions

**No XML library.** `quick-xml` is ~150 kB of code built for streaming with error
recovery. This parser needs six attributes off machine-generated output. Hand-
rolling keeps the WASM small and — the actual point — keeps the two
implementations comparable line by line, which is what makes the parity gate mean
anything.

**Parity, not porting.** All 33 fixtures are fed to both engines and must match
exactly, deep-equal on every section. This batch found five real divergences
(four bugs, one missing Rust feature) that would otherwise have shipped as silent
differences between two implementations that are supposed to be interchangeable.

---

## The size budget miss

The spec says each parser addition costs at most 10 kB of compiled WASM. This
batch added four capabilities and the module went from **107,840 B to 147,646 B**
— a **+39.8 kB (+37%)** increase, not +10 kB.

Measured, not guessed:

| | before | after | delta |
|---|---|---|---|
| `.wasm` | 107,840 B | 147,646 B | +39,806 B |
| gzip | 44,660 B | 60,444 B | +15,784 B |

`opt-level = "s"` recovers only 3.6 kB (144,019 B) and costs speed, so it was
measured and rejected. The cost is the XML scanner plus three dispatch paths plus
the timestamp parser, all of which are new code rather than new branches in
existing code — the spec's 10 kB estimate assumed the latter.

**Why this is acceptable here, stated honestly rather than argued away:**

- The `.wasm` is lazily fetched and only when the WASM engine is actually chosen.
  It is off the critical path for first paint either way.
- 60 kB gzipped sits beside an 847 kB Firebase chunk. It is a rounding error.
- The alternative is not implementing JUnit XML — the single highest-coverage
  format for a tool whose input is "whatever a developer copied out of CI".

**What it costs:** the module is 37% larger than Phase 1 for capabilities that
genuinely matter. That is a real trade, not a free win, and it is recorded here
so the next addition is measured against a real number rather than the 10 kB
assumption.

---

## Tests

| Suite | Before | After |
|---|---|---|
| `shared-types` | 79 | **86** |
| `firebase-layer` | 90 | **107** |
| `evidence-parser` | 114 | **161** |
| `security` | 25 | 25 |
| `apps/web` | 26 | 26 |
| `demo/e2e` | 16 | 16 |
| Rust `cargo test` | 8 | **12** |
| **Total** | **350** | **433** |

Parser version `1.2.0`. 33 golden fixtures, all matched by both engines.

### Tests worth naming

**`connectivity.test.ts`** pins the timing asymmetry and the capability matrix.
The last test in the file is a regression guard with a reason: `canOverride` must
be true in *every* connectivity state, because if overriding ever becomes
connectivity-gated the product's central promise breaks in the one state where it
matters most.

**`timestamps.test.ts`** opens with the null-stays-null property and asserts it
from five angles. `requires a TAB before the timestamp` is the one that guards
against a removed line's *content* being read as a header.

**`appcheck-recovery.test.ts`** covers the CI guard, which is the part that
prevents failure mode 4 from ever reaching a user.

### Two stale assertions, corrected rather than fudged

`demo/e2e.test.ts` asserted `parseErrors` was empty as a *proxy* for "the drawer
has nothing to warn about". Phase 2.2.4 broke the proxy without breaking the
intent: a plain `git diff` has no dates, so `no_timestamp_in_diff` is now recorded
on every undated diff and classified informational. The demo inputs were left
unchanged — adding synthetic timestamps to make an assertion pass would be
editing the evidence to suit the test — and the assertion now tests the real
intent (`degraded` is empty, and `informational` is exactly the one expected
note).

The Rust unit test `counts_a_simple_diff` asserted `errors.is_empty()`;
it now asserts that any errors are only the timestamp note, which is a stronger
statement about what went wrong if it fails.
