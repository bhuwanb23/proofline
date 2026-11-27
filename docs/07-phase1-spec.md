# 07 — Phase 1 Spec: Hackathon MVP

> **Status:** Author's source document, filed for reference. Build execution and corrections are
> recorded separately in `08-phase1-execution.md`. This file is the plan as written; that file is
> what actually happens.

---

## What Phase 1 is and is not

**Is:** Every piece of feature code, UI component, AI integration, Firebase wiring and deployment
step needed to produce a working, demo-able app that executes the complete user flow end-to-end
before the Nov 30 deadline.

**Is not:** Polish beyond what judges see in 3 minutes. No features outside the locked scope. No
architectural experimentation — every decision was made in Phase 0.

**The single success condition:**

> A judge opens the live URL, pastes a handoff + diff + test output, sees claims extracted with an
> On-Device badge, sees verdicts classified with a Cloud badge, clicks a claim and sees the
> evidence that justified it, overrides one verdict, and exports a corrected Markdown handoff.
> That flow works. No bugs. No loading spinners that never resolve. No console errors.

Everything else is secondary.

---

## Phase 1 build order — why this sequence

Each layer must exist before the next can be tested.

```
Step 1:  Shared Types & Zod Schemas
             ↓ (types used by everything else)
Step 2:  Firebase Layer — Config + Auth + App Check
             ↓ (Firebase must initialize before AI Logic calls)
Step 3:  Firebase Layer — Remote Config
             ↓ (prompt version + escalation threshold needed before AI calls)
Step 4:  Firebase Layer — Firestore (read/write)
             ↓ (Firestore needed before UI can persist anything)
Step 5:  Rust WASM Evidence Parser
             ↓ (deterministic counts needed before AI classification)
Step 6:  Firebase Layer — AI Logic (Stage 1: on-device extraction)
             ↓ (extraction needed before classification)
Step 7:  Firebase Layer — AI Logic (Stage 2: cloud classification)
             ↓ (classification needed before UI can show verdicts)
Step 8:  Cloud Functions
             ↓ (triggers and export needed before full flow works)
Step 9:  UI — Foundation (layout, routing, auth gate)
             ↓ (foundation needed before feature screens)
Step 10: UI — Handoff Input Screen
             ↓ (input needed before processing screens)
Step 11: UI — Processing & Claim List Screen
             ↓ (claim list needed before evidence drawer)
Step 12: UI — Evidence Drawer + Human Override
             ↓ (evidence needed before export)
Step 13: UI — Export Screen
             ↓ (all screens complete)
Step 14: End-to-End Integration Test (manual)
             ↓ (full flow verified before deployment)
Step 15: Deployment to Firebase Hosting
             ↓ (live URL for judges)
Step 16: Demo Video
             ↓ (recorded from live URL)
Step 17: Submission Text + Devpost Submission
```

---

## Time budget — 3 days

```
DAY 1 (8 hours)
  Steps 1–7: All Firebase layer + AI Logic + WASM
  Goal:     Full AI pipeline works in isolation, tested in browser console
  Milestone: Can call extraction + classification from browser devtools

DAY 2 (8 hours)
  Steps 8–13: Cloud Functions + complete UI
  Goal:      Full user flow works in the browser, ugly but functional
  Milestone: Can complete full handoff → verdict → export flow

DAY 3 (6 hours build + 2 hours demo)
  Steps 14–17: Integration test + deployment + video + submission
  Goal:        Everything polished, live, submitted
  Milestone:   Devpost submission confirmed before 2PM PST
```

---

# STEP 1 — SHARED TYPES & ZOD SCHEMAS

**Package:** `packages/shared-types`
**Why first:** Every other package imports from here. Types must exist before anything that uses them.

## What this package contains

The single source of truth for all data shapes. TypeScript types are derived from Zod schemas —
never hand-written separately. Runtime validation and compile-time types are always in sync.

## Schema hierarchy

```
ExtractionInputSchema        — what goes INTO the on-device AI call
ExtractionResponseSchema     — what comes OUT of the on-device AI call
EvidenceResultSchema         — what the Rust WASM parser produces
VerdictRequestSchema         — what goes INTO the cloud AI call
VerdictResponseSchema        — what comes OUT of the cloud AI call
ClaimSchema                  — a single claim with all its data
HandoffSchema                — a full handoff document
ExportSchema                 — a completed export
```

