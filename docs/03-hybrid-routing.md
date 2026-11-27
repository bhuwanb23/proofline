# 03 — Hybrid Routing Architecture

**This is the document your agents implement from.** It is the direct answer to
*"how effectively does it use Firebase AI Logic hybrid inference."* Everything else
(UI, persistence, export) is subordinate to it.

---

## 0. The flaw in the locked design — fix this before anyone writes code

Your locked architecture says Layer 1 (on-device) does two things:

> 1. A structured list of claims extracted from the handoff text
> 2. An abstracted evidence summary from the diff and test output — **structural facts only**
>    (*"3 functions touched in auth module, 2 of 4 tests failing, no refresh-token handler found"*)

And Layer 2 (deterministic) says:

> **The model's counts from Layer 1 are overwritten by the deterministic parser's real counts.**

Read those together. The on-device model is asked to **count things**, and then those counts are
**thrown away**.

A judge will ask: *"so what was the on-device model actually for?"* If the answer is "it produced
numbers we deleted," then the on-device tier is **decoration** — exactly the thing that fails the
Technological Implementation criterion. This is the single most dangerous weakness in the idea as
written, and it's fixable.

### The fix: split "counting" from "deciding what to look for"

The error is asking a model to do arithmetic. Models are bad at it and you don't need them to.
What models *are* good at is reading a sentence like *"auth is complete"* and telling you **what
evidence would settle it**: a token-issuing endpoint, a refresh path, a guard on protected routes.

So invert it:

> **The model names the evidence. The parser retrieves it. The model never reports what it found.**

Concretely, the on-device model's job becomes three things, none of which is counting:

| On-device job | Why it must be on-device |
|---|---|
| **A. Extract claims** from prose into a structured list | It must read the handoff, which sits next to raw code context |
| **B. Propose evidence probes** per claim — literal search terms that would confirm or refute it | Requires semantic reading of raw source to know what to search for |
| **C. Qualitative structural notes** — things a regex cannot see ("the guard covers 2 of 5 routes") | Requires reading raw code |

Then Layer 2 executes the probes **literally** over the full diff and test output and emits real
atoms with real counts. Now nothing is thrown away: the model's semantic understanding is
*load-bearing*, and the arithmetic is *never* in a model's hands.

### This one change fixes the "no refresh-token handler" example

That example was the weakest point in the design, because *proving an absence* looks like it
requires a model. It doesn't:

```
On-device model reads the diff, sees the auth module, and proposes probes for the claim
  "auth is complete":
      probes: ["refresh", "rotate", "expires_in", "/auth/refresh"]

Layer 2 scans every ADDED line in the diff for those terms, case-insensitively:
      → 0 of 1,204 added lines match "refresh"
      → atom: "No added line matches /refresh/i across 1,204 added lines in 7 files"

Cloud juror receives: claim + that atom → CONTRADICTED, citing the atom.
```

The evidence for the absence is now **deterministic, countable, auditable, and reproducible** —
and it names a specific number of lines scanned. Nobody can accuse you of hallucinating it.

**Name this pattern in the submission: Claim-Directed Probing.** It is the most quotable idea in
the project:

> *"We never ask the model whether the code contains something. We ask it what to look for, and
> then we look. The model supplies intent; deterministic code supplies facts."*

---

## 1. The four inference modes — use all four, each for a real reason

Most submissions will use one mode. Using all four *with a stated reason each* is the clearest
possible signal that you understand the SDK's model of the world.

