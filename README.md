# Proofline

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Firebase AI Logic](https://img.shields.io/badge/Firebase-AI_Logic-orange)](https://firebase.google.com/products/ai-logic)
[![Built for #BuildHybridAI](https://img.shields.io/badge/Built_for-%23BuildHybridAI_2026-red)](https://firebasehybridaihackathon.devpost.com)

**Proofline fact-checks developer handoffs — PR descriptions, standup updates, handoff documents —
by cross-referencing human-written claims against real code evidence.**

On-device AI keeps proprietary code private.
Deterministic parsing means AI never invents evidence.
Cloud AI does the semantic judgment neither can do alone.

---

## The idea, precisely

The model decides **where to look**. Deterministic code reports **what is there**.

A handoff says *"auth is complete."* Most tools would ask a model *"is there a refresh-token
handler?"* — and the model would answer, sometimes wrongly. Proofline inverts it: the on-device
model reads the diff and proposes **literal search probes** (`refresh`, `rotate`, `/auth/refresh`).
Deterministic code then executes those probes against every added line and reports a count:

```
0 of 1,204 added lines match /refresh/i, across 7 files
```

That is evidence an absence can be *proven* from — and it never left the browser to be produced.

## Architecture

```
01 Ingest          browser        handoff · diff · test output — nothing leaves the tab
02 Claim extraction on-device     Gemini Nano reads raw source · proposes evidence probes
03 Evidence        deterministic  parses diff + tests · executes probes · mints atoms
04 Judgement       cloud          verdict from atoms only — raw code never sent
05 Guard           deterministic  rejects citations to evidence that does not exist
```

Raw source enters at stage 02 and never leaves the device. Only after it has been reduced to
countable atoms does anything cross the network, at stage 04. **The privacy property is a
consequence of the data flow, not a promise.**

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | React + TypeScript + Vite | Firebase SDK support; WASM import built in |
| Core logic | `packages/*` — no Firebase, no DOM | Portable to Android/iOS later without a rewrite |
| Evidence parser | Rust → WebAssembly | No network, no DOM, no model SDK linked in — the boundary enforces "AI never invents evidence" |
| AI | Firebase AI Logic | `PREFER_ON_DEVICE` extraction · `ONLY_IN_CLOUD` judgement |
| Backend | Firestore · Auth · App Check · Remote Config · Hosting | Client-side SDKs only; no Cloud Functions |
| Tooling | pnpm workspaces · Biome · Vitest | Biome because it is one fast tool, not two slow ones |

No Turborepo (a caching win of seconds at this package count), no Cloud Functions (needs a billing
account; the product has no server-side requirement), no TanStack Query (Firestore is already a
live subscription store with an offline cache).

## Development setup

```bash
corepack enable
pnpm install

cp .env.example .env.local     # fill in your Firebase web app config
pnpm dev                       # http://localhost:5173
```

Verify before writing any feature code:

```bash
pnpm lint          # Biome
pnpm typecheck     # all packages
pnpm build         # typecheck + vite production build
```

### On-device requirements

On-device inference needs **Chrome Desktop 139+** with the built-in model available:

1. `chrome://flags` → search **"Gemma 4 for Built-in AI"** → Enabled → restart Chrome
2. DevTools console: `await LanguageModel.availability()` → `available` / `downloading` / `downloadable`
3. If `downloadable`: `await LanguageModel.create()` and let it finish

Firebase App Check needs **two** providers, and this is not optional:

| Environment | Provider | Why |
|---|---|---|
| `localhost` | debug token (`VITE_APPCHECK_DEBUG_TOKEN`) | no attestation possible locally |
| hosted demo | reCAPTCHA v3 (`VITE_APPCHECK_RECAPTCHA_SITE_KEY`) | a debug token is per-browser; judges' browsers would get 401 |

`planAppCheck()` in `packages/firebase-layer` chooses the provider from the host at runtime.

## Repository layout

```
apps/web/                  React shell — presentation only
packages/shared-types/     vocabulary shared by every layer (zero dependencies)
packages/firebase-layer/   the ONLY package allowed to import firebase/*
packages/ui/               presentational components (badges, tokens)
packages/evidence-parser/  Rust → WASM deterministic parser
firebase/                  rules · indexes · remote config template
docs/                      architecture, strategy, verified facts
```

## Status

**Phase 1 — all 17 steps built. Phase 2 — hardened.** The full flow exists: paste handoff + diff
+ test output, on-device claim extraction, deterministic evidence parsing, cloud verdicts on
abstracted evidence only, human override, and corrected Markdown export. Phase 2 added no features;
it made the existing ones survive real input (see `docs/18`).

**Verified:** 574 tests — 546 unit across six packages, 16 end-to-end assertions against the exact
demo inputs, and 12 Rust unit tests — lint and typecheck clean across seven workspaces, production
build 73.19 kB app JS + 59.22 kB WASM + 6.47 kB CSS gzipped. The Rust parser and the TypeScript
reference agree exactly across 33 fixtures, checked by a parity gate that runs on every build; the
Firestore rules are verified adversarially, including by mutation testing — and where two mutations
survived because the checks are genuinely redundant, the rules file says so instead of the tests
pretending otherwise. Deployment runs `pnpm verify:build` before publishing and **fails the deploy**
if a debug-token pathway or a missing attestation path reaches the bundle.

**Not verified:** no page has been rendered, no AI call has executed, no Firebase project has been
contacted, nothing has been deployed, and no video has been recorded. Those steps need a browser,
a real project, and Gemini Nano — see `docs/13`–`docs/15` for the runbooks that close the gap, and
`docs/18` for the precise list of what that leaves untested.

**Not measured:** the Phase 2 latency budgets for anything involving a model call or a paint — time
to first badge, time to all badges, page load, Firestore write, cloud classification latency. The
instrumentation exists and runs on every verification; what is missing is a browser and a Firebase
project. WASM parse is measured and passes (`docs/21` §4–5).

**Not measured:** the Phase 2 prompt-accuracy targets. The scoring harness, the metrics, the
version files and a 9-handoff annotated dataset all exist and are tested, but the spec requires 20+
real handoffs and live model runs to produce numbers. No prompt version is promoted, and the gate
that checks the targets currently returns **FAIL** on two counts. `docs/20` §5 states exactly what
is missing and §7 lists what must be prioritised in Phase 3.

## Docs

| File | What it is |
|---|---|
| `docs/00-verified-facts.md` | Contest rules, deadlines, SDK signatures — verified 2026-11-27 |
| `docs/01-stack-review.md` | Why the stack is what it is; what was cut and why |
| `docs/02-strategy.md` | What separates this submission; 3-day plan; risk register |
| `docs/03-hybrid-routing.md` | The pipeline, all four inference modes, exact schemas |
| `docs/04-master-plan.md` | Long-range product plan (phases 0–6) |
| `docs/05-phase0-execution.md` | What Phase 0 actually built and verified |
| `docs/06-phase0-runbook.md` | The five steps that need your machine |
| `docs/07-phase1-spec.md` | Phase 1 plan as written: 17 steps, schemas, field specs |
| `docs/08-phase1-execution.md` | What Steps 1–2 actually built, and every correction |
| `docs/09-phase1-steps3-4.md` | Phase 1 Steps 3–4: Remote Config API traps, budget decision tree, four bugs found by tests |
| `docs/10-phase1-steps6-7.md` | Phase 1 Steps 6–7: both AI stages, dead model IDs, the guards |
| `docs/11-phase1-steps4-5-8-9-10.md` | Phase 1 Steps 4, 5, 8, 9, 10 — closes the Phase 1 build |
| `docs/12-phase1-steps11-12-13.md` | Phase 1 Steps 11–13: results UI, evidence drawer, override, the missing-CSS bug |
| `docs/13-step14-integration-test.md` | Step 14: what the 16 assertions prove, the 30-box manual walkthrough, the five most likely failures |
| `docs/14-step15-deployment.md` | Step 15: deploy runbook, the missing-`functions`-block bug, the App Check trap |
| `docs/15-step16-video-script.md` | Step 16: shot-by-shot script to 2:50, and the six things that void a submission |
| `docs/16-step17-submission.md` | Step 17: paste-ready Devpost text, pre-existing-code disclosure, final checklist |
| `docs/17-phase1-steps14-17.md` | What Steps 14–17 delivered, and what remains untestable here |
| `docs/19-phase2-connectivity-parser.md` | Offline behaviour, App Check failure modes, and four new parser capabilities — including a size-budget miss and the five parity divergences it caught |
| `docs/20-phase2-staleness-prompt-refinement.md` | Staleness detection, prompt versioning, the evaluation harness — and the honest boundary: what accuracy could not be measured here, and why |
| `docs/21-phase2-performance-baseline.md` | The T0–T12 timing framework, six optimisations, the WASM size target it misses and why, and three of six budgets left unmeasured |
| `docs/22-phase2-security-hardening.md` | App Check Enterprise (and the 0.3 threshold that is a console setting, not code), the rules mutation matrix, the fail-closed rate limiter, input caps as refusals, and §7: what this phase does **not** protect against |
| `docs/18-phase2-hardening.md` | Phase 2: the error taxonomy, nine diff formats, Nano's five failures, hardened Firestore rules with mutation testing, measured performance — and what is still not guaranteed |
| `scripts/rust-env.sh` | Rust toolchain environment; source before `build:wasm` |

## License

Apache 2.0 — see [LICENSE](LICENSE).
