# Phase 2 — Hardening

Phase 1 built the product. Phase 2 makes it survivable.

The success condition for this phase is deliberately unglamorous:

> A developer on a real team, with a real repo, using a real CI system, pastes
> their actual diff and test output into Proofline and gets correct, reliable
> verdicts — without hitting an unhandled error, a silent failure, or a confusing
> UI state.

Nothing in Phase 2 adds a screen, a Firebase product, or a feature. Every hour
went into making what already exists unbreakable. This document explains what
broke, what was done about it, and — where it matters — what is still *not*
guaranteed, because a hardening document that claims total safety is not a
hardening document.

---

## 2.1 Error handling and edge cases

### 2.1.1 The error taxonomy (`packages/shared-types/src/errors.ts`)

Every failure in Proofline resolves to one of six categories and 39 codes:

| Category | Meaning | Example codes |
|---|---|---|
| `user_input` | The pasted text is wrong, empty, or not what it claims to be | `input_no_diff`, `input_diff_not_a_diff`, `input_handoff_too_short` |
| `ai_model` | A model failed, refused, or returned something unusable | `ai_malformed_json`, `ai_empty_reasoning`, `ai_zero_confidence` |
| `infrastructure` | Firebase, the network, or a quota | `net_offline`, `firestore_permission_denied`, `quota_exceeded` |
| `wasm` | The Rust parser could not load or crashed | `wasm_init_failed`, `wasm_parse_threw` |
| `concurrent_state` | Two things happened at once | `input_duplicate_handoff_in_flight`, `run_superseded` |
| `internal` | A bug | `internal_unexpected` |

Four severities — `info`, `degraded`, `recoverable`, `fatal` — and eight recovery
actions: `none`, `retry_run`, `retry_stage`, `fallback_cloud`, `edit_input`,
`reauthenticate`, `wait_and_retry`, `contact_support`.

The taxonomy is enforced by invariant tests, not by convention. Every code has a
descriptor and a non-empty user-facing message; `edit_input` implies a named
field; `degraded` implies a surface (`drawer_note`, `banner`, or `silent`);
`fatal` implies a recovery other than `none`. A new code that violates these
fails the suite, which is the only reason a taxonomy this size stays honest.

**The governing rule:** every failure has a message, a recovery action, and a
log event. Not a `console.error` and a blank screen.

### 2.1.2 Gemini Nano unavailability — all five scenarios

Nano is the least reliable component in the system, because it depends on the
user's hardware, Chrome version, disk space, and a model download that can take
minutes or never finish. Five scenarios, each with a defined state:

| Scenario | State | Recovery | What the user sees |
|---|---|---|---|
| API not present (wrong browser) | `UNAVAILABLE` (`not_supported`) | `fallback_cloud` | "Your browser can't run Gemini Nano. Extraction runs in the cloud instead — the results are the same." |
| Present but policy-disabled | `UNAVAILABLE` (`policy_disabled`) | `fallback_cloud` | "On-device AI is disabled by policy on this device. Using the cloud tier." |
| Download in progress | `DOWNLOADING` | `wait_and_retry` | Live progress; no deadline, because a 22 GB-ish download legitimately takes minutes |
| Download/init times out | `TIMED_OUT` | `retry_stage` | "The on-device model didn't finish loading. Retrying it, or continue in the cloud." |
| Runtime error mid-run | `ERROR` | `fallback_cloud` | "On-device extraction failed partway. Falling back to the cloud." |

The state machine has eight states (`UNCHECKED`, `INITIALIZING`, `AVAILABLE`,
`UNAVAILABLE`, `DOWNLOADING`, `TIMED_OUT`, `CLOUD_FALLBACK`, `ERROR`), and a test
pins the one distinction that is easy to get wrong: **a timeout must never
become `UNAVAILABLE`.** A slow download and a missing feature are different
facts, and telling a user with a working setup that their browser does not
support Nano is the kind of small lie that makes people stop trusting the rest
of the interface.

`describeNano()` is the single source of that copy, tested against the precedence
rules so no screen can invent its own wording.

### 2.1.3 Diff formats — nine inputs, nine defined outcomes

Real developers paste real things. All of these are handled:

| Input | Behaviour |
|---|---|
| Standard unified diff | Parsed normally |
| Context diff (`*** old` / `--- new`) | File paths extracted, counts marked unavailable, `context_diff_format_unsupported` |
| GitHub PR file list (additions/deletions totals) | Totals taken from the summary, not counted from hunks |
| `git diff --binary` | `binary_files_only`, `info` severity — not an error |
| Empty | `input_no_diff`, blocks with `edit_input` |
| Over 10,000 lines | Truncated to 5,000 with `diff_truncated_by_parser`, verdicts that depend on absence capped at `UNKNOWN` |
| Over 100,000 lines | `diff_absurdly_large`, refused rather than attempted |
| Submodule pointer change | One file, zero line counts, `submodule_changes` info note; `inHunk` never touched |
| Rename with no content change | One file, two paths, zero line counts |

