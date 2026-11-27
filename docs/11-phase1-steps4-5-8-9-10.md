# Phase 1 — Steps 4, 5, 8, 9, 10

**Status:** complete, verified green.
**Scope:** the five steps that had not been built. Steps 1–3, 6 and 7 were
finished in earlier batches; this closes Phase 1's build.

| Step | Deliverable | State |
|---|---|---|
| 4 | Firestore module (`firebase-layer/src/firestore.ts`) | done |
| 5 | Parser: TS reference + Rust port + 70 tests | done (see caveat) |
| 8 | Cloud Functions (`functions/`) | done |
| 9 | UI foundation: stores, router, shell, auth | done |
| 10 | Handoff input screen | done |

Repo gates: **lint 81 files** clean · **typecheck 6/6** · **152 tests** passing ·
web build 49.4 kB app shell + 78 kB react + 207 kB firebase (gzip).

---

## Step 4 — Firestore

One module, and two rules it enforces.

**No raw source is written.** `HandoffSchema.inputMeta` carries character
counts, not text. The product claims "your diff stays in the browser", and the
first document a judge might open in the Firebase console is the one place that
claim could be checked and found false.

**Timestamps convert at this boundary only.** `shared-types` stores ISO-8601
strings (D-27); Firestore stores `Timestamp`. Nothing escapes this file.

Two ordering decisions that are load-bearing:

- **Claim ids are derived** (`${handoffId}_c${index}`), so a retried run
  overwrites rather than duplicating. Duplicates would double `claimCount` and
  make `classifiedCount === claimCount` unreachable, leaving the handoff stuck
  in "draft" forever with the UI showing a spinner.
- **`claimCount` is written last.** Written first, a claim landing after it
  could satisfy the completion condition while a claim was still being created —
  a run marked complete with work outstanding.

Document parsing is deliberately tolerant: one malformed field falls back to a
safe default and logs, rather than throwing and blanking the results screen for
someone mid-demo.

**Deviation (D-40): evidence atoms are persisted.** They are counts, module
names, and fixed statement templates — not source. Storing them lets the
evidence drawer work after a reload, when the raw diff is long gone. That the
raw diff is gone is the product working, not an accident.

---

## Step 5 — the parser

The specification said "Rust WASM replaces the Phase 0 stub". It now does, but
the order was inverted deliberately: **TypeScript first, Rust second.**

Writing the Rust first and the reference second would mean "parity" only proves
Rust equals Rust. With the TS as the specification, the parity suite is a real
check.

### Bugs the fixtures caught in the reference implementation

1. **Binary files vanished.** A binary diff emits no `+++`/`---` lines, so
   waiting for them lost the file entirely — a diff of only images reported
   "0 files changed" while showing a valid diff. The header line is now parsed
   directly.
2. **"0 failed" was reported as unknown.** `Tests: 4 passed, 4 total` has no
   `failed` token, because Jest only prints it when non-zero. The first version
   returned `null`, which would have forced every clean run's test claims to
   UNKNOWN — the exact opposite of what the nullable-counts rule is for.
   Absence of the token next to a total is now computed as a real zero.
3. **A fixture was wrong, not the parser.** The multi-file fixture expected 3
   insertions where the diff plainly contains 4. Verified by hand before
   "fixing" the code — always check which side is lying.

### The Rust caveat, stated plainly

The sandbox has no Rust toolchain (`cargo` and `wasm-pack` are absent and
`apt-get` is denied). The Rust has been **written to match and never
compiled**. `packages/evidence-parser/README.md` records the gate: if
`cargo test` plus the parity suite are not green by the Day-3 morning
checkpoint, delete the crate and ship the TypeScript parser alone. The product
does not depend on the WASM story; the WASM story depends on the port being
true.

Vite aliases `@proofline/evidence-parser` to the **TypeScript** implementation,
not to `pkg/`, so a fresh clone runs without Rust installed.

### Truncation lives in TypeScript, not Rust

Confirmed as specified. The budget depends on Remote Config values and product
policy — what may be dropped, and what the user must be told — none of which a
deterministic parser should know about. Step 3's `budgetInputs` implements it.

---

## Step 8 — Cloud Functions

`onHandoffCreated`, `onAllClaimsClassified`, `generateExport`, Node 22,
us-central1 matching Firestore.

Three corrections to the specification:

