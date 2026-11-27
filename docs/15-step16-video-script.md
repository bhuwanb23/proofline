# Step 16 — Demo video

**Target: 2:50. Hard ceiling 3:00. Record from the live URL, not localhost.**

---

## Before you press record

```
□ Chrome 139+ desktop, signed in with the account you will demo with
□ Gemini Nano already downloaded (visit chrome://on-device-internals,
  trigger a download once, wait for "Ready")
□ /diagnostics all green
□ Signed in, on the Home screen, fields empty
□ Demo text ready to paste (demo/scenario.ts → DEMO_HANDOFF_TEXT, DEMO_DIFF_TEXT,
  DEMO_TEST_OUTPUT)
□ A verdict already overridden? No — reset so the override is live on camera
□ Notifications off, browser zoom 100%, window 1920×1080
□ One dry run completed end to end, timed
```

**Record the live URL.** A judge comparing the video to the submission must see
the same thing at the same address.

---

## The script

Timings are cumulative. The left column is the clock; the middle is what is on
screen; the right is what you say.

### 0:00–0:08 — The problem  *(8 s)*

**On screen:** Home screen, cursor in the handoff field.

> "A handoff note says 'all tests passing.' Four tests are failing. This is the
> most common lie in software, and nobody catches it, because checking it is
> tedious."

Do not open with the product name. Open with the failure.

### 0:08–0:22 — What this is  *(14 s)*

**On screen:** Handoff text pasted into the field, then the diff, then test output.

> "Proofline reads a handoff, its diff, and its test output, and checks every
> claim against the evidence. It runs on-device first — your code never leaves
> Chrome — and escalates only abstracted evidence to the cloud."

Paste all three fields **on camera**. Do not pre-fill them. The paste is the
proof that nothing is hardcoded.

### 0:22–0:36 — The privacy split  *(14 s)*

**On screen:** Click submit. Processing status appears. Raw-diff section of the
status panel greys out; abstracted-evidence section stays live.

> "Nothing is sent until a claim needs a verdict. What goes to the cloud is
> counts, file paths, module names — never source. You'll be able to check that
> in the evidence drawer."

### 0:36–0:52 — Model init  *(16 s)*

**On screen:** Progress bar, real numbers ticking.

> "Gemini Nano is loading. First run downloads the model; this is the only
> progress bar in the app, and it's telling you the truth about a local download."

**Do not cut this.** The bar is the visible evidence of on-device inference. If
it finishes in under six seconds, say so and move on — but leave it on screen.

### 0:52–1:08 — Extraction  *(16 s)*

**On screen:** Five claim cards arrive one at a time, each with a 🟢 **On-Device** badge.

> "Five claims extracted — on device, by Nano. Every card carries the badge that
> says where its claim came from. Green means the handoff text never left this
> machine."

Hover the badge once so it is legible at 1080p. **Non-negotiable: the badge must
be visible on screen for several seconds.**

### 1:08–1:32 — Verdicts  *(24 s)*

**On screen:** ☁️ Cloud badges appear one by one. The "all tests passing" card
turns red — **CONTRADICTED**.

> "Now the verdicts. Cloud tier, and every one carries a cloud badge. Watch this
> one — 'all tests are passing'. The evidence says two of four failed. That is
> CONTRADICTED, not unsupported: the system found the specific lie."

Pause on the red card for a full two seconds. This is the money shot.

### 1:32–1:56 — The drawer  *(24 s)*

**On screen:** Click the CONTRADICTED card. Three-panel drawer opens.

> "Here's why. Left: what we claimed. Middle: exactly what the cloud received —
> the abstraction, so you can audit the privacy claim yourself. Right: the
> evidence, with the failing test names."

Scroll the middle panel slowly. This panel is the entire trust argument.

### 1:56–2:12 — A second verdict  *(16 s)*

**On screen:** Close drawer, click the "session expires in 24 hours" card.

> "Different claim, different verdict — the timeout is stated in the diff, so
> this one goes the other way."

Showing two different verdicts proves it is not a one-trick classifier.

### 2:12–2:32 — Override  *(20 s)*

**On screen:** Click a verdict chip, save, card updates with ✏️.

> "But the system is not the authority. I disagree with this one — I'll override
> it. The original verdict is preserved, and the card now says a human decided."

Override something you can justify in one sentence. A judge watching you
disagree with the tool and the tool conceding is the strongest 20 seconds
available.

### 2:32–2:44 — Export  *(12 s)*

**On screen:** Export screen, Markdown rendered, download clicked.

> "Export a corrected handoff with every verdict and the override stamped in.
> That is what actually gets committed."

### 2:44–2:56 — Architecture  *(12 s)*

**On screen:** Architecture diagram (3 layers).

> "On-device extraction, cloud classification on abstracted evidence only, and a
> deterministic parser that mints every piece of evidence. The model never
> invents a fact — it can only cite an atom the parser produced, and the guard
> strips citations to atoms that don't exist."

### 2:56–3:00 — Close

**On screen:** Live URL on screen.

> "Proofline. A handoff you can check."

---

## The six things that fail the submission

1. **No visible 🟢 On-Device badge** — the challenge requires showing both
   inference tiers. If Nano is unavailable, the badge reads Cloud and the
   submission fails Stage 1.
2. **No visible ☁️ Cloud badge** — same rule, other direction.
3. **No CONTRADICTED verdict** — an all-Supported demo shows a linter, not a
   verifier.
4. **Override shown but not saved** — clicking without the card updating is a
   broken feature on camera.
5. **Dead air over 3 seconds** — narrate everything. Silence reads as a hang.
6. **Over 3:00** — YouTube does not trim; a judge does not watch. Aim 2:50.

---

## Upload

```
□ YouTube → Unlisted (NOT Private — Private is invisible to judges)
□ Auto-captions ON, English, reviewed for the product name
□ Title: "Proofline — verifying AI agent handoffs on-device and in the cloud"
□ Description: repo URL + live URL + "Built for #BuildHybridAI 2026"
□ Upload the day you record. Processing takes hours; the deadline does not wait.
```

Verify with a logged-out incognito window that the video actually plays.

---

## If something breaks mid-recording

**Nano not available on the recording machine** — stop. Do not record a
cloud-only run and caption it. The submission requires on-device inference; a
video that shows cloud-only will be scored against a requirement it visibly
fails. Fix the environment first.

**Override fails with permission-denied** — rules were not deployed. Run
`firebase deploy --only firestore:rules`, wait 30 s, retry.

**Export pane is empty** — the `generateExport` function is not deployed (Blaze
required). The local fallback should render; if it does not, that is a real bug,
not an environment problem.

**Verdicts never arrive** — check the console. Most likely App Check rejected the
request (wrong reCAPTCHA key on the hosted domain).