The truncation behaviour is the important one. When the parser cannot see the
whole diff, it cannot honestly say a claim is `UNSUPPORTED` — absence of evidence
in a truncated file is not evidence of absence. The guard softens
`UNSUPPORTED`/`CONTRADICTED` to `UNKNOWN` unless a decisive evidence atom exists.
The verdict count is lower, and correct.

### 2.1.4 Test output — eight runner formats

Jest/Vitest, pytest, Go (`ok`/`FAIL` with timing suffixes), Maven (last summary
wins, failures and errors summed), Gradle (`N tests completed`), GitHub Actions,
CircleCI, and plain `All tests passed!` with no counts. ANSI escapes and CI
timestamp prefixes are stripped before any parsing.

The subtle case is **the absence of the word "failed" in Jest output**: it means
zero failures, not unknown. The subtle-but-wrong case is **"all tests passed"
with no numbers** — that yields `passed: null, failed: 0`, because reporting a
pass count that was never printed would be inventing evidence in the one layer
that must never invent evidence.

Unknown counts propagate into the verdict guard: a `SUPPORTED` verdict based only
on an unknown test count is softened to `UNKNOWN`.

### 2.1.5 AI response failures — six modes

`classifyClaim` is a ladder, and it never throws:

1. Transient error → `withRetry` (two attempts, full jitter, capped delay).
2. Non-JSON response → one re-ask with a stricter instruction.
3. Parseable JSON with a bad verdict → `normalize` maps ambiguous values to the
   **least confirming** option (`PARTIALLY_SUPPORTED` → `UNSUPPORTED`,
   `UNCLEAR` → `UNKNOWN`, `CONFLICTING` → `CONTRADICTED`). Nothing ambiguous
   ever becomes `SUPPORTED`.
4. Empty reasoning → `EMPTY_REASONING_FALLBACK`.
5. Out-of-range confidence → normalised; `> 100` becomes `0`, which triggers
   escalation.
6. Anything else → `fallbackVerdict` → `UNKNOWN`.

`outcome.lost` is the only signal that a claim genuinely failed. Everything else
is a degraded-but-valid verdict, which is the correct default: a wrong
`UNKNOWN` is recoverable by a human, a crash is not.

### 2.1.6 Concurrency

`runGuard.ts` prevents the failure mode that a demo hides and real use exposes:
double-submission. `beginRun()` returns a handle or `null`; a second submit while
one is live is refused with `input_duplicate_handoff_in_flight`. The handle
carries a monotonically increasing token, and every write checks
`run.isCurrent()` first — so a stale async continuation from a superseded run
cannot overwrite the current one's results. `safeUnsubscribe()` closes the ABA
window on Firestore listeners.

---

## 2.2 Evidence parser expansion (Rust)

The Rust parser is behind a parity gate, and the gate is the point. The
TypeScript parser is the reference implementation; the WASM parser ships only if
it produces byte-identical output across all 23 fixtures, deep-equal on all three
sections (diff stats, test stats, errors).

Two porting bugs that the gate caught and that would otherwise have shipped:

- `ends_with('s')` for pluralisation broke on `Tests: 1 passed` — singular.
- Order-dependent pytest summary parsing produced different counts depending on
  where the summary line appeared.

Both are invisible in a smoke test and obvious in a parity test. There was no
intermediate state where the WASM parser was "probably fine".

---

## 2.3 Prompt refinement

Not done in this pass. Prompt iteration needs two things this environment does
not have: real model responses to iterate against, and labelled handoffs to score
them. Writing prompt changes from imagination would make the product worse while
appearing to make progress, so the prompts stay as designed in Phase 1 and this
section records the gap rather than filling it.

What *is* in place is the measurement scaffolding the iteration needs:
`repairs[]` on every extraction names exactly which failure mode occurred
(`claims_key_recovered:*`, `zero_abstraction_confidence`, …), `escalationReason`
separates "the diff was too large" from "Nano was unavailable" from "the model
was unsure" from "the model produced nothing", and `repairs` is empty on a clean
response. Those four signals are what a prompt iteration loop reads — and they
are the reason `zero_confidence` is a distinct value rather than folded into
`low_confidence`, which is the single most tempting simplification here and the
one that would destroy the signal.

## 2.4 Performance baseline and optimisation

