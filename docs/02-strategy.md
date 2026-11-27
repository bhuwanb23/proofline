# 02 — Winning Strategy

Three days, four equally weighted criteria, 5,736 participants. You cannot win on volume of
features. You win by being the submission that is **unmistakably about hybrid inference** and that
**proves its own claims**.

---

## 1. The honest read on your position

**What you already have that most submissions won't:**

- A problem with a real, specific, named audience (developers handing off work)
- A genuine architectural reason for two tiers that isn't "cost saving"
- A deterministic core — the idea that makes the whole thing credible
- Your own explicit "what not to build" list. Most teams do not have the discipline to write that

**What's dangerous:**

- The locked design asks the on-device model to count, then deletes its counts
  (`docs/03-hybrid-routing.md` §0). As written, on-device is decoration.
- The pitch contains a false absolute about prior art (`00-verified-facts.md` §7)
- One unverifiable performance number ("10-30x") that contaminates the true claims around it
- Everything above is fixable in a day, and none of it is fixed by better tooling

---

## 2. The five things that will actually separate you

Ranked by points-per-hour. Protect these when scope slips; drop anything else.

### ① Claim-Directed Probing — the idea the judges will quote back

Stop asking the model *"is there a refresh-token handler?"* Ask it *"what would I search for?"*
and then search. Proving an absence becomes a **count of scanned lines**, not a model's opinion:

> `0 of 1,204 added lines match /refresh/i, across 7 files`

This is the single most original thing in the project. It also happens to be the exact mechanism
that makes on-device load-bearing rather than decorative. **Lead with it.** See `03` §0.

### ② The Policy Guard — the feature that proves you understood *why* hybrid exists

If Nano is missing, `PREFER_ON_DEVICE` silently uploads the proprietary diff to Google. For this
product that's not a fallback, it's a **policy violation**. Proofline stops and asks, with three
honest options mapped to three different inference modes:

| Option | Mode | Badge |
|---|---|---|
| Redact & continue | `PREFER_ON_DEVICE` | `Cloud (redacted)` |
| Block | `ONLY_ON_DEVICE` | `Blocked` |
| Allow once | `PREFER_IN_CLOUD` | `Cloud (unredacted) ⚠` |

Nobody else will ship this. It's ~30 lines. It is also the most legible possible demonstration of
inference modes doing *semantic* work, not being a toggle.

### ③ The benchmark — **do this. It's your moat.**

This is the thing almost nobody does, and it is disproportionately persuasive because it converts
your claims into **measured results**.

Build a benchmark of hand-authored handoffs with **known ground truth**:

```
fixtures/benchmark/
  case-01-auth-complete/
     handoff.md            "Auth is complete. All tests passing. Deployed to staging."
     diff.patch            (real-ish auth diff, refresh path intentionally missing)
     test-output.txt       (2 of 4 failing)
     expected.json         { "claims": ["CONTRADICTED","CONTRADICTED","UNSUPPORTED"] }
  case-02-refactor-clean/ ...
  … 10–12 cases total, covering all five verdicts at least once
```

Then report **two numbers** in your submission:

1. **Verdict accuracy** — e.g. *"Proofline classified 34 of 36 claims across 12 cases correctly
   (94%)."*
2. **Ablation** — rerun with the citation guard disabled, and report the delta:
   *"With the deterministic citation guard on, 0 unsupported claims were marked SUPPORTED; with it
   off, 4 were."*

That second number is worth more than any feature you could build in the same three hours. It is a
**falsifiable claim about your own product**, with a switch to reproduce it. It directly answers
"does the team show genuine understanding of the problem space," and it makes the video's
strongest beat: *"here's our own failure rate, here's how we measured it, here's the guard that
fixes it."*

**Build cost:** ~4 hours (mostly authoring fixtures, which your agents can draft and you curate).
**Payoff:** the difference between "a cool demo" and "a system with measured behaviour."

### ④ The Routing Ledger — a screenshot that explains the product with no narration

One panel, per handoff, showing stage → tier → why:

