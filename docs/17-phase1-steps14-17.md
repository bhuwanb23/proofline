# Phase 1 — Steps 14, 15, 16, 17

**The closing four: integration testing, deployment, video, submission.**

Phase 1's success condition is a judge opening the live URL and completing the
flow with no bugs and no console errors. Steps 14–17 are how that condition gets
met and how it gets proved. Two of them this environment can actually execute;
two can only be prepared.

---

## What shipped

| Step | Deliverable | Verified here? |
|---|---|---|
| 14 | `demo/scenario.ts`, `demo/e2e.test.ts`, `docs/13` | **Yes** — 16 assertions green |
| 15 | `firebase.json` functions block, `docs/14` | Partly — build/compile verified, deploy not run |
| 16 | `docs/15` shot-by-shot script | No — needs a browser and a camera |
| 17 | `docs/16` paste-ready submission | No — needs a GitHub repo and a Devpost account |

---

## Step 14 — the demo is a test fixture

The demo inputs are not a script for a human to follow. They are a typed
constant, `demo/scenario.ts`, imported by `demo/e2e.test.ts` and asserted sixteen
times. The video and the test consume the same bytes. If a prompt change alters
what the demo produces, `pnpm test:e2e` fails before the camera turns on.

Verified: 1,464 characters (fits 9,000 budget untouched), 2 files, 4 insertions,
modules `["auth"]`, test format `jest-vitest`, 2 passed / 2 failed / 4 total, no
parse errors.

### A real leak, found and fixed

The leak test failed on the first run: `SESSION_DURATION` was reaching Stage 2
inside a failing test's name.

That is the exact thing the architecture promises not to do, and it was hiding
in plain sight — a test name is not source code, so nobody had flagged it. But
`should expire after SESSION_DURATION` names a constant, and a constant name is a
hint about internals.

The fix keeps the most useful signal and gives the user the switch:

- **Default** — behaviour-level test names stay. They are the strongest evidence
  available and they are what turns a vague UNSUPPORTED into a specific
  CONTRADICTED. "2 of 4 tests failing (session timeout…)" is worth a lot.
- **`redactTestNames: true`** — `SCREAMING_SNAKE` identifiers become `[constant]`
  via `redactIdentifierNames()`, and the juror is told the placeholders are
  deliberate, so it does not read `[constant]` as a literal string.

A regex restricted to identifier shapes leaves prose untouched — "should rotate
token on each request" survives, `SESSION_DURATION` does not.

### The number that cannot regress quietly

The single assertion that matters most:

> the Stage 2 statement must say `2 of 4 test(s) failing`

If it does not, "all unit tests are passing" resolves to UNSUPPORTED instead of
CONTRADICTED. The app still works, the demo still runs, the video still records —
and the headline moment silently becomes a shrug. That is worth a test.

---

## Step 15 — a deploy that would have shipped broken

`firebase.json` had no `functions` block. `firebase deploy` would have printed
success while skipping all three Cloud Functions.

The damage: `onAllClaimsClassified` never fires, the handoff status never
advances to `classified`, the export button never unlocks. The app would look
fine and stall at 90%.

Fixed, then verified by actually importing the compiled output:

```
functions/lib/index.js
  generateExport            callable ✓
  onAllClaimsClassified     callable ✓
  onHandoffCreated          callable ✓
```

`runtime: nodejs22` matches the functions package's `engines` field.
`predeploy` runs the real build. The block sits **before** `hosting` in
`firebase.json` so a functions failure aborts before the site updates —
a half-deploy that breaks functions while updating the site is the worst case.

### The App Check trap

A debug token is per-browser. Localhost uses one; the hosted URL must use
reCAPTCHA v3. Ship the debug token to a public URL and every judge gets a 401 on
every AI call. It is documented in three places now (`.env.example`,
`docs/14`, `docs/16`) because it is the most likely thing to cost the submission
on the day.

---

## Step 16 — the video is an argument, not a tour

The script is 2:50 with a hard ceiling of 3:00, and it is built around the six
moments that decide the score:

1. **Open with the lie**, not the product — "all tests passing, four tests
   failing" in the first eight seconds.
2. **Paste on camera** — proves nothing is hardcoded.
3. **Leave the model init bar on screen** — it is the visible evidence that
   inference is local.
4. **The CONTRADICTED card, held for two seconds** — the money shot.
5. **The drawer's middle panel** — the abstraction the cloud received. This is
   the whole privacy argument made inspectable, and most projects cannot show it
   because they never separated the layers.
6. **Override on camera, saved** — a judge watching the tool concede to a human
   is stronger than any feature list.

The six failure modes are enumerated, including the two that fail Stage 1
outright: no visible on-device badge, no visible cloud badge.

---

## Step 17 — the part that had to be rewritten

The drafted About text claimed Proofline was "built entirely during the
submission window (Nov 27–30)". The planning documents date from Nov 4–11, and
the rules require disclosure of pre-existing work updated after Nov 11.

The new text is true and stronger: *designed before, built during, and here is
exactly which part is new.* A judge who finds Nov 4 documents after reading
"built entirely in four days" has caught a misstatement, and that is the one
error that sinks a good project. Volunteering the timeline costs nothing and buys
credibility.

The rest of the text names every Firebase product by role, explains the guard
(the model cannot cite an atom the parser did not produce), and argues the two
decisions a judge might otherwise read as bugs: badges read `inferenceSource`
rather than the requested mode, and the app has exactly one progress bar.

---

## Gate status

```
pnpm lint          → 86 files clean
pnpm typecheck     → 6/6 packages
pnpm test          → 158 passed (70 + 24 + 49 + 15)
pnpm test:e2e      → 16 passed
pnpm build         → index 181.64 kB / 53.83 gzip
                     react 367.55 / 120.38
                     firebase 847.26 / 207.05
                     css 33.81 / 6.41
```

`functions/lib/index.js` compiles and all three exported functions import.

---

## What is genuinely unfinished

**Everything that requires the outside world.** No page has rendered; no AI call
has executed; no Firebase project has been contacted; no deploy has run; no
repository has been pushed; no video exists; nothing has been submitted.

This is a large caveat and it should not be softened. The code compiles and its
logic is tested against the exact demo inputs — that is a much stronger position
than an untested prototype, but it is not the same as knowing the flow works in
Chrome with a real Nano download and a real Firestore behind it. The three
runbooks exist to convert one focused session of human presence into that
knowledge:

1. `docs/13` — run `/diagnostics`, then the thirty boxes, with the five most
   likely failures named.
2. `docs/14` — deploy in the safe order, then post-deploy verification including
   the App Check domain allowlist.
3. `docs/15` — record, with the failure modes that void the submission listed
   explicitly.

**Also open:** the repository is not a git repository — `docs/16` has the
`git init` sequence and the `.gitignore` audit before `gh repo create`.