| Stage | Mode | Why this mode and not another |
|---|---|---|
| **Claim extraction + probe proposal** | `PREFER_ON_DEVICE` | Input is handoff text adjacent to raw code. Falls back gracefully on devices without Nano, with a **consent gate** (§4). |
| **Strict mode (org policy)** | `ONLY_ON_DEVICE` | For regulated teams: refuse to run rather than leak. User-selectable, default off, **Remote Config controlled**. This is the mode that makes the privacy claim enforceable rather than aspirational. |
| **Verdict judgement** | `ONLY_IN_CLOUD` | Reasoning over multi-factor evidence needs the stronger model; input is abstracted (no raw code), so cloud is permitted. `ONLY_` because a silent on-device fallback would mean *worse* judgement — fail loudly instead. |
| **Corrected-handoff redraft** | `PREFER_IN_CLOUD` | Optional "polish" pass over already-verified prose. Cloud-preferred for writing quality; falls back on-device offline. |

**The argument to put in the README and the video:**

> The tier is not chosen for cost. It is chosen by **what the data is allowed to touch**.
> Raw source can only be read by the on-device model. Abstracted facts can travel. That's a
> policy boundary, not a performance tuning knob — and it's why the split is structural.

---

## 2. The pipeline — seven stages, each with an owner

```
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 1. INGEST                    browser, no network                     │
 │    handoff text · git diff · test output                             │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 2. BUDGET                    deterministic                           │
 │    truncateDiff() on FILE BOUNDARIES (never mid-hunk)                │
 │    → emits `diff_truncated` atom + user-visible warning              │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼   (raw code never crosses this line upward)
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 3. LOCAL INFERENCE           PREFER_ON_DEVICE │ ONLY_ON_DEVICE       │
 │    A. claims[]        — prose → structured assertions                │
 │    B. probes[]        — per claim: literal search terms              │
 │    C. notes[]         — qualitative structural observations          │
 │    → record result.response.inferenceSource for the badge            │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 4. EVIDENCE                  deterministic · NO AI                   │
 │    parse diff  → file/symbol/route atoms, real counts                │
 │    parse tests → pass/fail atoms, failing suites                     │
 │    execute probes → found/not-found atoms with scanned-line counts   │
 │    ⇒ authoritative. Overwrites any number a model stated.            │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼   (only atoms + notes travel; no raw code)
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 5. JUDGEMENT                 ONLY_IN_CLOUD                           │
 │    one claim at a time: claim + relevant atoms + notes               │
 │    → verdict, one-sentence reasoning, citedAtomIds[]                 │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 6. GUARD                     deterministic                           │
 │    validateCitations() · auto-demote unearned SUPPORTED/CONTRADICTED │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │ 7. REVIEW & EXPORT           human + Firestore                       │
 │    override a verdict · export corrected Markdown                    │
 └──────────────────────────────────────────────────────────────────────┘
```

**State this in the submission** — it is the cleanest one-paragraph summary of the architecture:

> Raw source enters at stage 3 and **never leaves the device**. Abstracted atoms are minted at
> stage 4 by deterministic code. Only after raw code has been reduced to countable facts does
> anything cross the network, at stage 5. The privacy property is a **consequence of the data
> flow**, not a promise.

---

## 3. Exact schemas — both tiers, one object

Structured output must be configured **twice** for hybrid inference, or one tier returns prose.
This is the #1 implementation bug in this SDK; get it right once.

```ts
// packages/core/src/schema.ts
import { Schema } from "firebase/ai";

export const ClaimSchema = Schema.object({
  properties: {
    text:          Schema.string(),
    category:      Schema.enumString({
                     enum: ["completion", "tests", "deployment",
                            "performance", "security", "refactor", "other"],
                   }),
    subjects:      Schema.array({ items: Schema.string() }),
    assertedStandard: Schema.string(),
    confidence:    Schema.number(),
  },
  optionalProperties: ["assertedStandard"],
});

export const ProbeSchema = Schema.object({
  properties: {
    claimIndex: Schema.number(),
    // Literal, case-insensitive search terms. NOT sentences.
    terms:      Schema.array({ items: Schema.string() }),
    rationale:  Schema.string(),
  },
});

export const NoteSchema = Schema.object({
  properties: {
    claimIndexes: Schema.array({ items: Schema.number() }),
    kind:         Schema.enumString({
                    enum: ["presence", "absence", "scope", "quality"],
                  }),
    statement:    Schema.string(),
    groundedIn:   Schema.array({ items: Schema.string() }),
  },
});

/** Stage 3 output — on-device */
export const LocalInferenceSchema = Schema.object({
  properties: {
    claims: Schema.array({ items: ClaimSchema }),
    probes: Schema.array({ items: ProbeSchema }),
    notes:  Schema.array({ items: NoteSchema }),
  },
});

/** Stage 5 output — cloud, one claim at a time */
export const JudgementSchema = Schema.object({
  properties: {
    verdict: Schema.enumString({
      enum: ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"],
    }),
    reasoning: Schema.string(),            // one sentence — enforce in the prompt
    citedAtomIds: Schema.array({ items: Schema.string() }),
    confidence: Schema.number(),
  },
});
```