```
01 Ingest             browser          · no network
02 Budget             deterministic    · truncated at file boundary (412 lines)
03 Claim extraction   ● ON-DEVICE      · Nano · 1,204 added lines read locally
04 Evidence           deterministic    · 18 atoms · 4 probes executed
05 Judgement          ☁ CLOUD          · atoms only · no source sent
06 Guard              deterministic    · 1 phantom citation stripped
```

Judges may evaluate from the video alone. **This panel is the frame that carries the whole idea.**
Build it early; it's mostly a list with two coloured dots.

### ⑤ Honest failure surfaces

`UNKNOWN` rendering as a first-class result, unparseable test output saying "unpraseable — not
zero failures", a truncated diff capping absence-claims at `UNKNOWN`. Each is a small decision that
reads as engineering maturity. Together they're the difference between "PoC" and "product" on the
Design criterion.

---

## 3. Scope — the cut line, restated for 3 days

**Must ship (the vertical slice, end to end):**

1. Paste handoff + diff + test output (three textareas + "Load example" buttons)
2. "Verify" button → `initializeDeviceModel()` → claim extraction on `PREFER_ON_DEVICE`
3. Deterministic evidence + probe execution
4. Cloud judgement on `ONLY_IN_CLOUD`, one claim at a time
5. Claim list with **verdict badge + inference-source badge**
6. Click a claim → evidence inspector showing cited atoms with provenance
7. Routing Ledger panel
8. Human override → persisted to Firestore via `onSnapshot`
9. Export corrected handoff as Markdown
10. Auth (Google) + App Check + Remote Config doing their two real jobs

**Ship if there is slack:**

- Policy Guard consent gate (do it — high payoff, low cost)
- Benchmark harness + accuracy table
- Reproducibility check (run juror twice at `temperature: 0`, show identical verdicts)

**Do not ship:** Rust/WASM (gated, `01-stack-review` §6), Cloud Functions (cut, §1.1), Chrome
extension, multi-repo, team management, aggregate trust score, Proof Map, live-as-you-type.

**Note on the Chrome extension:** the hackathon explicitly allows it and it sounds impressive, but
a side-panel extension needs its own manifest, CSP handling for the `firebase/ai` bundle, and a
different App Check story. **Skip it.** Submit the web app; say "packaged as a web app, with the
core isolated so a Chrome side-panel build can bind to it" if asked.

---

## 4. Three-day plan

Assume ~3 working blocks per day. Each block ends in something demonstrable, not something
"mostly done".

### Day 1 (Nov 27 — today) — prove the ground is real
| Block | Work | Done means |
|---|---|---|
| 1 | **Environment proof**: Chrome ≥139, "Gemma 4 for Built-in AI" flag, `await LanguageModel.availability()` returns `available/downloadable`. Firebase project, AI Logic enabled, App Check debug token registered, **reCAPTCHA key created for the hosted domain**. | A 20-second screen recording showing an on-device inference returning `inference_source: on_device` in your own app |
| 2 | `packages/core`: schema, evidence parser (TS), probe executor, grounding guard. Fixtures + golden tests. | `pnpm test` green; atoms JSON for 10 fixtures committed |
| 3 | `packages/adapters-web`: both model instances, `inferenceSource` propagation, Remote Config, App Check split (debug/reCAPTCHA) | One end-to-end call: paste → claims (on-device) → atoms → verdict (cloud), logged |

**Danger to avoid on Day 1:** building React UI before the pipeline works. The pipeline is the
product; the UI is 8 hours and can be done tired.

### Day 2 (Nov 28) — the product
| Block | Work | Done means |
|---|---|---|
| 1 | Ingest → verdict list UI; verdict + inference-source badges; claim detail with cited atoms | Full slice usable by someone who wasn't told how |
| 2 | Firestore persistence via `onSnapshot`; Auth; human override; Markdown export | Reload the page and the override is still there |
| 3 | Routing Ledger panel + Policy Guard consent gate + degradation matrix wired | All five badges reachable and truthful |

