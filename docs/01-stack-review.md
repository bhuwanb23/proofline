# Stack Review — Proofline / #BuildHybridAI 2026

**Reviewed:** 2026-11-27 · **Verdict: ~80% right, 2 items unaffordable, 5 factual errors, 1 serious omission.**

The *discipline* in this document is correct and I want to say that plainly: "justify every
choice, no decoration, don't add Go for show" is the right instinct and most teams don't have it.
The problem is that the same discipline hasn't been applied to the claims themselves. Several
justifications are unfalsifiable marketing ("10-30x faster"), two choices add real cost you can't
pay, and the document has almost nothing to say about the thing judges actually score.

I'm going to be blunt because you have 3 days and a wrong assumption in hour 1 costs you the
weekend.

---

## 0. The one thing to fix first: this is a stack doc for a generic React app

Re-read the judging criterion:

> **Technological Implementation:** How well is the project built, and **how effectively does it
> use Firebase AI Logic hybrid inference** as part of the solution?

Four equally weighted criteria. "Technological Implementation" is explicitly about *hybrid
inference usage*, not build sophistication. Now search your stack document for the words
`inferenceSource`, `PREFER_ON_DEVICE`, `responseConstraint`, or `onDeviceParams`.

**They don't appear.** The doc spends ~4,000 words on monorepo layout, linters, and state
management, and zero on the routing mechanic that is the entire scoring axis. A judge reading
your repo will see an excellent generic app with Firebase bolted to the side — which is exactly
the failure mode you correctly identified in your own first analysis, still present in the
"locked" stack.

Rust in the repo does not fix that. Nothing in this stack document fixes that. It gets fixed by
the architecture in `docs/03-hybrid-routing.md` (next doc I write), which should be the highest
priority artifact in the project, above any code.

---

## 1. Two things you cannot afford — remove them

### 1.1 Cloud Functions — **cut entirely**

| Reality | Consequence |
|---|---|
| Cloud Functions **cannot deploy on the Spark plan**. It requires **Blaze** (pay-as-you-go), which requires **billing enabled / a credit card.** | The hackathon says "NO PURCHASE NECESSARY TO ENTER OR WIN" and "All required tools ... can be used at no cost through the free tier." |
| All three proposed functions (`onHandoffCreated`, `onAllClaimsClassified`, `generateExport`) do work a **web SPA can do client-side** in ~40 lines. | Zero user-facing benefit. |
| Your own design has **zero server-side requirement** — no secrets, no payment, no email, no third-party API keys. | The one legitimate reason for Functions doesn't exist. |
| Every agent you point at Functions adds a deploy target, an emulator, an Admin SDK, IAM roles, and a build image (~$0.03 each). | Cost + risk for no benefit. |

**Replace with:** a client-side `deriveHandoffStatus(claims)` selector and a
`renderCorrectedMarkdown(handoff)` pure function, both unit-tested in Vitest. They're
deterministic, testable, instant, and free. If a judge asks "why no backend?", the answer is
excellent: *"the product has no server-side requirement — the AI is client-side by design via
Firebase AI Logic, and the evidence parser is deterministic client code. Adding a backend would
be architecture theatre."*

Also note: the `generateExport` callable would be **exactly the kind of thing that looks like you
routed AI around Firebase**. You're not, but don't create surfaces that invite the question.

### 1.2 Turborepo — **cut; keep pnpm workspaces**

Turborepo's value is **task caching** across many packages on repeat builds. You will have ~5
packages and build each roughly 40 times over 3 days. The caching win is seconds. The cost is a
`turbo.json` schema that every one of your agents must get right, plus pipeline dependency
declarations, plus a second tool that can fail independently.

At this size, **`pnpm-workspace.yaml` + root scripts is strictly better.** You keep the
monorepo-shaped repo (which is what earns the "well-organized" impression) without the
orchestration layer.

