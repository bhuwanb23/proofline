# 04 — Proofline Master Plan: Zero to Scale

> **Status:** Author's source document. Reproduced faithfully — content unchanged, markdown
> formatting repaired only. This is the long-range product plan; it is **not** the hackathon
> build spec. For the submission-scoped architecture see `03-hybrid-routing.md`.

---

## THE NORTH STAR

> **Proofline becomes the standard layer of trust in developer communication — the tool every
> engineering team uses to close the gap between what developers say and what the code shows.**

Every phase moves toward that. Every decision is measured against it.

---

## PHASE MAP — THE BIG PICTURE

```
PHASE 0 → PHASE 1 → PHASE 2 → PHASE 3 → PHASE 4 → PHASE 5 → PHASE 6
Foundation   Hackathon   Hardening   Beta      PMF       Scale     Impact
  3 days       3 days      2 weeks   2 months  6 months  1 year    Beyond
```

---

# PHASE 0 — FOUNDATION

### *"Get the ground right before you build on it"*

**Duration:** Day 1 (3–4 hours before coding starts)

### 0.1 — Repository & Monorepo Setup

- Initialize Git repository with proper structure
- Configure Turborepo with pnpm workspaces
- Set up all package boundaries: `web`, `evidence-parser`, `firebase-layer`, `shared-types`, `functions`
- Configure Biome for linting and formatting
- Set up GitHub Actions CI pipeline skeleton
- Add Apache 2.0 LICENSE — visible in GitHub About section (hackathon requirement)

### 0.2 — Firebase Project Initialization

- Create Firebase project
- Enable: Firebase AI Logic, Firestore, Authentication, App Check, Remote Config, Hosting, Cloud Functions
- Configure App Check with debug token for hackathon submission
- Set up Firebase environments: `development` and `production`
- Deploy empty Firestore indexes and security rules skeleton
- Configure Remote Config with default values for both keys

### 0.3 — Rust/WASM Toolchain

- Install Rust toolchain (`rustup`), `wasm-pack`, `wasm-bindgen`
- Verify WASM compilation pipeline works end-to-end
- Confirm Vite WASM import works in browser
- Set up Turborepo pipeline so WASM builds before the frontend

### 0.4 — Architecture Decisions Locked

- Confirm all tech stack choices (already done — previous message)
- Confirm all Firestore schema (already done)
- Confirm all prompts (already done)
- Confirm all Firebase product usage (already done)
- No new decisions in Phase 0 — only setup

---

# PHASE 1 — HACKATHON MVP

### *"One flow, perfectly executed"*

**Duration:** Days 1–3 (deadline: Nov 30, 2026, 2PM PST)

**Goal:** A working, deployed, demo-able web app that executes the complete user flow end-to-end.
No bugs in the happy path. The demo video tells a coherent story.

### 1.1 — Firebase AI Logic Integration

- Initialize both models: `PREFER_ON_DEVICE` for extraction, `ONLY_IN_CLOUD` for classification
- Wire Stage 1 prompt (on-device extraction + abstraction)
- Wire Stage 2 prompt (cloud classification)
- Implement `initializeDeviceModel` with download progress UI
- Implement `inferenceSource` capture from every response
- Implement Zod validation at both AI boundaries
- Implement structured output with `Schema` helpers on both tiers

### 1.2 — Rust WASM Evidence Parser

- Implement unified diff parser (file count, insertions, deletions, file paths, module names)
- Implement test output parser (Jest, Pytest, Go test, Mocha, generic PASS/FAIL)
- Implement diff truncation logic for on-device context window limit
- Implement escalation decision when diff exceeds safe threshold
- Compile to WASM, integrate with Vite, verify in browser

### 1.3 — Core User Interface

