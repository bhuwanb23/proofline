# 25 — Phase 3: Onboarding (3.2)

**Status:** built and tested in demo mode; the two beats that need a live model
cannot be exercised here.
**Date:** 2026-11-27

---

## 1. The hinge: what "aha moment" can and cannot mean

3.2 opens with a definition:

> The aha moment is: *"It caught something real. I didn't know that was wrong."*

and then specifies that onboarding should reach it via **the sample data**.

Those two statements are in tension, and the tension is the most important thing
in this section. The sample is a fixture — the same text the video uses, hand-
checked in `demo/e2e.test.ts`. Nothing the user sees in the sample run can
surprise them about *their* code, because their code is not in it.

What I have built therefore splits the goal honestly in two:

| | purpose | achieved by |
|---|---|---|
| **Run 1 — the sample** | prove the machinery is real and the verdicts are inspectable | steps 1–3, ending with a CTA back to the user's own data |
| **Run 2 — their handoff** | the actual aha moment | nothing in onboarding can produce this; it is just the product working |

The closing message of step 3 says this out loud:

> That was the sample. Now do it with a real one.
> The sample is always going to look convincing. The real test is a handoff you
> actually wrote, where you know what the diff should say.

If onboarding ended on a summary screen, the sample would be the memory and the
real run would be an afterthought. Ending on a CTA is the smallest structural
change that makes run 2 inevitable.

---

## 2. Where the spec is wrong about the sample

3.2.2 describes the sample as:

> \[The same 3-file diff from Phase 1 — touches login.ts, session.ts, shows auth
> work in progress but no refresh token handler\]

The actual Phase 1 fixture (`demo/scenario.ts`, pinned by `demo/e2e.test.ts`) is:

| | spec says | fixture is |
|---|---|---|
| files | 3 | **2** (`login.ts`, `session.ts`) |
| shape | "work in progress" | **+4 / −0** — purely additive |
| refresh handler | absent | absent (there is no refresh code at all) |

Both are consistent with the handoff's claims being false, so the demo still
works. But they are not the same input, and 3.2.2's description was written from
memory rather than from the file.

**I kept the fixture.** 3.2.2's first instruction — *same data as the Phase 1
integration test* — is the one that matters, and it is the one the test suite
enforces (`"is the Phase 1 fixture verbatim, not a copy"`). Editing the fixture to
match the prose would change the demo video's numbers and invalidate
`demo/e2e.test.ts`. The discrepancy is instead pinned by a test named
`"is two files, not three — the spec's prose is wrong here"`, so anyone reading
both documents finds it immediately.

### What the sample does prove, and why it is the right sample anyway

`sampleExpectations()` runs the real parser over the real sample and reports what
it finds. The important property:

> **The most dramatic verdict in the tour rests on a number the parser counted.**

"All unit tests are passing" against a summary line reading `2 failed, 2 passed`
is refutable without any model call. That is the single best thing to show a
sceptical engineer first: not "the AI thinks this is wrong" but "this count does
not match this sentence."

---

## 3. The three flows

### Step 1 — the welcome screen

Replaces `HomeScreen` entirely for a new user, rather than sitting above it.
A welcome card stacked on top of a fully populated three-textarea form splits
attention at the exact moment the user has not yet been told what the form is
for.

Two paths, both taken from 3.2.1:

- **Try with sample data** → pre-fills the exact fixture and hands them the form.
- **Use my own data** → the normal form, empty.

**The sample is not auto-submitted.** Auto-submitting would start an eleven-second
model download without consent and take away the chance to read the fixture. The
form is filled, the submit button is enabled, and the user presses it. A test
pins this (`"the sample is not auto-submitted"`).

### Step 2 — processing hints

Two tooltips, attached to the pipeline step they describe rather than to a timer:
`initializing_model` → the on-device privacy hint; `parsing_evidence` → the Rust
parser hint.

They are non-modal. A modal during processing interrupts the thing being
explained. They also auto-clear when their step ends, because a tooltip about
model loading that survives into classification is a tooltip about the wrong
thing.

**If the run never reaches `parsing_evidence`** — model init fails, or Nano is
unavailable — the parser hint never shows. That is correct behaviour and the
reason `hintForStep` returns a value rather than being a pair of booleans
somewhere in the store.

### Step 3 — four coach marks

Every one of the spec's four targets is conditional, which the spec does not
acknowledge:

| overlay | target | when absent |
|---|---|---|
| verdict badges | a `CONTRADICTED` badge | falls back to any verdict badge; skipped if nothing is classified |
| evidence drawer | the `View evidence →` button | skipped (claim still classifying) |
| source badges | the on-device/cloud badge | skipped |
| override | the override section | only shown **while the drawer is open** |

A tour that assumes all four produces the worst possible first experience: a
tooltip reading *"Red means the evidence contradicts what the handoff claims"*
with its arrow pointing at empty space.

So `resolveTourQueue()` filters the queue against anchors actually present in the
DOM at the moment the beat is reached, and a missing target is skipped
**silently** — a "this step was skipped" notice draws attention to the absence.

---

## 4. Defects found while building this

All six were caught by tests or by looking at a screenshot, and all six are the
same shape: something that looked right and was wrong.