- **The completion status is `classified`, not `complete`.** `HANDOFF_STATUSES`
  already ships draft → classified → reviewed → exported (D-25). Introducing a
  sixth value for one transition would desynchronise the UI switch.
- **`onAllClaimsClassified` guards against re-firing.** The spec checks
  `classifiedCount === claimCount` on every update. Without an
  already-complete guard, a later write (a human override, say) re-triggers it
  and resets a status the user is looking at.
- **`generateExport` returns `not-found` for both "missing" and "not yours".**
  Distinguishing them lets an attacker enumerate other users' handoff ids.

### The Blaze problem, handled rather than assumed away

Cloud Functions require Blaze billing; Phase 0 (C-01) established the account
may be on Spark. So the export is **generated both places**:

- `apps/web/src/lib/export.ts` builds the Markdown locally and renders it
  immediately.
- `functions/src/report.ts` builds the authoritative copy server-side.
- `callGenerateExport()` runs opportunistically and replaces the local copy if
  it arrives.

A test imports both and asserts **byte-identical output** for the same claims,
so the fallback cannot silently drift into producing a different document.

---

## Steps 9–10 — UI

### Structure

Zustand stores (`authStore`, `handoffStore`, `uiStore`), four guard-protected
routes, `AppShell` + `AuthGuard`, and the handoff form.

### The three bugs this design avoids

**Auth race.** `AuthGuard` blocks on `loading` until Firebase reports its first
auth state. Without that, the first render sees `user: null` and bounces a
signed-in user to the login screen for a frame — the classic Firebase SPA bug
that reads as "it logged me out again".

**Progress that lies.** Every pipeline stage is listed from the start with its
own status, timing and detail line, so the user watches the model load, the
parser run, and each verdict land. A bare spinner tells them nothing about what
happened.

**A demo that dead-ends without Firebase.** If config is missing the app falls
to a clearly-labelled demo mode rather than hanging on "Connecting…" forever.
A spinner that never resolves is the worst failure state a demo can have.

### Two accessibility fixes that were real bugs

The first pass used `<div role="dialog">` with click handlers. Biome flagged it,
and it was right: no Esc-to-close, no focus trap, no background inertness.
Both overlays are now native `<dialog>` with `showModal()`, which provides all
three for free. Form labels were also unassociated — now bound with `useId` and
`aria-invalid`.

### Bundle

Was one 1.2 MB chunk. Now split by path: 49 kB app shell, 78 kB react, 207 kB
firebase (gzip). The shell paints while the SDK streams in.

**Deviation (D-41):** the form derives a title from the handoff text rather than
requiring one. Forcing a name before someone can see the report is friction for
its own sake; the export is fully usable with a generated title.

---

## What is verified, and what is not

**Verified:** 152 tests, 6/6 typecheck, lint clean, production build, dev server
serving 200. The full pipeline is wired: form → budget → extract → parse →
persist → classify → override → export.

**Not verified, and cannot be here:**

- **No real AI call.** No API key, no billed project. Every AI function is
  typechecked and unit-tested against mocks; none has run against a live model.
- **No on-device run.** Chromium needs `libnss3`, and `apt-get` is denied.
- **Rust never compiled.** See the caveat above.
- **No browser render.** The live preview pane is the only render check
  available in this environment.

The distinction matters for the submission: the *logic* is tested, the
*transport and the toolchain* are not. `docs/06-phase0-runbook.md` covers the
three commands that close those gaps on a real machine.

---

## Deviation register (this batch)

| ID | Deviation | Why |
|---|---|---|
| D-40 | Evidence atoms persisted | Drawer must survive a reload; atoms are not source |
| D-41 | Title derived, not required | Friction before seeing the report |
| D-42 | Functions write `classified` not `complete` | Matches the shipped status enum |
| D-43 | `onAllClaimsClassified` is idempotent | Re-firing resets a visible state |
| D-44 | Export generated client- and server-side | Blaze may be unavailable (C-01) |

---

## Phase 1 is complete. Next: Day 3 (Steps 14–17)

14. End-to-end manual test in Chrome with a real Firebase project
15. Deploy to Firebase Hosting
16. Record the demo video (≤3 min, first 30 s: who, problem, how AI Logic)
17. Devpost submission

**Blocking, still unanswered:** the pre-existing-code disclosure for the
Nov 11 2026 cutoff. It does not block testing, but it must be answered before
Devpost.