## Enumerations

**ClaimType**
```
"completion"     — "auth module is complete", "feature X is done"
"test_result"    — "all tests passing", "coverage at 94%"
"review_status"  — "code reviewed by Sarah", "approved by team lead"
"deployment"     — "deployed to staging", "pushed to production"
"other"          — anything that doesn't fit the above
```

**Verdict**
```
"supported"      — evidence directly confirms the claim
"contradictory"  — evidence directly conflicts with the claim
"stale"          — evidence may have supported it earlier, current state contradicts
"unsupported"    — no evidence found either way, but checkable in principle
"unknown"        — evidence needed was not provided or is out of scope
```

**InferenceSource**
```
"on_device"  — Gemini Nano ran locally, raw code never left browser
"in_cloud"   — Firebase AI Logic fell back to cloud (Nano unavailable or diff too large)
```

**VerdictSource**
```
"cloud"           — the cloud model produced this verdict
"human_override"  — a human corrected this verdict
```

**HandoffStatus**
```
"draft"        — created, not yet processed
"extracting"   — Stage 1 (on-device extraction) running
"classifying"  — Stage 2 (cloud classification) running
"complete"     — all claims classified
"reviewed"     — human review complete
"exported"     — corrected handoff exported
"error"        — something failed — errorMessage field populated
```

## Field specifications

**ExtractionInputSchema** — `rawHandoffText` (string, min 10) · `rawDiffText` (string, min 1) ·
`rawTestOutput` (string, min 1) · `truncated` (boolean) · `escalationReason` (optional enum:
`"diff_too_large" | "nano_unavailable" | "low_confidence" | null`)

**ExtractionResponseSchema** — `claims` (array of `{ text: string min 1, claimType: ClaimType }`) ·
`evidenceSummary` (string, min 10 — abstracted, no raw code) · `abstractionConfidence` (number 0–1) ·
`inferenceSource` (enum, populated from `result.response.inferenceSource`)