- Handoff input screen (three paste areas: handoff text, git diff, test output)
- Loading states for each layer (on-device initialization, extraction, classification)
- Claim list with verdict badge (🟢 SUPPORTED / 🔴 CONTRADICTORY / 🟡 UNSUPPORTED / 🔵 STALE / ⚪ UNKNOWN)
- Inference source badge per claim (🟢 On-Device / ☁️ Cloud)
- Evidence drawer (click claim → see abstracted evidence + deterministic counts that justified verdict)
- Human override (click verdict → select correction → save)
- Markdown export of corrected handoff

### 1.4 — Firebase Services Wiring

- Firestore: write handoffs, claims, evidence records, verdicts, human overrides, exports
- Authentication: Google sign-in, session persistence
- App Check: debug token initialized before any AI calls
- Remote Config: fetch both keys on app load, apply to extraction + escalation logic
- Cloud Functions: `onHandoffCreated`, `onAllClaimsClassified`, `generateExport`

### 1.5 — Deployment & Submission

- Deploy to Firebase Hosting (live URL)
- Verify Firebase AI Logic is imported and called at runtime (not just in README)
- Record ≤3 minute YouTube demo video
- Write Devpost submission text
- Final repo cleanup — confirm open-source license visible in GitHub About section
- Submit on Devpost before deadline

---

# PHASE 2 — HARDENING

### *"Make it real, not just demo-able"*

**Duration:** 2 weeks post-hackathon

**Goal:** The app works reliably for real developers using real repos, not just the curated demo
scenario.

### 2.1 — Error Handling & Edge Cases

- Handle all Gemini Nano unavailability scenarios gracefully
- Handle malformed diff input (non-unified format, binary files, large repos)
- Handle malformed test output (unknown test runner format, CI-specific output)
- Handle AI response validation failures (Zod parse errors) with user-facing messages
- Handle Firestore offline/connectivity issues
- Handle App Check failures in production

### 2.2 — Evidence Parser Expansion (Rust)

- Add support for more test output formats: JUnit XML, GitHub Actions summary, CircleCI output
- Add diff parser support for: renamed files, binary files, submodule changes
- Add timestamp extraction from git diff headers
- Add staleness detection (compare claim timestamp vs. last commit timestamp)

### 2.3 — Prompt Refinement

- Run extraction prompt against 20+ real handoffs from different dev teams
- Identify failure modes: false claim extractions, missed claims, wrong `claimType`
- Iterate prompt via Remote Config `claim_extraction_prompt_version` without redeployment
- Run classification prompt against real claim+evidence pairs
- Measure verdict accuracy against human ground truth
- Document prompt versions and their performance

### 2.4 — Performance Baseline

- Measure end-to-end latency: paste → first verdict badge appears
- Identify bottlenecks (WASM init, model download, Firestore write, cloud call)
- Optimize WASM binary size (`opt-level = "z"`, `wasm-opt`)
- Implement claim-level parallelism (all cloud classification calls in parallel, not sequential)

### 2.5 — Security Hardening

- Switch App Check from debug token to reCAPTCHA Enterprise
- Audit Firestore security rules against all read/write paths
- Verify human override rules correctly restrict field writes
- Implement rate limiting on Cloud Functions

### 2.6 — Testing Infrastructure

- Unit tests for Rust WASM parser (all supported diff/test formats)
- Unit tests for Zod schema validators
- Integration tests for Firebase layer (using Firebase Local Emulator Suite)
- E2E tests for the complete user flow (Playwright)
- CI runs all tests on every push

---

# PHASE 3 — BETA

### *"Get it in front of real teams, learn what breaks"*

**Duration:** 2 months

**Goal:** 50 engineering teams actively using Proofline in their real workflow. Clear signal on
what matters, what doesn't, and what the product needs to become.

### 3.1 — Beta Recruitment

- Target: Teams with 3–15 developers doing regular PR reviews and handoffs
- Channels: Developer communities (Dev.to, Hacker News, Reddit r/programming, r/devops), direct outreach
- Offer: Free access, direct line to founders, influence on roadmap
- Goal: 50 teams, minimum 5 active users per team

### 3.2 — Onboarding Flow