> If Rust/WASM slips in and you keep it, the only pipeline you need is one line in the root
> `build` script: `pnpm --filter parser build && pnpm --filter web build`. That's it. That is what
> Turborepo would have been doing.

---

## 2. Five factual errors — these are cheap to fix and expensive to leave

### 2.1 ❌ The Chrome flag name is wrong

Your earlier doc says:

```
chrome://flags/#prompt-api-for-gemini-nano-multimodal-input
```

The hackathon FAQ says:

> In `chrome://flags`, search for **"Gemma 4 for Built-in AI"** and enable it.

And the minimum is **Chrome 139+ on Desktop**. This matters more than any stack choice: if the
demo machine isn't configured, **you cannot film the on-device half of your product**, and the
entire submission collapses into "a cloud app." Put this on a physical checklist and verify it
on the actual recording machine *tonight*, not on deadline day. See §5.1.

Also from the docs: on-device inference is **single-turn text only, no multi-turn chat**, and
**`countTokens` is unreliable** (counts differ between tiers, so the SDK won't give you a
meaningful number). Design around it: no chat UI, and budget context by **characters**, not
tokens. Your truncation logic already does this — good — but state it as a deliberate response
to a documented limitation. That reads as competence.

### 2.2 ❌ The default cloud model has changed — don't hardcode a guess

As of **JS SDK v13.0.0** the default cloud-hosted fallback is **`gemini-3.5-flash-lite`**.
Separately, the docs warn that from **December 1, 2026** requests to general-use Gemini 2.5
Flash/Pro get **auto-rerouted to newer models, which may cause breaking changes** — that is *one
day after your deadline*, but it means any tutorial or agent output referencing `gemini-2.5-*`
is now stale. Pin explicit model IDs and put them in **Remote Config** so you can change them
without redeploying (this is also your Remote Config justification — see §4.3).

### 2.3 ❌ `framer-motion` is now `motion`

The package was renamed. On React 19 the old name produces peer-dependency friction. If you keep
the animation, import from `motion/react`. See §3.4 for whether you should keep it at all.

### 2.4 ❌ The Rust performance claim is unsupported and will not survive a skeptical judge

> "Rust WASM parses the same diff 10-30x faster with zero GC pauses."

Three problems:

1. **`wasm-bindgen` string marshalling is not free.** Passing a `&str` in copies the bytes across
   the JS↔WASM boundary and validates UTF-8; you do it again on the way out with `JsValue`. For a
   500 KB diff that's a real copy each way.
2. **The `regex` crate is linear-time by design** and cannot use the lookaround/backtracking
   features V8's engine can. That's a *safety* property, not a speed one.
3. **Parsing a diff is a single pass of `startsWith` checks over lines.** This is not a
   bottleneck, and V8 is extremely good at it. A realistic result is ~1-2x, not 10-30x.

A judge who knows systems, or an "AI-assisted analysis" pass that flags unsupported performance
claims, will read "10-30x" as a bluff — and it will contaminate the credibility of your *true*
claims (which are strong). **Never ship a number you haven't measured.** If you keep Rust, either
benchmark it honestly and publish the methodology, or delete the number entirely.

Also: *"the parser can't panic on bad input"* is false as stated. A Rust panic in WASM traps and
**aborts the module instance** — you must handle that. Rust buys you *no undefined behaviour and
no GC*, which is real; it does not buy you "cannot fail."

### 2.5 ❌ **The "no existing tool does this" claim in your idea doc is false — and this is the one that can actually cost you the prize**

I searched. There is real prior art in exactly this space:

| Project | What it does |
|---|---|
| **ctxproof** | `check-claims` — "Verifies draft PR descriptions or AI responses against live repo paths ... and fresh passing test receipts." |
| **harnessie-verify-action** | "**Claim-by-claim verification of pull requests**, as a merge gate... the PR body is treated as claims to test, never as evidence." Apache-2.0. |
| **pr-evidence-check** | Marks phrases in a PR as verified / contradicted / unverified against CI evidence. |
| **Claim Verification (Claude Code skill)** | Classifies status claims as CONFIRMED / REFUTED / PARTIAL / UNVERIFIABLE against repo, CI, and hosting metadata. |