Wire the same object into both tiers:

```ts
const localModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  onDeviceParams: {
    promptOptions:      { responseConstraint: LocalInferenceSchema },
    createOptions:      { expectedInputs: [{ type: "text", languages: ["en"] }],
                          expectedOutputs: [{ type: "text", languages: ["en"] }] },
  },
  inCloudParams: {
    model: "gemini-3.5-flash-lite",                  // ← from Remote Config, not a literal
    generationConfig: { responseMimeType: "application/json",
                        responseSchema: LocalInferenceSchema },
  },
});

const jurorModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_IN_CLOUD,
  inCloudParams: {
    model: "gemini-3.5-flash-lite",                  // ← from Remote Config
    generationConfig: { responseMimeType: "application/json",
                        responseSchema: JudgementSchema,
                        temperature: 0 },
  },
});
```

**Notes**

- `temperature: 0` on the juror. You want the same evidence to produce the same verdict twice;
  a reproducibility check is 20 seconds of work and a great line in the video.
- `initializeDeviceModel()` **must** be called from a click handler before any
  `generateContent` call. Your "Verify handoff" button is that gesture — it's a real product
  affordance, not a workaround.
- Read the tier from `result.response.inferenceSource`, **never** infer it from `mode`.
  `PREFER_ON_DEVICE` may have fallen back, and mislabelling a badge would be a factual lie in
  the one place your whole pitch lives.

---

## 4. Policy Guard — the feature that makes hybrid *necessary* rather than nice

This is the highest-leverage product decision in the project.

`PREFER_ON_DEVICE` **silently falls back to cloud** when Nano is absent. For most apps that's the
feature. For Proofline it is a **privacy regression**: the fallback would upload the proprietary
diff to Google, to an org that chose this tool specifically because it wouldn't.

Silently doing that is the kind of thing that gets a tool banned in an enterprise. Handling it is
the kind of thing that makes a Firebase engineer remember your submission.

### The rule

```
if resolveInferenceSource(result) === "in_cloud" && stage === "local_inference"
   && strictMode === false
   → STOP. Do not persist. Show the Consent Gate.
```

### The gate (three honest options)

| Option | Behaviour | Mode |
|---|---|---|
| **Redact & continue** | Strip identifiers/strings/paths to hashes, send the redacted diff to cloud, badge the run **"On-Device ✗ → Redacted Cloud"** | `PREFER_ON_DEVICE` |
| **Block** | Refuse to process; explain Nano is unavailable and how to enable it | `ONLY_ON_DEVICE` |
| **Allow once** | Send raw diff to cloud for this run only; badge **"Cloud (unredacted) ⚠"** | `PREFER_IN_CLOUD` |

Three legs of a real trade-off, each mapped to a distinct inference mode, chosen by the user and
defaulted by Remote Config. **Nobody else will have this.** It is 30 lines of logic and it is the
clearest demonstration in the entire submission that you understood *why* hybrid inference exists.

### Badging taxonomy — be precise, never overclaim