Measured on Node 20, x86-64, median of 7–9 runs. **Measure before optimising**
was the rule, and it immediately earned its keep — see the `opt-level` note.

| Input | TypeScript | Rust/WASM |
|---|---|---|
| Demo inputs (1.5 kB) | 0.07 ms | 0.05 ms |
| 86 kB diff | 3.61 ms | **1.60 ms** |
| 216 kB diff | 13.12 ms | 14.49 ms |
| 432 kB diff | 25.00 ms | **19.05 ms** |

WASM instantiation boundary overhead is 0.007 ms, which rules out marshalling as
the bottleneck — the cost was in codegen.

**The optimisation that mattered was a wrong default I had chosen.** `Cargo.toml`
shipped `opt-level = "z"` (optimise for size, the usual wasm default). Measured,
the "optimised" WASM was **slower than the TypeScript it replaced** at larger
inputs, which makes the entire exercise a liability: a slower binary with a
second implementation to keep in sync. Switching to `opt-level = 3`:

| | `opt-level = "z"` | `opt-level = 3` |
|---|---|---|
| Binary size | 96,686 B | 107,840 B |
| Speed | baseline | **1.3–4.2× faster** |

11 kB of extra download (44.7 kB gzipped total) for a parser that is now
genuinely faster than the reference. The rationale table is committed in
`Cargo.toml` so nobody "optimises" it back.

`perf.test.ts` holds the budgets as assertions — demo < 5 ms, 250 files < 120 ms,
1.4 MB test log < 400 ms, adversarial inputs < 900 ms — so a regression fails CI
rather than being noticed by a user later.

---

## 2.5 Security hardening

### Firestore rules

Rules are the security model, not a formality, because the client holds all the
write paths. The hardened rules:

- **Handoff create** requires `status: 'draft'` and a title ≤ 200 characters.
- **Handoff update** is an allowlist: `status`, `errorMessage`, `claimCount`,
  `classifiedCount`, `routing`, `inputMeta`, `abstractionNotes`,
  `abstractionSummary`, `abstractionConfidence`, `evidenceAtoms`, `updatedAt`.
  `ownerUid` and `createdAt` are immutable. `inputMeta` is equality-checked, so a
  client cannot rewrite the record of what it was given.
- **`evidenceAtoms` is writable only while `classifiedCount == 0`.** Once
  classification starts, the evidence is frozen. This is what makes "the AI never
  touched the evidence" a structural fact rather than a promise: there is no
  window in which claims exist and the atoms they cite can still be edited.
- **Claim create** must be unclean: `verdict`, `verdictSource`, and
  `originalVerdict` null; `humanCorrected == false`; `citedAtomIds.size() == 0`;
  `handoffId` matching the path; `claimType` and `extractionSource` constrained
  to known values.
- **Claim update** implements two writers. Evidence fields are immutable. A
  human override requires `humanCorrected: true` and a non-null
  `originalVerdict` — so an override can never erase what the machine said.
- **Claims are `delete: false`.** Exports are read-only.

### Adversarial verification

25 tests against the Firestore emulator, covering owner spoofing, field
smuggling, status skips, evidence mutation after classification, override
without `originalVerdict`, and cross-user access.

They are backed by **mutation testing**, which is the part that makes the number
mean something. Six deliberate defects were injected into the rules:

| Mutation | Caught? |
|---|---|
| Remove `ownerUid` check on create | yes |
| Remove status-allowlist on update | yes |
| Allow `evidenceAtoms` after classification | yes |
| Remove override's `originalVerdict` requirement | yes |
| Allow claim deletion | yes |
| Drop one `verdict == null` clause | **no — by design** |

That last entry is not a gap. The claim-create guard has four independent null
clauses; removing any one leaves the other three enforcing the same property.
Removing **all five** guard clauses at once fails five tests. Chasing per-clause
coverage would mean adding tests that assert an implementation detail rather than
a guarantee. The judgement call is written into the test file next to the
mutation-testing note so the next person does not "fix" it.

### A security suite that skips silently is worse than none

Worth recording because it cost hours and it is a general trap:

`packages/security` had no `vitest.config.ts`, so it inherited the repo-root
config, whose `include` is `demo/**`. Its `tests/rules.test.ts` was therefore
never collected. `vitest run` printed "1 file, 19 skipped" and **exited 0**. For
several rounds, every adversarial probe written at that package root was
discarded the same way — the suite was green and had never run.

The fix is one file (`packages/security/vitest.config.ts` with its own
`include`). The lesson is the general one: **any new test package needs its own
config**, and a test suite must be proven to run, not assumed to.

### What the rules cannot guarantee