Your locked doc asserts, in the section labelled *Quality of Idea*:

> "No existing tool does semantic verification of human-written developer prose. ... No confirmed
> hackathon competitor is in this space."

**That statement is checkably wrong.** If a judge or an AI-assisted screening pass searches, you
lose credibility on the one criterion where you were strongest. Do not let a false absolute into
the submission text.

**The fix makes your pitch stronger, not weaker.** What is actually true and unoccupied:

> Existing claim-verifiers are **CI-side, repo-connected, and cloud-only**: they need your
> repository, run in a pipeline, and send the diff to a hosted model. None of them will run
> **any** part of the job on-device, because none of them were built for an environment where
> the code can't leave the machine. Proofline is the first claim-verifier where **the
> privacy-sensitive half runs locally and the reasoning half runs in the cloud, in one flow** —
> which is only possible because hybrid inference exists.

Notice that this reframing does something valuable: it makes **on-device the differentiator**
rather than a privacy footnote. Prior art existing is fine — it proves the problem is real. "The
market exists and nobody has built the private version" is a *better* pitch than "nobody has
noticed this." Claim the niche precisely and you're unassailable.

---

## 3. Four architecture corrections

### 3.1 ⚠️ TanStack Query fights Firestore — use `onSnapshot`

React Query models **request → response → cache invalidation**. Firestore is a **live
subscription** model: you attach `onSnapshot` and receive pushes, with **built-in offline
persistence** already. Wrapping that in React Query means:

- you write a `queryFn` that resolves once, discarding Firestore's push semantics
- you maintain a second cache beside Firestore's own cache
- your agents spend hours on `queryKey` invalidation bugs that don't exist in the real model

**Use a 30-line `useSnapshot` hook** (or hydrate a Zustand store from `onSnapshot`). It's less
code, it's correct, and it exploits the platform instead of fighting it.

### 3.2 ⚠️ You have three state systems — keep one

Zustand **and** TanStack Query **and** Context API is three answers to one question. Pick
**Zustand** and stop. Zustand alone covers the whole product: ingest buffer, pipeline stage,
claim list, selected claim, routing ledger. (If you drop React Query per §3.1, this resolves
itself.)

### 3.3 ⚠️ Zod is good, but your *justification* is wrong — and it hides the real guardrail

The doc says:

> "If the AI returns garbage, Zod throws here — not in the UI. **THIS IS THE LINE THAT MATTERS.**"

Two corrections:

**(a) It's architecturally redundant, in a good way.** Firebase AI Logic has **native
schema-constrained structured output**, and your doc doesn't mention it. The correct pattern
configures *both* tiers:

```ts
// on-device: constrained at decode time
onDeviceParams:  { promptOptions: { responseConstraint: jsonSchema } }
// cloud: constrained by the API
inCloudParams:   { generationConfig: { responseMimeType: "application/json",
                                       responseSchema: jsonSchema } }
```

With that in place the model **structurally cannot** return a wrong-shaped object. Keep Zod
anyway — it's cheap, it type-narrows, and it defends against a schema/TS drift bug — but stop
describing it as the safeguard.

**(b) Crucially: schema validity is not truth.** A schema-valid object can still say
`"verdict": "SUPPORTED"` about a claim nothing supports. Zod does not catch that. Neither does
any type system. **The risk is not malformed structure — it's a well-formed lie about evidence.**

The guardrail that actually matters is that **the model may only cite evidence atoms that
exist**, and a deterministic checker rejects everything else:

```
atoms = buildEvidencePack(diff, tests)        // Layer 2 mints atoms, model cannot
 ↓
model returns { verdict, reasoning, citedAtomIds[] }
 ↓
validateCitations(citedAtomIds, atoms)        // deterministic — dangling ids are rejected
 ↓
if verdict ∈ {SUPPORTED, CONTRADICTED} and no valid citations → demote to UNSUPPORTED
```

That is a sentence a judge remembers: *"our model output is not trusted until a deterministic
checker has validated it against evidence the model never wrote."* It's also **true**, which
"10-30x faster" is not.

> I already wrote a working draft of exactly this (`validateCitations` + `applyGroundingRule` in
> `parked-code/deterministic/grounding.ts`). It's ~60 lines and it's the strongest technical
> artifact in the project. Read it before you let an agent rewrite the pipeline.

### 3.4 ⚠️ Motion: keep it, but know it's for the *video*, not the product

`Design` is a judging criterion and the demo video is where it's felt. A verdict badge that
slides in as evidence lands is genuinely better on camera than a static list. But:

- `motion` is a real dependency and a real agent rabbit hole ("why won't it animate in prod")
- **CSS keyframes do 90% of this in 15 lines** with zero dependencies

**Recommendation:** build it with CSS transitions first. Add `motion` only if there's slack on
day 3 *and* a specific moment in the video needs it.

---

## 4. What actually earns Technical Implementation points

Ranked by points-per-hour. This is the list to protect when scope slips.

| # | Item | Cost | Why it scores |
|---|---|---|---|
| **1** | **Surface `inferenceSource` per claim, per stage.** `result.response.inferenceSource` → `"on_device" \| "in_cloud"` → a badge on every claim and every pipeline step. | ~1h | **This is hybrid inference made visible.** Without it, a judge has no way to see that routing happened. It is the single highest-value UI element in the product. |
| **2** | **Two genuinely different tiers, deliberately chosen.** Extraction/abstraction on `PREFER_ON_DEVICE`; verdicts on `ONLY_IN_CLOUD`. Different modes, different params, different jobs. | ~2h | Direct answer to "does hybrid inference have to switch tiers mid-flow?" Two `getGenerativeModel` instances with different `mode` and different `*Params` is the literal mechanism. |
| **3** | **Schema-constrained structured output at both tiers** (§3.3a) | ~2h | Demonstrates you read the actual SDK surface, not a tutorial. Most submissions will miss `responseConstraint`. |
| **4** | **Deterministic overwrite**: model's counts are replaced by the JS/Rust parser's counts before judging. | ~2h | The "AI never invents evidence" thesis, made mechanical. |
| **5** | **Citation validation + auto-demote** (§3.3b) | ~1h | Shows you understand LLM failure modes. This is the "genuine understanding of the problem space" criterion, literally. |
| **6** | **Honest truncation**: on-device context isn't big enough → truncate **on file boundaries**, warn the user, record a `diff_truncated` atom, and let the verdict be *softened* rather than silently wrong. | ~2h | `Potential Impact` + `Quality of Idea`. Most teams will silently send whatever fits. Honesty about limits reads as engineering maturity. |
| **7** | **Remote Config doing two real jobs**: `claim_extraction_prompt_version` (ship a prompt fix without redeploy) + `judgement_model_id` (§2.2, survive model churn). | ~1h | Real usage, not a checkbox. Also protects you against Dec 1 rerouting. |
| **8** | **A "routing ledger" panel**: for one handoff, show which stage ran where and why. | ~2h | Makes the architecture *legible in a screenshot*. Judges may evaluate from the video alone — this is the frame that explains your idea with no narration. |

**Note what's absent:** React version, linter, animation library, monorepo tooling. None of them
appear in that table, because none of them move a judging criterion. They're hygiene, not score.
That's not an argument against good hygiene — it's an argument for spending hygiene hours *last*.

---

## 5. The omission that can lose the hackathon on its own

Your stack doc is 100% build-time and 0% **demo-day operations**. Three landmines:

### 5.1 The on-device demo must be proven on the recording machine tonight

On-device requires: Chrome **Desktop ≥139**, a specific flag, and a model download that may be
hundreds of MB. Any of these failing **on camera** means your product's central claim never
appears on video.

**Do this before any more planning:**

1. On the actual recording machine, open `chrome://flags`, search **"Gemma 4 for Built-in AI"**,
   enable, restart.
2. DevTools console: `await LanguageModel.availability()` → must return `available`,
   `downloading`, or `downloadable`. If `downloadable`, run `await LanguageModel.create()` now
   and let it finish.
3. Record a 20-second screen capture proving the badge says **On-Device**. Keep that clip. That
   clip is insurance against a flaky demo.

### 5.2 You must be able to force *both* paths on demand

If Nano is present, `PREFER_ON_DEVICE` never falls back — so your video would only ever show one
half of the hybrid story. **Ship a visible control** (a "simulate no local model" toggle,
legitimately framed as *demoing the fallback path*) that switches the extraction model to
`ONLY_IN_CLOUD` or `PREFER_IN_CLOUD`. Then one continuous take shows: on-device run → toggle →
cloud run → same verdicts, same UI, different badge. That 30-second sequence is the most
persuasive thing you can put in front of a judge. It's also honest — you're demonstrating a real
code path, not faking one.

### 5.3 App Check on the *hosted* URL is a trap — this one bites nearly everyone

The debug provider's `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` **generates a new token per
browser instance**, and an unregistered token is **rejected** once App Check is enforced (which
Firebase auto-enforced for AI Logic on **Nov 2, 2026**). So:

- ✅ Works on your laptop (you register your token).
- ❌ **Fails on a judge's browser** opening your hosted URL. They have a different token. Your
  hosted demo appears broken with 401s.

**Correct setup — two providers, deliberately:**

| Environment | Provider | How |
|---|---|---|
| `localhost` | App Check **debug** provider | `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true`, register the printed token in Console → App Check → Apps → *Manage debug tokens* |
| Hosted demo (judges) | **reCAPTCHA v3 / Enterprise** site key | Register your `*.web.app` / `*.firebaseapp.com` domain against a reCAPTCHA site key. Works in any judge's browser, on any machine. |

Do **not** ship a fixed debug token string in a public repo — the docs explicitly say the token
must be kept private and never committed. Use reCAPTCHA for the hosted build. This is a one-hour
setup that has cost teams entire hackathons.

---

## 6. Revised stack — locked

**Delete these three lines from the old table:** Turborepo · Cloud Functions · TanStack Query.

| Layer | Keep | Change | Why |
|---|---|---|---|
| Workspace | pnpm workspaces | ~~Turborepo~~ | §1.2 |
| Language | TypeScript 5.x, `strict` | — | Correct call, no notes |
| Frontend | React + Vite | Pin React 18 unless an agent has already verified 19 peer-deps across the whole tree | Version churn is not a score |
| Styling | TailwindCSS | Keep; use **shadcn/ui selectively** (badge, dialog) or hand-roll 6 components | Avoid styling rabbit holes |
| State | Zustand | ~~TanStack Query~~, ~~Context~~ | §3.1, §3.2 |
| Validation | Zod | Keep, but pair with native `responseConstraint` + `responseSchema`, and **re-point the narrative to citation validation** | §3.3 |
| AI | Firebase AI Logic | Two model instances, two modes, schema-constrained both tiers, `inferenceSource` surfaced | §4 |
| Deterministic | TS parser now | **Rust/WASM last, gated** — see §7 | §7 |
| Data | Firestore + Auth + Remote Config + App Check | + reCAPTCHA provider for hosted | §5.3 |
| Backend | — | ~~Cloud Functions~~ → pure client selectors | §1.1 |
| Tooling | Biome, Vitest | Keep both | Correct calls |
| CI | GitHub Actions → Firebase Hosting | Keep | Hosted URL strongly encouraged |

