# Verified Facts — #BuildHybridAI 2026

Every claim in this file was verified against the official source on **2026-11-27**.
Anything not in this file is an opinion. Treat this file as the project's ground truth;
if a plan contradicts it, the plan is wrong.

---

## 1. The contest

| Fact | Value | Source |
|---|---|---|
| Submission window | **Nov 11, 2026 1:30 PM PT → Nov 30, 2026 2:00 PM PT** | Official Rules §4 |
| Deadline in IST | **Dec 1, 2026, 3:30 AM IST** (Nov 30 14:00 PT = Nov 30 22:00 UTC = Dec 1 03:30 IST) | derived |
| Time remaining at today (Nov 27) | **~3 days** | — |
| Late submissions / edits | **Not permitted.** Repo commits after deadline not evaluated | FAQ |
| Judging | **Dec 10–16, 2026** | Rules |
| Winners | **on/around Dec 21, 2026, 12:00 PM PT** | Rules |
| Total prize pool | **$30,000** | Overview |
| Grand Prize | **$10,000** + interview + featured blog post + social mention | Overview |
| 1st Runner-Up | $7,000 | Overview |
| 2nd Runner-Up | $4,000 | Overview |
| Best Web/Chrome / Android / iOS | **$3,000 each** | Overview |
| Prize stacking | A project can win the Grand Prize **and** at most one "Best of" prize | FAQ |

**Implication:** a strong Web/Chrome app has a realistic floor of $3,000 and upside of $13,000.
Multi-platform raises Grand Prize odds but is not required. See `docs/02-strategy.md`.

---

## 2. Judging — exactly how you are scored

Stage 1 is a **pass/fail requirements check**. Stage 2 scores eligible projects **1–5** on four
**equally weighted** criteria. Ties break in this order.

| # | Criterion | Exact wording from the rules |
|---|---|---|
| 1 | **Technological Implementation** | "How well is the project built, and **how effectively does it use Firebase AI Logic hybrid inference** as part of the solution?" |
| 2 | **Design** | "Does the project deliver a **complete, coherent product experience**, not just a technical proof of concept?" |
| 3 | **Potential Impact** | "Does the project make a **credible, specific case** for solving a real problem for a real audience, and does the solution address it based on what's demonstrated?" |
| 4 | **Quality of the Idea** | "Is this a **creative, non-obvious** use of Firebase AI Logic, and does the team show **genuine understanding of the problem space**?" |

**Three derived rules that should govern every decision:**

1. **Criterion 1 is about hybrid inference specifically**, not general build quality. Every hour
   spent on tooling instead of visible tier-routing is an hour off the highest-weighted axis.
2. **The video may be all a judge sees.** FAQ: *"Judges aren't required to test and may judge on
   your description, images and video alone."* Design must be legible in film.
3. **Judging "may use expert panels and AI-assisted analysis."** Do not ship unverifiable
   superlatives ("10-30x faster", "no tool exists"). They are cheap to check and expensive to get
   caught on.

---

## 3. Submission requirements — the pass/fail checklist

| Requirement | Detail | Status |
|---|---|---|
| Public repo | **GitHub or GitLab**, public | ☐ |
| Open-source license | **Detectable and visible in the repo's About section.** Apache preferred; any OSS license OK | ☐ |
| Firebase AI Logic **at runtime** | "imported and actually called (a library import, an app/backend entry point, or a loaded agent/flow/MCP config), **not just named in the README**" | ☐ |
| App Check | **Required.** Debug tokens accepted for submission | ☐ |
| Demo video | **≤3 minutes**, uploaded **publicly to YouTube**, link on the submission form. Only the first 3 min evaluated. English or English subtitles. **Must show the project functioning on the platform built for** | ☐ |
| Video opens correctly | Per Firebase's Cynthia Jiang: first 30s should show who it's for, the problem, and how Firebase AI Logic makes it work | ☐ |
| Text description | Must cover: **how you used Firebase AI Logic**, features/functionality, and **value proposition** | ☐ |
| Hosted URL | **Strongly encouraged, not required.** If login needed, put credentials in testing instructions | ☐ |
| Platform selection | Must select at least one platform; submissions are associated with it | ☐ |
| Existing-app disclosure | If the app existed before Nov 11: **summary of what you built during the submission period** | ☐ |
| English | App must support English; all submission materials in English | ☐ |
| Free of charge | Project must be available free of charge | ☐ |