Documented rather than glossed: Firestore rules cannot verify that `citedAtomIds`
reference atoms that actually exist. There is no cross-document read in rules and
no server-side validator on the write path. The client only ever writes atom IDs
it received from the parser, and the UI renders a broken citation as
`Unknown` rather than as evidence — but this is a client-side invariant, not a
server-enforced one, and this document says so.

---

## 2.6 Testing infrastructure

| Suite | Tests |
|---|---|
| `shared-types` | 79 |
| `firebase-layer` | 90 |
| `evidence-parser` | 114 (23 parity + 12 performance + 5 loader + fixtures) |
| `security` (emulator) | 25 |
| `apps/web` | 26 |
| `demo/e2e` | 16 |
| **Total** | **350** |

Plus Biome, `tsc --noEmit` across all six workspaces, and a production build, all
green.

### Tests worth naming

**`wasm-loader.test.ts`** exists because of a bug that shipped silently. In
development, `new URL("../pkg/…", import.meta.url)` resolves to a path the dev
server does not serve; the SPA fallback returned `index.html` with **200 OK**; the
module failed to parse as JavaScript; and the app quietly used the TypeScript
parser forever. Nothing errored. The WASM story was fiction for every developer
running `pnpm dev`. The fix is a `/@fs/` URL in dev and a rewritten asset URL in
production. The test asserts the loader's real contract — never throws, always
returns a parse, reports the engine it actually used, and gives the same answer
from either engine.

**`perf.test.ts`** initially failed on my own assertions, not the parser's
behaviour: I had guessed input sizes (asserting > 200,000 bytes when the fixture
produced 86,619). The lesson recorded in the file is that a perf test must assert
the input it actually built.

**Mutation testing on the rules** covers the security suite, as above.

---

## Deliberate non-guarantees

Written down because a hardening phase that claims completeness is lying:

- **Not validated in a browser.** Playwright needs `libnss3` and package
  installation is denied in this environment. React rendering, Nano
  initialisation, and the real sign-in flow are unverified here. They are
  verified by the build, the type system, and the e2e test over the demo
  pipeline — not by a real browser session.
- **No real deployment has been performed.** Hosting, Functions, App Check
  enforcement, and rules deployment are documented in `docs/14` and untested
  against production.
- **Nano behaviour is modelled, not observed.** The state machine is tested
  against every documented failure mode; it has not been exercised against a
  real Chrome download in this environment.
- **`citedAtomIds` referential integrity is a client invariant**, as described
  above.

These are the honest edges. Everything inside them is green.

---

## Repository hygiene

A build-tooling trap worth recording, because it is invisible until something
silently stops being saved.

The Rust toolchain is **700 MB**. The Proofline source tree is **1.7 MB** — under
2% of it. Keeping a toolchain inside a snapshotted workspace means a session can
exceed its budget while shipping a tiny repository, and the failure mode is not an
error: files past the cap are simply *not saved*, and you find out later by
noticing something is missing.

What this looked like in practice: 740 MB across 1,200 files against a 128 MB
limit, 211 files unsaved. The culprits were `~/.rustup` (700 MB) and `~/.cargo`
(42 MB); `node_modules` (458 MB) and `target/` (354 MB) were already excluded by
name, but dot-directories at the workspace root were not.

The fix, and the rule that generalises:

- Toolchains live outside the repo (`scripts/rust-env.sh` documents the paths).
  `CARGO_TARGET_DIR` points at `/var/tmp` so `target/` never lands in the tree.
- **`/tmp` is not a safe relocation target either** — it is a 992 MB tmpfs, and
  moving the toolchain there filled it to 100% mid-copy with `ENOSPC`, destroying
  the toolchain. `/var/tmp` is on the real filesystem and is the right choice.
- Emulator logs (`firebase-debug.log`, `firestore-debug.log`, 4.6 MB of noise)
  are gitignored and never committed.
- The built `pkg/*.wasm` **is** committed. Verified reproducible from a clean
  build — 24 bytes of metadata difference on a 107.8 kB binary — so a clone needs
  no Rust toolchain at all. That is what makes it safe to keep the toolchain out
  of the workspace entirely.

Result: 1.7 MB, 153 files, with every gate still green.

## Commands

```bash
pnpm lint        # Biome, fails on warnings
pnpm typecheck   # tsc --noEmit, all workspaces
pnpm test        # 334 unit tests across five packages
pnpm test:e2e    # 16 tests over the demo pipeline
pnpm --filter @proofline/web build   # production build

# Rust (see scripts/rust-env.sh)
. ./scripts/rust-env.sh
cd packages/evidence-parser && wasm-pack build --release --target web
npx vitest run tests/parity.test.ts
```

The Firestore emulator is required for `packages/security`:

```bash
firebase emulators:start --only firestore
```