### On Rust/WASM — yes, but *last*, and reframe the justification

I'm not telling you to drop it. I'm telling you the **reason in the doc is the wrong reason**, and
the **sequencing is backwards**.

**Wrong reason:** "10-30x faster." Unfalsifiable, likely false, and a judge who probes it
discounts everything else you say.

**Right reason — and it's a better sentence:**

> "The deterministic layer is compiled Rust with **no network, no DOM, and no Firebase SDK
> linked into it**. The guarantee that 'AI never invents evidence' isn't a code-review convention
> — it's enforced by the module boundary. The parser is structurally incapable of calling a
> model."

That's a real architectural argument, it's true, and it reinforces your thesis instead of
decorating it. It's also the kind of thing that makes a judge nod.

**Sequencing (this is the part that matters):**

1. Build the parser in **TypeScript** first. It becomes the *reference implementation*.
2. Commit a **fixture corpus** (10–15 real diffs/test outputs, including nasty ones: truncated
   diff, unparseable output, ANSI colours, CRLF, a 5 MB diff).
3. **Golden-file test** on the TS parser: input fixture → expected atoms JSON.
4. **Only if days 1–2 land**, port to Rust/WASM.
5. Add a **parity test**: run every fixture through *both* implementations, assert deep-equal
   output.

Step 5 is worth more than the WASM itself: *"we have two independent implementations of the
evidence parser that provably agree on every fixture."* That is a genuinely strong technical
artifact, it demonstrates exactly the "we don't trust things we haven't verified" ethos of the
product, and it's a 20-second beat in the video.

**Hard gate:** if parity isn't green by day-3 morning, delete the Rust package. The TS reference
implementation means the repo stays complete and the submission never depends on it. **Your
uniqueness must not live in a package that can be deleted at 3am.**

---

## 7. What I'd do in the next 4 hours, in order

1. **Prove on-device works** on the recording machine (§5.1). Do not plan around it — verify it.
2. Write `docs/03-hybrid-routing.md`: the exact two-model configuration, the exact schema for both
   tiers, the exact truncation policy, and the `inferenceSource` surfacing points. This is the
   document your agents should be implementing from, and it doesn't exist yet.
3. Fix the submission-facing language: retire "no existing tool does this" (§2.5) and
   "10-30x faster" (§2.4) everywhere — idea doc, README, video script.
4. Only then: scaffold. And scaffold the *vertical slice* (paste → extract → parse → judge →
   badge), not the monorepo.

---

## Decision log

| ID | Decision | Rationale |
|---|---|---|
| D-01 | Cloud Functions cut | Blaze/billing vs. "no purchase necessary"; no server-side requirement |
| D-02 | Turborepo cut, pnpm workspaces kept | Caching win is seconds at 5 packages; tax is coordination across agents |
| D-03 | TanStack Query replaced by `onSnapshot` hook | Firestore is a subscription store with offline cache; React Query fights it |
| D-04 | Single state system: Zustand | Three state systems is a bug source, not a feature |
| D-05 | Rust/WASM deferred to last, TS parser is reference impl | Protects the submission from a toolchain rabbit hole; enables parity proof |
| D-06 | Rust justification reframed to module isolation, not speed | Speed claim unverifiable; isolation claim is true and strengthens the thesis |
| D-07 | Zod retained but narrative moved to citation validation | Schema validity ≠ truth; the real risk is a well-formed lie |
| D-08 | App Check: debug on localhost, reCAPTCHA v3 on hosted | Debug tokens are per-browser; judges' browsers would 401 |
| D-09 | Pre-existing-tool claim narrowed to "CI-side, repo-connected, cloud-only" | Verifiable; makes on-device the differentiator |
| D-10 | Demo must force both inference paths via a visible toggle | Otherwise the video shows only one half of the hybrid story |
