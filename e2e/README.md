# End-to-end tests (Phase 2.6.4)

## What these tests CAN cover in this environment

A browser, a real Vite dev server, real React, real DOM, real CSS, real
`sessionStorage`/`localStorage`, real navigation, real focus management and real
accessibility semantics.

Specifically: auth routing, the demo-mode entry path, form validation, submit
enablement, the truncation warning, the error surface when the backend is
missing, and the "no flash of the wrong screen" property that `AuthGuard`
exists to guarantee.

## What they CANNOT cover, and why

**No path that writes to Firestore, and therefore none of the AI flow.**

Firebase AI Logic cannot be emulated — it is a call to a Google-hosted model
endpoint. The spec acknowledges this ("cannot mock Firebase AI Logic easily").
Two further constraints apply here:

1. **No Firebase project credentials.** CI runs unauthenticated. `firebase.ts`
   throws `Missing required env var VITE_FIREBASE_API_KEY` and `App.tsx` catches
   it, which is the correct production behaviour for a misconfigured deploy.
2. **No Gemini Nano.** Nano needs Chrome with the built-in model, a signed-in
   profile and a ~4 GB download. It is not available in a headless runner and is
   not available in this sandbox.

So the full happy path — sign in, paste, verify, five verdicts, drawer, export —
**is not asserted end to end anywhere in this repository.** It is covered
piecewise instead:

| Link in the chain | Where it is proven |
|---|---|
| Evidence parsing | 161 Vitest + 33 parity fixtures + 39 Rust + 8 WASM-binding |
| Input budgeting / truncation | `demo/e2e.test.ts` (16 assertions on the exact demo inputs) |
| Claim extraction & verdict guard | `packages/firebase-layer` unit tests + prompt-injection suite |
| Handoff/claim/export persistence | `functions/tests/integration.test.ts` — **against a real Firestore emulator** |
| Firestore rules | `packages/security/tests/rules.test.ts` — **adversarial, against the emulator** |
| UI states (empty / error / processing) | the tests in this directory |

The gap is the join: a real model call writing real claims that React then
renders. Closing it needs a Firebase project, and no amount of local tooling
manufactures one. Stated here so "5 E2E tests pass" is never read as "the
product was verified end to end".

## Running

```bash
# terminal 1 — dev server (the config starts one automatically)
pnpm --filter @proofline/web dev --host 127.0.0.1 --port 5173

# terminal 2
pnpm e2e
```

Chromium 1.49 is required: `PLAYWRIGHT_BROWSERS_PATH` must resolve, or run
`pnpm exec playwright install chromium`.