| Badge | Meaning |
|---|---|
| `On-Device` | `inferenceSource === "on_device"` |
| `Cloud` | `inferenceSource === "in_cloud"`, input was atoms only |
| `Cloud (redacted)` | fell back, input redacted |
| `Cloud (unredacted) ⚠` | fell back, user explicitly allowed raw |
| `Blocked` | strict mode refused to run |

If you ever show `On-Device` on a run that went to the cloud, the whole submission is dishonest.
One `if` statement protects the entire thesis.

---

## 5. Truncation policy — honesty as a feature

On-device context is small (order of ~9k tokens) and `countTokens` **cannot be used in hybrid
mode** — counts differ between tiers, so the SDK gives you no meaningful number. Therefore:

- **Budget in characters**, not tokens. `MAX_DIFF_CHARS = 24_000` (a documented, tunable constant,
  exposed via Remote Config).
- **Truncate on file boundaries only** — `truncateDiff()` splits on `^diff --git` and keeps whole
  file sections. Never ship a half-hunk to a model; a truncated hunk produces confident nonsense.
- **Record it as evidence**, don't hide it: emit a `diff_truncated` atom and a UI warning.
- **Softening rule:** when the diff was truncated, the juror prompt says so, and verdicts that
  depend on absence (`UNSUPPORTED`, and `CONTRADICTED`-by-absence) are capped at **`UNKNOWN`**
  unless a non-truncated atom is decisive. Truncated evidence cannot prove absence.

> *"A truncated diff can prove presence, never absence."* Put that in the README. It's the kind of
> statement that makes a judge trust every other claim you make.

---

## 6. Portable core — so other platforms are a binding, not a rewrite

You asked to keep the door open for Android/iOS. Do it with **one rule**: the core knows nothing
about Firebase, the DOM, or React.

```
packages/
├── core/                     ← ZERO firebase, ZERO dom. Pure TypeScript. Portable to any shell.
│   ├── schema.ts               JSON schemas (shared across tiers AND platforms)
│   ├── evidence/               deterministic parser (TS reference implementation)
│   │   ├── diff.ts             unified-diff → files, symbols, routes
│   │   ├── tests.ts            jest | vitest | pytest | go | generic
│   │   ├── probes.ts           executes model-proposed probes over raw text
│   │   └── pack.ts             atoms + facts + warnings
│   ├── prompt/                 prompt builders as pure string functions
│   │   ├── extract.prompt.ts
│   │   └── judge.prompt.ts
│   ├── policy/
│   │   ├── budget.ts           char-budget + file-boundary truncation
│   │   ├── redact.ts           redaction for the consent gate
│   │   └── ground.ts           validateCitations + auto-demote
│   └── pipeline.ts             the 7 stages as pure functions over injected ports
│
├── adapters-web/             ← the ONLY package importing `firebase/ai`
│   ├── ai.ts                   getAI, both model instances, inferenceSource read
│   ├── appcheck.ts             debug (localhost) | reCAPTCHA (hosted)
│   ├── firestore.ts            onSnapshot subscriptions
│   ├── auth.ts
│   └── remoteconfig.ts
│
└── web/                      ← React shell. Presentation only.
```

**The port seam** — `pipeline.ts` takes ports, not imports:

```ts
export interface InferencePort {
  extractLocally(input: { handoff: string; diff: string; tests: string }):
    Promise<{ data: LocalInference; source: InferenceSource }>;
  judge(input: { claim: Claim; atoms: EvidenceAtom[]; notes: Note[] }):
    Promise<{ data: Judgement; source: InferenceSource }>;
}

export interface StorePort { saveHandoff(h: HandoffRecord): Promise<void>; }
```

`adapters-web` implements `InferencePort` with Firebase AI Logic. A future
`adapters-ios` implements the same interface with the Apple Foundation Models binding and
**identical prompts and schemas**, because both live in `core`. That is what "extendable to other
platforms" means concretely — and it's a genuinely good answer if a judge asks about platform
strategy.