**Never commit:** App Check debug tokens, service-account keys, `.env` files, real API keys, PII.

---

## 4. Platforms — what "on-device" actually means

| Platform | On-device model | Requirements |
|---|---|---|
| **Web (Chrome)** | Gemini Nano 4 via **Chrome Prompt API** | **Chrome Desktop ≥ 139**; flag **"Gemma 4 for Built-in AI"** enabled in `chrome://flags`; model downloaded |
| Android | Gemini Nano 4 | Pixel 10/11, Galaxy S26+, Z Fold8/Flip8 and similar |
| iOS | **Apple Foundation Models** | — |

- Chrome fires the wrong flag name in several older docs; the **hackathon FAQ says: search
  `chrome://flags` for "Gemma 4 for Built-in AI"**. Use that.
- **Gemini Nano is not available on iPhone.** iOS uses Apple Foundation Models instead.
- On-device is **single-turn text generation only** — **no multi-turn chat**. (Chat may fall back
  to cloud, but `ONLY_ON_DEVICE` throws.)
- On-device **cannot** do: image gen, non-JPEG/PNG inputs, audio/video/PDF, files-by-URL, tools
  (function calling, code execution, grounding).
- **AI monitoring** in the Firebase console shows **nothing** for on-device inference.

---

## 5. The SDK surface — verified against `firebase@13.4.0`

I installed the package and inspected its type definitions. These are the real exports; anything
not listed here does not exist in this version.

### 5.1 Inference modes (exact string values)

```ts
InferenceMode = {
  PREFER_ON_DEVICE: "prefer_on_device",  // on-device if present, else cloud
  ONLY_ON_DEVICE:   "only_on_device",    // throws if no on-device model
  ONLY_IN_CLOUD:    "only_in_cloud",     // throws if cloud unavailable
  PREFER_IN_CLOUD:  "prefer_in_cloud",   // cloud if present, else on-device
}
InferenceSource = { ON_DEVICE: "on_device", IN_CLOUD: "in_cloud" }
```

### 5.2 Reading where inference actually ran

```ts
const result = await model.generateContent(prompt);
result.response.inferenceSource;   // "on_device" | "in_cloud"  ← the badge source
```

Available since **JS SDK v12.5.0**. This is the only honest way to label a claim's tier — do not
infer it from `mode`, because `PREFER_*` may have fallen back.

### 5.3 Hybrid model construction

```ts
const model = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  onDeviceParams: { createOptions: {...}, promptOptions: {...} },
  inCloudParams:  { model: "gemini-…", generationConfig: {...} },
});
```

Types: `HybridParams { mode, onDeviceParams?, inCloudParams? }`,
`OnDeviceParams { createOptions?: LanguageModelCreateOptions, promptOptions?: LanguageModelPromptOptions }`.

### 5.4 Structured output — must be configured **twice** for hybrid

```ts
onDeviceParams: { promptOptions: { responseConstraint: jsonSchema } }        // on-device
inCloudParams:  { generationConfig: { responseMimeType: "application/json",  // cloud
                                      responseSchema: jsonSchema } }
```

`Schema` helper methods exist (`Schema.object`, `Schema.array`, `Schema.string`,
`Schema.number`, `Schema.enumString`, …) and a plain JSON Schema also works. **Configure both** or
one tier returns prose.

### 5.5 On-device init — user gesture required

```ts
model.initializeDeviceModel((progress) => { /* 0..1 */ });
```

Must be called **after a user interaction (click)** and **before any `generateContent`**. Your
app therefore needs a real button in the flow — this is a product constraint, not a bug.

### 5.6 Default cloud model

**`gemini-3.5-flash-lite`** is the default cloud-hosted model and the fallback for
`PREFER_ON_DEVICE` (since JS SDK **v13.0.0**). Override with `inCloudParams.model`. Pin explicit
model IDs; prefer Remote Config over a hardcoded literal.

### 5.7 Verified exports (sampled)

`getAI`, `getGenerativeModel`, `GoogleAIBackend`, `InferenceMode`, `InferenceSource`, `Schema`,
`AIError`, `AIErrorCode`, `ThinkingLevel`, `HarmCategory`… — full list in the appendix below.

### 5.8 Not supported in hybrid mode