- In-app onboarding (guided first handoff verification)
- Sample handoff + diff + test output pre-loaded for new users
- Onboarding video (90 seconds, screen recording)
- Documentation: what a "good" handoff looks like vs. what Proofline catches

### 3.3 — Feedback Infrastructure

- In-app feedback button on every verdict (👍/👎 per classification)
- Weekly user interview rotation (3 teams/week)
- Usage analytics (Firebase Analytics): which claims get verified most, which verdicts get
  overridden most, where users drop off
- Accuracy tracking: percentage of AI verdicts that get human-overridden (this is your quality metric)

### 3.4 — Input Source Expansion

- GitHub PR description import (paste GitHub PR URL → auto-fetch PR body via GitHub API)
- GitLab MR description import
- Linear/Jira ticket description import
- Slack message paste (not a bot — just a paste area)

### 3.5 — Multi-Format Evidence Support

- GitHub Actions CI output import
- CircleCI artifact import
- Raw coverage report import (Istanbul/NYC JSON format → coverage delta per claim)

### 3.6 — Beta Metrics & Decision Gate

- **Retention:** Are teams verifying handoffs more than once per week?
- **Accuracy:** Is AI verdict override rate <20%? (If >20%, prompt needs iteration)
- **Activation:** Do new users complete their first full verification?
- **NPS:** Would they recommend Proofline to another team?
- If all four are positive: proceed to Phase 4. If not: iterate on Phase 3.

---

# PHASE 4 — PRODUCT-MARKET FIT

### *"Find the repeatable motion that creates retained users"*

**Duration:** 6 months

**Goal:** A clear ICP (Ideal Customer Profile), a clear activation moment, and a clear retention
loop. Proofline is a habit, not a tool people try once.

### 4.1 — ICP Definition

- Identify which team profiles use Proofline most: size, tech stack, process maturity, remote vs. in-person
- Identify which handoff types generate the highest value: PR descriptions, sprint handoffs,
  incident post-mortems, onboarding docs
- Narrow the product and marketing to serve the clearest ICP, not everyone

### 4.2 — Retention Loop Engineering

- Identify the "aha moment" (when does a user first see a 🔴 CONTRADICTORY verdict on something
  they thought was correct?)
- Shorten the path to that moment in the onboarding
- Build weekly summary notifications (Firestore + Cloud Functions + email): "Last week your team
  verified 12 handoffs. 3 contradictions caught before they became bugs."
- Build verification history UI (see all handoffs verified by your team, verdict trends over time)

### 4.3 — Workflow Integration

- GitHub App (not a bot — a webhook that auto-fetches PR diff when you paste a PR link)
- VS Code extension (paste handoff from the editor, see verdicts in a side panel)
- These are integrations that deepen the existing workflow, not new products

### 4.4 — Accuracy Improvement

- Fine-tune extraction and classification prompts using accumulated override data
- Build a feedback loop: human overrides feed back into prompt evaluation
- Implement confidence-based escalation (Remote Config `cloud_escalation_min_confidence` becomes a
  live tuning knob based on observed accuracy per claim type)

### 4.5 — Platform Expansion

- Android app (Gemini Nano 4 — same Layer 1 architecture, same Firebase layer)
- iOS app (Apple Foundation Models — same Layer 1 architecture, same Firebase layer)
- These are Phase 4 because: same architecture, proven product, real users to serve

### 4.6 — PMF Measurement

- **Sean Ellis test:** >40% of users say they'd be "very disappointed" if Proofline went away
- **Weekly active retention:** >60% of activated users verify at least one handoff per week
- **Organic growth:** >20% of new users came from word-of-mouth
- If all three: proceed to Phase 5

---

# PHASE 5 — SCALE

### *"Grow the thing that works without breaking it"*

**Duration:** 1 year

**Goal:** Proofline goes from hundreds of teams to thousands. Revenue is real. The team grows. The
infrastructure holds.

### 5.1 — Monetization