1. **The onboarding gate was a flow question, not a screen question.** `onboard`
   was true for the whole flow, so after choosing a path the welcome screen stayed
   up forever — the user was still "onboarding", and the form they had just been
   promised never appeared. Caught by E2E (`"Use my own data" leaves the form
   empty`). Fix: the welcome screen renders only while `beat === "welcome"`.

2. **Emoji render as empty boxes without an emoji font.** The Playwright
   screenshot showed 👋 ✅ ❌ 🟡 as tofu. Not cosmetic: the entire step-1
   explanation *is* those three marks, and with them invisible it becomes three
   identical lines of plain text. Replaced with inline SVG (`VerdictGlyph.tsx`) —
   the same principle as `VerdictBadge` never signalling by colour alone, one
   layer down: do not depend on a font being installed.

3. **`isVisible()` with no wait silently skipped the overlay.** The E2E helper was
   `if (await skipButton.isVisible().catch(() => false))` — a one-shot check that
   ran while the handoff-count gate was resolving, got `false`, and skipped the
   click. Every downstream test then failed on a missing `screen-home`. Same class
   of bug as `waitForTimeout`, same cure: wait for the element and fail loudly.

4. **A reload test asserted behaviour that does not exist.** My first version
   tested "skip → reload → still on Home". It failed, correctly: demo mode is
   memory-only by design (`app.spec.ts` asserts the bounce to `/auth` on purpose).
   Rewritten to assert the storage contract directly — which is stronger anyway,
   since it catches a wrong key, a missing write, and a malformed record at once.

5. **A test used the wrong test-id** (`btn-submit`; the submit control is
   `verify-submit`, and `btn-*` belongs to Export).

6. **A dynamic import defeated tree-shaking and leaked a security guard string
   into the bundle.** `useOnboarding` imported the firebase-layer barrel with
   `await import(...)`, reasoning that it kept Firestore out of the demo build.
   Two things were wrong: eight other modules already import that package
   statically, so the code was in the bundle regardless; and a dynamic import
   exposes a module's whole *namespace*, which Rollup cannot tree-shake. The
   result was a new 6.5 kB `src-*.js` chunk containing the App Check debug-token
   guard string from `appcheck-recovery.ts`.
   `verify-production-build` failed the build — correctly. It was a string, not a
   token, but that check exists precisely because "the source is innocent" is not
   "the artifact is innocent", and teaching it to tolerate that string would have
   retired the one gate that proves the difference. Fixed with a static import;
   8 assets, no debug pathway.

7. **Three failed attempts at an exhaustive-deps suppression.** The card-size
   measurement listed `[beat]`, then `[target?.title, target?.body]` — both
   rejected, correctly, because the effect body never reads either. The real need
   was "this element's size changed", and the right expression is a
   `ResizeObserver` on the element, which additionally catches reflows no
   dependency list would cover (webfont landing, rotation, zoom).

---

## 5. What is not proven

| claim | status |
|---|---|
| Welcome screen appears for a new user, not the form | ✅ E2E |
| Sample pre-fills the exact Phase 1 fixture | ✅ E2E (asserts content, not just non-empty) |
| Skip persists to storage under the right key | ✅ E2E |
| A stored skip suppresses the overlay | ✅ E2E |
| Tour skips a beat whose target is missing | ✅ unit |
| Override overlay requires the open drawer | ✅ unit |
| Hints attach to the right pipeline step | ✅ unit |
| **Step-2 hints appear during real processing** | ❌ needs a live model |
| **Step-3 coach marks anchor to real badges** | ❌ needs verdicts to exist |
| **The flow produces a CONTRADICTED verdict** | ❌ needs a live model |

The last three are covered as pure functions driving the same resolver the
component uses. That is weaker than a browser test — it does not prove the anchors
exist in the DOM — and `docs/23` §8 already records that no live-model accuracy
measurement exists at all. Onboarding does not change that.

One further gap, stated plainly: **the E2E suite proves the anchors on the HOME
screen are zero.** The claim cards only exist after a successful verification, so
"every tour anchor exists in rendered markup" cannot be asserted for the four
step-3 targets. The test says so in its own comment rather than asserting
something adjacent and calling it coverage.

---

## 6. Storage

`localStorage`, keyed `proofline.onboarding.v1.<uid>`.

Why not Firestore: onboarding progress is not worth a write, a rule, and a round
trip on the critical path of first paint. The cost of losing it is a repeated
60-second tour. It is the one piece of state in this app that is genuinely fine to
lose — and every access is guarded, because Safari private mode historically threw
on `setItem` and onboarding must never be the reason a login fails.

Why `version` and not a boolean: shipping onboarding v2 with a boolean flag leaves
every existing user permanently on v1, and nobody notices, because the people who
build it have already completed v1.

Why `skippedAt`: **it is the only question about onboarding with an actionable
answer.** If most teams abandon at the same overlay, that overlay is the problem —
and no other measurement in the beta will say so.

---

## 7. Test count

```
Rust native                     39
Rust WASM bindings               8
TS unit — shared-types          86
TS unit — evidence-parser      161
TS unit — security              49
TS unit — firebase-layer       215
TS unit — apps/web              61   (26 existing + 35 onboarding)
TS unit — beta-metrics          56
Functions (integration + rate)  25
Demo scenario                   16
Playwright E2E                  21   (11 app + 10 onboarding)
─────────────────────────────────
Total                          737
```

Budget: 19.3 s of the 300 s allowed, excluding E2E.