Gemini Live API · **server prompt templates** · **`countTokens`** (counts differ between tiers,
so there is no intuitive fallback — **budget context in characters, not tokens**).

---

## 6. App Check — the part that breaks hosted demos

- Firebase **automatically enforced App Check for AI Logic on Nov 2, 2026** in all projects.
- Debug token workflow: set `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` → read the printed token
  from DevTools → register it under **Security → App Check → Apps → Manage debug tokens**.
- ⚠️ **The debug token is per browser instance.** An unregistered token is rejected. A judge
  opening your hosted URL in their own browser will have a *different* token → **401s**.
- ⇒ **localhost = debug provider; hosted demo = reCAPTCHA v3/Enterprise site key.**
- Docs: never commit a debug token; never ship it in production builds.
- Replay protection is available (one-time tokens) but optional.

---

## 7. Prior art — correct the pitch

Real, existing claim-verification tooling (verified by search, 2026-11-27):

| Project | Capability | Location |
|---|---|---|
| **ctxproof** | `check-claims` verifies draft PR descriptions against repo paths, AST symbols, fresh test receipts | GitHub `Cukkoo12/ctxproof` |
| **harnessie-verify-action** | "Claim-by-claim verification of pull requests, as a merge gate" — PR body treated as claims to test | GitHub `snapsynapse/harnessie-verify-action` (Apache-2.0) |
| **pr-evidence-check** | Marks PR phrases verified / contradicted / unverified against CI evidence | GitHub `tupils1/pr-evidence-check` |
| **Claim Verification skill** | CONFIRMED / REFUTED / PARTIAL / UNVERIFIABLE against repo + CI + hosting | Claude Code skill |

**Common shape of all four:** CI-side, repo-connected, cloud-model-driven.

**Therefore do NOT claim** "no existing tool does semantic verification of human-written developer
prose" or "no confirmed competitor in this space." Both are false and checkable.

**DO claim** (true, specific, defensible): *existing claim-verifiers are CI-side and cloud-only —
they assume the repository and the model can be connected. None can run part of the job on-device,
because none were designed for an environment where the code cannot leave the machine. Proofline
is the private-by-architecture version of a problem the market has already validated.*

---

## 8. Compliance & eligibility

- Resident of **India** → **eligible** (excluded: Brazil, Italy, Quebec, Crimea, Cuba, Iran, Syria,
  North Korea, Sudan, Belarus, Russia, OFAC-sanctioned).
- Must be **above the age of majority** where you live. No minors, no parental-consent path.
- **Google/Devpost employees and government-agency employees are ineligible**, including family
  and household members. If anyone on the team works for a government agency, they cannot be a
  listed entrant.
- Entering on behalf of an employer requires the employer's knowledge and consent.
- Max one Google Quota account per entrant per project per sprint; 3 sprints total; final request
  window was **Wed Nov 25** (accounts sent Fri Nov 27) — **this has passed; do not plan on it.**
- **Quota is only needed for billing-required models** (image generation, TTS). Text inference is
  free within limits, so Proofline does not need it.

---

## Appendix — full verified export list (`firebase@13.4.0`, `firebase/ai`)

```
AIError, AIErrorCode, AIModel, AgentPlatformBackend, AnyOfSchema, ArraySchema,
Backend, BackendType, BlockReason, BooleanSchema, FinishReason, FunctionCallingMode,
GenerativeModel, GoogleAIBackend, HarmBlockMethod, HarmBlockThreshold, HarmCategory,
HarmProbability, HarmSeverity, ImageConfigAspectRatio, ImageConfigImageSize,
InferenceMode, InferenceSource, IntegerSchema, Language, LiveGenerativeModel,
LiveResponseType, LiveSession, Modality, NumberSchema, ObjectSchema, Outcome,
POSSIBLE_ROLES, ResponseModality, Schema, SchemaType, StringSchema,
TemplateGenerativeModel, ThinkingLevel, URLRetrievalStatus, getAI, getGenerativeModel,
getLiveGenerativeModel, getTemplateGenerativeModel, startAudioConversation
```

Sources: hackathon overview, rules, FAQ, and resources pages on
`firebasehybridaihackathon.devpost.com`; `firebase.google.com/docs/ai-logic/{hybrid,models,app-check}`;
`firebase.google.com/docs/app-check/web/debug-provider`; and direct inspection of
`@firebase/ai@13.4.0` type definitions.