- **Free tier:** 10 handoff verifications/month, single user, community support
- **Team tier ($29/month):** Unlimited verifications, up to 15 users, verification history, team analytics
- **Pro tier ($99/month):** Unlimited users, GitHub App integration, VS Code extension, priority
  support, custom prompt configuration via Remote Config
- **Enterprise:** Custom pricing, SSO, on-premise Rust parser deployment, dedicated support,
  compliance reports
- Pricing based on beta user willingness-to-pay data, not guessed

### 5.2 — Infrastructure Scale

- Firestore capacity planning (indexes, read/write costs at scale)
- Cloud Functions cold start optimization (minimum instances for Pro/Enterprise tiers)
- WASM binary CDN caching (Firebase Hosting edge caching for `.wasm` file)
- Firebase AI Logic usage monitoring and cost tracking per tier

### 5.3 — Team Scale

- Engineering: 2 more engineers (backend/Firebase specialist, frontend/UX)
- Growth: 1 growth engineer (activation funnel, retention loops)
- Design: 1 product designer (the UI needs to evolve past hackathon-quality)
- Support: 1 developer advocate (documentation, community, integrations)

### 5.4 — Accuracy at Scale

- Build internal evaluation dataset from accumulated human override data
- Run nightly automated accuracy evaluation against dataset after any prompt change
- Publish accuracy metrics publicly (this is a trust product — transparency is the brand)

### 5.5 — Ecosystem

- Public API for handoff verification (POST a handoff + evidence, GET verdicts) — enables
  third-party integrations
- Webhook support (verify → trigger a Slack/email notification)
- Zapier/Make integration
- Developer documentation site (separate from the app)

### 5.6 — Compliance & Enterprise Readiness

- SOC 2 Type II audit (required for enterprise sales)
- GDPR compliance (data residency options, right to deletion)
- On-premise option: Rust WASM parser runs locally by definition — advertise this for air-gapped
  environments
- SSO via SAML/OIDC (Firebase Auth supports this via custom providers)

---

# PHASE 6 — IMPACT

### *"The standard layer of trust in developer communication"*

**Duration:** Beyond year 1

**Goal:** Proofline is not a tool teams choose. It's what professional software development looks
like.

### 6.1 — The Standard Handoff Format

- Publish an open specification for machine-readable developer handoffs
- Proofline is the reference implementation
- Contribute to developer workflow standards bodies (OpenSSF, CNCF working groups)
- Position Proofline as the tool that *defines* what a verifiable handoff looks like — the way
  ESLint defined what a linted codebase looks like

### 6.2 — The Trust Layer for AI-Assisted Development

- As AI coding agents become standard, the volume of "AI says it's done" claims explodes
- Proofline is the independent verification layer that sits between AI agent output and human acceptance
- Partner with AI coding tool vendors (GitHub Copilot, Cursor, Devin) to integrate Proofline as a
  standard verification step
- The zero-LLM tools (handoff-verify, confab-framework) handle agent transcripts; Proofline handles
  the human-readable output those agents produce — this is the complementary position, not competitive

### 6.3 — Research & Publication

- Publish accuracy data and methodology (what makes a "contradictory" verdict correct?)
- Publish the "truth gap" study (quantify how often developer handoffs contain inaccurate claims,
  using anonymized aggregate data)
- Academic partnerships for research on human-AI trust in software development
- This establishes Proofline as a thought leader, not just a tool

### 6.4 — Open Source Core

- Open-source the Rust evidence parser (not the product — just the parsing engine)
- This creates ecosystem adoption, community contributions, and trust
- Enterprise tier is still closed-source (the AI layer, the Firebase integration, the UI)
- The open-source parser becoming a standard means Proofline's standard becomes the standard

### 6.5 — The Long-Term Vision

- Proofline is running in the background of every PR, every standup, every handoff — not as a tool
  you go to, but as an invisible layer of verification embedded in the tools you already use
- The truth gap closes — not because developers become more honest, but because the infrastructure
  makes verification automatic
- Trust between developers becomes a measured, observable property — not an assumption