**EvidenceResultSchema** (Rust WASM output) — `diffStats{ filesChanged, insertions, deletions,
filePaths[], modulesTouched[] }` · `testStats{ passed, failed, skipped, total, failedTestNames[] }` ·
`parseErrors[]` (transparent about what the parser couldn't handle)

**VerdictRequestSchema** — `claimText` (min 1) · `evidenceSummary` (min 1) · `filesChanged` ·
`testsPassed` · `testsFailed` · `testsTotal`

> **Critical:** no raw diff text. No raw test output. No source code. This is the privacy boundary.

**VerdictResponseSchema** — `verdict` (enum) · `reasoning` (string min 1 — one sentence citing
which evidence field drove the verdict)

**ClaimSchema** (Firestore) — `id` · `handoffId` · `text` · `claimType` · `extractionSource` ·
`evidenceSummary` · `deterministicEvidence` · `verdict | null` · `verdictSource | null` ·
`verdictReasoning | null` · `humanCorrected` (default false) · `createdAt` · `updatedAt`

**HandoffSchema** (Firestore) — `id` · `ownerUid` · `title` · `rawHandoffText` · `rawDiffText` ·
`rawTestOutput` · `status` · `errorMessage | null` · `claimCount` (default 0) · `classifiedCount`
(default 0) · `createdAt` · `updatedAt`

**ExportSchema** (Firestore) — `id` · `handoffId` · `markdown` · `claimCount` · `supportedCount` ·
`contradictoryCount` · `createdAt`

## Package structure

```
packages/shared-types/
├── src/
│   ├── schemas/
│   │   ├── claim.ts       — ClaimSchema, ClaimType, Verdict, VerdictSource, InferenceSource
│   │   ├── handoff.ts     — HandoffSchema, HandoffStatus, ExtractionInputSchema
│   │   ├── ai.ts          — ExtractionResponseSchema, VerdictRequestSchema, VerdictResponseSchema
│   │   ├── evidence.ts    — EvidenceResultSchema (Rust WASM output shape)
│   │   └── export.ts      — ExportSchema
│   ├── types/index.ts     — all z.infer<typeof X> exports (derived, never hand-written)
│   └── index.ts           — barrel export
├── tsconfig.json
└── package.json
```

## Validation rules — what Zod enforces at runtime

**At the AI extraction boundary**
- Empty `claims` array → throw; the model failed to extract anything useful
- `abstractionConfidence` below Remote Config `cloud_escalation_min_confidence` → flag for escalation
  before Stage 2
- `evidenceSummary` under 10 chars → treat as a failed abstraction

**At the AI classification boundary**
- `verdict` not one of the five valid values → throw; the model hallucinated a label
- Empty `reasoning` → substitute "No reasoning provided"; don't fail, but flag

**At the WASM parser boundary**
- `testsTotal` is 0 but `passed > 0` or `failed > 0` → normalise to the correct total
- Non-empty `parseErrors` → log each one; the parser was transparent about what it couldn't handle
- **Never throw on parse errors** — partial evidence is better than no evidence

---

# STEP 2 — FIREBASE LAYER: CONFIG + AUTH + APP CHECK

**Package:** `packages/firebase-layer`
**Why second:** Everything else depends on a working Firebase app instance.

## Package structure

```
packages/firebase-layer/
├── src/
│   ├── config.ts             — Firebase app initialization, singleton
│   ├── appCheck.ts           — App Check init (must run before other SDKs)
│   ├── auth.ts               — Google sign-in, sign-out, auth state observer
│   ├── remoteConfig.ts       — Remote Config fetch, typed getters        (Step 3)
│   ├── firestore.ts          — all Firestore read/write                  (Step 4)
│   ├── ai/
│   │   ├── models.ts         — model initialization (both tiers)         (Step 6)
│   │   ├── extraction.ts     — Stage 1: on-device claim extraction       (Step 6)
│   │   └── classification.ts — Stage 2: cloud verdict classification     (Step 7)
│   └── index.ts              — barrel export
├── tsconfig.json
└── package.json
```

## config.ts — singleton initialization

The singleton pattern is critical: Firebase throws `firebase/duplicate-app` if the same app is
initialized twice. Every file imports the already-initialized app from this module.

- Reads config from `import.meta.env.VITE_*`
- Initializes exactly once via `initializeApp`, guarded by `getApps()`
- Exports `app`, `auth`, `db`
- **Throws a descriptive error at startup if any required env var is missing** — not a cryptic
  Firebase error later

> Environment validation pattern: before `initializeApp`, validate every required var. If missing,
> throw `"Missing Firebase environment variable: VITE_FIREBASE_API_KEY. Check your .env.local
> file."` This saves 20 minutes of "why isn't Firebase working" debugging.

> Region: Firestore and Functions must share a region. Use `us-central1`. Mismatched regions cause
> latency spikes and occasional timeouts.

## appCheck.ts

Must initialize before any other Firebase service. App Check wraps every Firebase call; if it isn't
initialized first, every AI Logic call fails with an authentication error.

Initialization logic as specified:

- Check `import.meta.env.VITE_APP_ENV === "development"`
- If development **and** a debug token is present: initialize with `ReCaptchaEnterpriseProvider` in
  debug mode using the debug token
- If production: initialize with `ReCaptchaEnterpriseProvider` using the production site key
- `isTokenAutoRefreshEnabled: true` is **required** — without it tokens expire during long sessions
  and AI Logic calls start failing silently

> **What App Check does NOT do in Phase 1:** it does not use a real reCAPTCHA Enterprise site key.
> Debug tokens are explicitly accepted by the hackathon. The switch to production happens in
> Phase 2 (Security Hardening).

## auth.ts

Exposes:

- `signInWithGoogle()` — Google OAuth popup, returns `UserCredential`
- `signOut()` — signs out the current user
- `onAuthStateChange(callback)` — observer firing on auth state changes
- `getCurrentUser()` — synchronous; current user or `null`
- `waitForAuthReady()` — Promise resolving once Firebase Auth has determined initial state

> **The auth state race condition** is the most common Firebase bug in hackathon apps:
> ```
> App renders → getCurrentUser() returns null (Auth not ready) → redirects to login
>             → Auth finishes loading → user IS logged in → too late, already on login screen
> ```
> The fix: `waitForAuthReady()` wraps `onAuthStateChanged` in a Promise that resolves on the first
> callback. The React root awaits this before rendering any route. Not optional — it's the
> difference between an app that works and one that randomly logs users out.

> **What Auth does NOT provide in Phase 1:** no anonymous fallback, no email/password, no
> multi-provider. Google sign-in only. Everything else is Phase 3+.
