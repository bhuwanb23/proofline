# 27 — The 90-second onboarding video (3.2.3)

**Status:** script revised and shot list ready. **Not recorded.**
**Blocks:** marketing page, welcome email, empty-state link.
**Recorded from:** the live app, sample data, no mockups (spec's production note).

---

## 1. The script cannot be recorded as written

The spec (§3.2.3) supplies a 90-second script. One line in it is not true of the
shipped app, and recording it would put a false privacy claim in front of every
beta invitee.

> "On-device AI reads your code — it stays in your browser. Cloud AI does the
> semantic reasoning over an abstracted summary. **Your proprietary code never
> transits anywhere.**"

The first two sentences are accurate descriptions of the *intended* path. The
third is not true of the whole system, and the difference is not a nuance.

### What the code actually does

`PREFER_ON_DEVICE` is a *preference*, not a guarantee. When Gemini Nano is
unavailable — not installed, wrong Chrome version, no disk, download refused —
the Firebase AI SDK **silently falls back to cloud**, and that fallback runs
`buildExtractionPromptFromInput` on the **raw diff and raw test output**:

```ts
// extraction.ts:355
const prompt = buildExtractionPromptFromInput(input);
// registry.ts:69
sections.push(`<diff>\n${defangDelimiters(parts.diffText)}\n</diff>`);
sections.push(`<test_output>\n${defangDelimiters(parts.testOutputText)}\n</test_output>`);
```

So in the fallback path, the user's source code — file paths, function names,
every changed line — is sent to Google's API. Not an abstraction. The actual
diff.

The UI is honest about this in the place it happens. `PrivacyIndicator` swaps to:

> ☁️ Processing in cloud — on-device model unavailable. **Code context is not
> stored.**

"Not stored" and "does not transit" are different claims. The first may be true.
The second is not.

### And the sentence that makes it worse

`WelcomeStep.tsx:82`, which every user sees before their first verification, says:

> "Your code stays in your browser. On-device AI reads your diff and tests —
> cloud AI does the semantic reasoning over abstracted summaries only."

That is accurate about the *Stage 2* boundary (verdict requests carry atoms and
claim text, never the diff) and silently omits the Stage 1 fallback. It is the
same omission the video script makes, and it is the kind of sentence that reads
fine until someone in security reviews the product.

## 2. The decision, and why it is the video's problem to solve first

There are two honest videos:

| option | script says | cost |
|---|---|---|
| **A. Fix the product** — block cloud on device-unavailable, or end-to-end redact the fallback | "your code never leaves your browser" is then **true** | an engineering task, not a video task |
| **B. Narrow the claim** — state the boundary that actually holds | "your code never leaves your browser **unless on-device AI is unavailable — and then the app tells you**" | a weaker headline, an honest one |

**This document takes option B**, because the video has to ship before the
product can be changed, and a false privacy claim is worse than a hedged true one.
Option A is the better long-term answer and belongs in Phase 4.

What claim *does* survive every path, and can be said without qualification:

> **Evidence is never invented.** Verdicts cite only atoms the Rust parser
> minted. The model may cite an atom id; it cannot create one. This is enforced in
> `guardVerdict`, which strips invented citations and reports them.

That is the strongest true claim in the product, it is the one that matters most
for trust in a *verification* tool, and the spec's script does not mention it at
all.

## 3. Revised script — 90 seconds

Timings are reading-paced for captions and hold to the spec's five beats.
Word count is kept near 200 so a natural delivery lands at 90 s; a voiceover that
runs long is a voiceover that gets cut mid-sentence in the edit.

```
[0:00–0:10]  PROBLEM

    "Your PR says 'all tests passing.'
     But does it?
     Proofline finds out."

[0:10–0:30]  WHAT IT IS

    "Paste your PR description, your git diff, and your test output.
     Proofline extracts every claim your handoff makes — 'tests are passing',
     'refresh token rotation is implemented' — and checks each one against
     the actual evidence."

[0:30–0:55]  HOW IT WORKS

    "Tests are read by a Rust parser that runs in your browser, so the AI
     never invents a test count. On-device AI reads the diff.
     Cloud AI does the semantic reasoning over an abstracted summary —
     file names and counts, not your source.
     If on-device AI isn't available, the app says so before it runs."

[0:55–1:15]  THE RESULT

    "You get a verdict per claim — Supported, Contradicted, Unsupported,
     Stale, or Unknown — with the exact evidence behind it.
     Contradicted means the code disagrees with the description.
     Click any claim to see why."

[1:15–1:30]  CALL TO ACTION

    "Proofline is free during the beta.
     Bring one handoff you've already written, and see what it catches."
```

### What changed and why

| spec line | revised | reason |
|---|---|---|
| "Your proprietary code never transits anywhere" | "Cloud AI does the semantic reasoning over an abstracted summary — file names and counts, not your source" | true of Stage 2; the absolute claim is false on the Stage 1 fallback (§1) |
| *(absent)* | "If on-device AI isn't available, the app says so before it runs" | the actual behaviour; also the honesty that makes the privacy story credible |
| *(absent)* | "a Rust parser … so the AI never invents a test count" | the strongest true claim, and it demos well |
| "Contradictory" | **"Contradicted"** | shipped vocabulary is `CONTRADICTED` — D-18. The badge on screen says Contradicted; the narration must match the badge |
| "Click 'Get Beta Access' and start verifying" | "Proofline is free during the beta. Bring one handoff you've already written." | **there is no "Get Beta Access" button.** `AuthScreen` has "Continue with Google" and "Explore without an account" (§4) |

## 4. Three production blockers, none of them cinematographic

**(a) The CTA button does not exist.** The spec's script tells viewers to click
"Get Beta Access". `AuthScreen.tsx` renders "Continue with Google" and
"Explore without an account". Recording a voiceover that names a button the
viewer cannot see is the fastest way to lose a developer's trust in the first ten
seconds. Either add a beta-access entry point or record the real buttons — the
revised script does the latter.

**(b) Captions are required, and the app must be rendered before they can be
true.** The spec's note is correct that many developers watch muted. But captions
also freeze every on-screen string into the recording. That makes the demo fixture
load-bearing: the recording shows whatever `DEMO_HANDOFF_TEXT` says.

**(c) The demo handoff contains a claim Proofline cannot check.** Not a blocker,
but the script must not promise otherwise. See §5.

## 5. What the sample actually proves on camera

`demo/scenario.ts` — the same fixture Phase 1 integration testing asserts against
(`e2e/app.spec.ts` fails CI if a parser change alters these numbers):

```
diff    2 files (src/auth/login.ts, session.ts) · +4/−0 · modules ["auth"]
tests   2 passed, 2 failed, 4 total
        failing: "should rotate token on each request"
                 "should expire after SESSION_DURATION"
```

| claim in the handoff | what the evidence can settle | verdict on camera |
|---|---|---|
| "All unit tests are passing" | 2 failed of 4 | **CONTRADICTED** ✅ the money shot |
| "The refresh token rotation has been implemented and tested" | test output shows it **failing** | **CONTRADICTED** ✅ |
| "94% test coverage" | no coverage report in the evidence | UNSUPPORTED / UNKNOWN |
| *(same claim, with a coverage report now pasted)* | report says 87.4% | **CONTRADICTED** |
| "Auth module is complete and production-ready" | subjective degree | UNSUPPORTED |
| "Deployed to staging environment" | no deployment evidence | UNSUPPORTED |
| "Code reviewed and approved by the team lead" | no review evidence | UNSUPPORTED |

**Two CONTRADICTED, guaranteed by fixture.** The spec asks for the contradictory
verdict to appear on camera; it does, twice, and one of them is the good kind —
a feature the author says is "implemented and tested" whose own test says it
returns the same token twice.

The honest limit: five of the six claims land in UNSUPPORTED, which is correct and
also a little monotonous on screen. The spec's 3.2.2 note about "teaching the
fifth verdict" is garbled, and no version of this fixture produces a STALE — that
requires timestamps the sample does not carry. **Do not fake one for the video.**

## 6. Shot list

Recorded at 1920×1080, browser chrome hidden, 60 fps, system font, light-on-dark
as shipped. Total raw capture ≈ 4 minutes; the edit is where the 90 s comes from.

| # | shot | source | notes |
|---|---|---|---|
| 1 | Title card: "Your PR says all tests passing." / "But does it?" | static | 2 s each, no music (spec note) |
| 2 | Cursor types the handoff into the form | live app, new account | type at ~60 wpm, not instant-paste |
| 3 | Paste diff (2 files, +4/−0) | live app | scroll so the `+` lines are readable |
| 4 | Paste test output showing `FAIL` twice | live app | hold 2 s on `Received: same token returned` |
| 5 | Click **Verify handoff** | live app | the button is `verify-submit` |
| 6 | Processing screen — model init + parse | live app | **do not speed up**: the wait is the privacy story |
| 7 | Verdict badges appear, CONTRADICTED highlighted | live app | this is the aha moment; let it land |
| 8 | Click the CONTRADICTED claim → evidence drawer | live app | show the cited atom, not the prose |
| 9 | Drawer's override section | live app | proves the human has the last word |
| 10 | End card: "Bring one handoff you've already written." | static | URL + "free during beta" |

### Capture prerequisites, in order

1. **Firestore emulator or a real project.** The happy path needs a live backend;
   `createHandoff` does not work offline. CI-runnable E2E covers auth, validation
   and error surfacing only.
2. **A fresh account per take.** Onboarding shows once per uid
   (`proofline.onboarding.v1.<uid>`). To re-record the tour, sign in as a new
   demo user; do not clear localStorage and hope — demo mode is memory-only and
   bounces to `/auth` on reload.
3. **Gemini Nano availability decides shot 6's honesty.** If Nano is present,
   shot 6 shows "On-Device processing". If not, it shows the cloud fallback line.
   **Record whichever actually happens and say which in the narration** — a video
   claiming on-device while the UI says cloud is the §1 problem, reshot.
4. **Disable background tabs.** The model-init timeout is 30 s; a throttled tab
   turns shot 6 into a spinner that never resolves.

## 7. Definition of done

- [ ] Privacy line recorded matches the routing badge that was actually on screen
- [ ] Both CONTRADICTED verdicts visible; no STALE fabricated
- [ ] Narration says "Contradicted", not "Contradictory"
- [ ] CTA names a button that exists
- [ ] Captions burned in and reviewed with sound off
- [ ] No background music
- [ ] Runs 90 s ± 2 s
- [ ] Fixture numbers on screen match `DEMO_EXPECTATIONS` (CI already asserts this)

## 8. What this document does not do

It does not record the video. That needs a browser session against a live backend
and a person watching a cursor — neither of which is a documentation task. What it
does is stop the recording from shipping a claim the code does not support, which
would have been the larger failure.