---

## PHASE TIMELINE — FULL PICTURE

```
NOW          2 WEEKS       2 MONTHS      8 MONTHS      1.5 YEARS     BEYOND
  │             │              │              │              │            │
  ▼             ▼              ▼              ▼              ▼            ▼
PHASE 0+1    PHASE 2       PHASE 3        PHASE 4        PHASE 5      PHASE 6
Foundation   Hardening      Beta           PMF            Scale        Impact
+Hackathon

Ship it.    Make it real.  50 teams.    PMF signal.    Thousands    The standard.
Win prize.  Fix what       Learn what   Clear ICP.     of teams.    Embedded
            breaks.        matters.     Retention      Real         everywhere.
                                        loop.          revenue.
```

---

## THE THREE PRINCIPLES THAT GOVERN EVERY PHASE

**1. Privacy is upstream of the AI, not downstream.**
Every product decision, every new feature, every new platform — the trust boundary (on-device for
private code context) comes first. This is not a feature. It is the architecture's ideology.

**2. AI never invents evidence.**
In every phase, the deterministic layer grows more capable before the AI layer does. More evidence
sources, more formats, more accuracy — always deterministic first.

**3. One thing, perfectly, before the next thing.**
Phase 1 is one complete flow. Phase 2 makes it reliable. Phase 3 learns from real users. Never
skip a phase. Never expand surface area before the existing surface is solid.

---

## WHAT WE DEEP-DIVE NEXT

Each phase above has sub-phases. When you're ready to work on each one, we go deep:

| Ready to work on | We deep-dive |
|---|---|
| Phase 0+1 | Full project scaffold, component architecture, demo video script, submission text |
| Phase 2 | Error handling matrix, prompt iteration framework, testing strategy, security audit |
| Phase 3 | Beta recruitment playbook, onboarding flow design, feedback infrastructure, integration specs |
| Phase 4 | ICP definition framework, retention loop mechanics, platform expansion architecture |
| Phase 5 | Pricing model validation, infrastructure scaling plan, team hiring plan |
| Phase 6 | Open source strategy, partnership approach, research publication plan |

---

**Master plan: COMPLETE.**

**Every phase defined. Every sub-phase named. Every principle locked.**

---
---

## Editor's note — *not part of the plan, added by the assistant*

Kept separate so the source document above stays verbatim. Phase 0/1 has six items that collide
with facts verified on 2026-11-27 (`docs/00-verified-facts.md`) and the review in
`docs/01-stack-review.md`. Flagging only; no changes made:

| § | Item as written | Conflict |
|---|---|---|
| 0.1, 0.3 | Turborepo + pnpm workspaces | Cut in `01` §1.2 — caching wins seconds at 5 packages; coordination cost across agents is higher |
| 0.2, 1.4 | Enable Cloud Functions; `onHandoffCreated`, `onAllClaimsClassified`, `generateExport` | Cloud Functions **cannot deploy on Spark** — needs Blaze + billing, against a "no purchase necessary" contest. Cut in `01` §1.1 |
| 0.2, 1.4 | "App Check with debug token for hackathon submission" | Debug tokens are **per browser instance** — a judge's browser gets a different token and 401s. Hosted build needs reCAPTCHA v3 (`01` §5.3) |
| 1.2 | Rust WASM parser as Phase 1 deliverable | Gated to last in `01` §6 per your instruction; TS reference implementation first |
| 2.1 | "Handle AI response validation failures (Zod parse errors)" | Real guardrail is **citation validation**, not Zod — schema-valid output can still assert an unsupported verdict (`01` §3.3) |
| 2.5 | "Switch App Check from debug to reCAPTCHA Enterprise" | Must be **before** the hosted demo is shared with judges, not a post-hackathon hardening item |

Two items are *strengthened*, not contradicted, by `02-strategy.md` and should stay on the Phase 1
list as written: `inferenceSource` capture per claim (1.1) and deterministic-count overwrite of
model output (1.2).