**Do not build the iOS adapter now.** Build the seam. Building the seam costs an afternoon and a
half; building iOS costs the hackathon.

---

## 7. Degradation matrix — decide now, not at 3am

| Failure | Detection | Behaviour |
|---|---|---|
| Nano absent / flag off | `inferenceSource === "in_cloud"` after `PREFER_ON_DEVICE` | Consent gate (§4) |
| Model still downloading | `initializeDeviceModel()` progress < 1 | Block with progress %, offer cloud path |
| Diff over budget | `truncateDiff().truncated` | Truncate at file boundary, warn, atom, soften verdicts |
| Diff unparseable | `pack.facts.diffEmpty` | `UNKNOWN` for all claims; never invent |
| Test output unrecognized | `testsParsed === false` | Show "unparseable" — never "0 failures" |
| Model cites phantom atom | `validateCitations().danglingIds.length > 0` | Strip citation, flag the judgement, demote if unsupported |
| Cloud quota / 429 / 503 | `AIError` code | Retry with exponential backoff (503), surface a clear message (429) |
| App Check rejected | 401 | Message the actual cause — most likely a missing provider for the current host |

**Rule for every row:** degrade *visibly and truthfully*. A truthful "UNKNOWN" scores better on
Design than a confident wrong "SUPPORTED", and the latter is the one thing that could sink you.

---

## 8. What to put in the README — copy block

> **Proofline** fact-checks developer handoffs by cross-referencing human-written claims against
> real code evidence.
>
> **Why hybrid inference is structural, not decorative.** The inputs — a git diff and raw test
> output — are proprietary source code. Many engineering orgs forbid sending that to a cloud
> model. So the privacy-sensitive half of the pipeline *must* run on-device: Gemini Nano reads the
> raw diff, extracts claims from the handoff prose, and proposes **evidence probes** (literal
> search terms that would confirm or refute each claim). Nothing raw ever leaves the browser.
>
> A deterministic parser then executes those probes over the full diff and test output and mints
> **evidence atoms** — "2 of 4 tests failing", "0 of 1,204 added lines match /refresh/i". The
> model never reports what it found; it only says what to look for. **No number in a verdict comes
> from a model.**
>
> Only then does anything cross the network. The cloud model (Gemini Flash) receives one claim plus
> the abstracted atoms and renders a verdict. If the cloud model cites an atom that doesn't exist,
> a deterministic guard strips the citation and demotes the verdict.
>
> **All four inference modes are used, each for a stated reason** — `PREFER_ON_DEVICE` for
> extraction, `ONLY_ON_DEVICE` as an enforceable strict mode for regulated teams,
> `ONLY_IN_CLOUD` for judgement, `PREFER_IN_CLOUD` for optional redraft. When Nano is unavailable,
> Proofline does **not** silently upload your source: it stops and asks (Policy Guard).
>
> Evidence collection is 100% deterministic. AI never invents evidence — and where it could, code
> checks its work.

---

## 9. Agent brief — paste this into your coding agents

> Implement the pipeline in `packages/core/src/pipeline.ts` exactly as specified in
> `docs/03-hybrid-routing.md`. Constraints that are **not negotiable**:
>
> 1. `packages/core` must not import `firebase/*`, `react`, or reference `window`/`document`.
> 2. Only `packages/adapters-web` may import `firebase/ai`.
> 3. Every `generateContent` call must read `result.response.inferenceSource` and propagate it.
> 4. The judge prompt may only use atoms produced by `core/evidence`. It must never receive
>    `diffText` or `testOutput`.
> 5. `validateCitations()` must run before any judgement is persisted.
> 6. Counts in the UI must come from `pack.facts`, never from model output.
> 7. Add a unit test asserting `core/evidence` output for every fixture in `/fixtures`.
> 8. Do not hardcode a model ID; read it from Remote Config with a documented default.
>
> If any instruction conflicts with a code suggestion, this file wins.