### Day 3 (Nov 29) — the proof and the polish
| Block | Work | Done means |
|---|---|---|
| 1 | **Benchmark run** (accuracy + ablation table) + README + repo hygiene (LICENSE, About section) | Numbers in hand, README complete |
| 2 | Deploy to Firebase Hosting; **test in an incognito window** as a stranger would; record demo | Hosted URL works with no registered debug token |
| 3 | Record & upload video (**early — YouTube processing takes hours**), fill submission form, final pass over the text | Submission fully filled, video public, buffer until Nov 30 14:00 PT |

**Hard rule:** submit on **Nov 29**, not Nov 30. The FAQ warns YouTube processing can take hours
and the deadline is fixed with no extensions. A perfect app submitted at 13:59 PT is a zero.

---

## 5. Competitive positioning — say this, not that

| ❌ Don't say | ✅ Say |
|---|---|
| "No existing tool does this." | "Existing claim-verifiers are CI-side, repo-connected, and cloud-only — they assume the repo and the model can be connected. None can run part of the job on-device, because none were built for code that can't leave the machine." |
| "The parser is 10-30x faster." | "The deterministic layer is compiled code with **no network, no DOM, no model SDK** linked into it — the guarantee that AI never invents evidence is enforced by a module boundary, not a code-review convention." |
| "AI-powered handoff verification." | "Nothing in a verdict is invented. The model decides only where to look; deterministic code retrieves the facts; a second check rejects citations to evidence that doesn't exist." |
| "We use hybrid inference for privacy." | "Raw source is read only by the on-device model, and when that model is missing we **stop and ask** instead of silently uploading your code." |

Prior art existing is **good news** for your pitch: it proves the problem is real and commercially
validated. Your claim isn't "nobody noticed this" — it's **"nobody built the private version."**

---

## 6. Risk register

| Risk | Likelihood | Mitigation |
|---|---|---|
| On-device never verified on the demo machine | Medium | Day 1 Block 1 is a hard gate; keep the 20s proof clip as insurance |
| Video shows only one inference path | **High** | Ship the "simulate no local model" toggle — the two-path sequence is the strongest 30s in the video |
| Hosted demo 401s in a judge's browser | **High** | reCAPTCHA v3 for hosted, debug only for localhost (`00` §6) |
| Truncation produces confident nonsense | Medium | File-boundary truncation + "truncated can prove presence, never absence" rule |
| Scope creep into extension / multi-repo / Rust | High | This doc's cut line is the contract |
| Agents produce a generic React app with AI bolted on | **High** | `03` §9 agent brief; the port seam and `inferenceSource` propagation are non-negotiable |
| Rust/WASM eats Day 2 | Medium | It's gated behind Day 1–2 landing green, and the TS parser is the reference impl |
| Team cannot agree on the final 5% of UI | Medium | Pick the Routing Ledger as the hero visual and stop debating |

---

## 7. If you only do five things

1. Prove on-device works **tonight**, with a recording.
2. Make **Claim-Directed Probing** the headline idea — it's what makes on-device load-bearing.
3. Ship the **Policy Guard** — three modes, three badges, one honest trade-off.
4. Run the **benchmark** and publish both numbers, including the ablation.
5. Upload the video on **Nov 29**, showing both inference paths in one continuous take.

---

## Decision log

| ID | Decision | Rationale |
|---|---|---|
| D-11 | Web/Chrome only for submission; core isolated behind ports | Wins "Best Web/Chrome" realistically; preserves multi-platform story without paying for it |
| D-12 | On-device job redefined: extract claims, propose probes, note structure — never count | Removes the "model counts then we delete the counts" flaw |
| D-13 | Claim-Directed Probing is the headline idea | Original, true, and makes the on-device tier load-bearing |
| D-14 | Policy Guard shipped as a first-class feature | Highest-signal demonstration that inference modes are semantic, not toggles |
| D-15 | Benchmark + ablation published | Converts claims into measurements; almost no competitor will do this |
| D-16 | Submit Nov 29 | YouTube processing + fixed deadline; no extensions |
| D-17 | Chrome extension explicitly out of scope | Manifest/CSP/App Check cost with no criterion impact |
