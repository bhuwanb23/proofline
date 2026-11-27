# Phase 1 — Steps 6 & 7: AI Logic, both stages

**Status:** complete, verified green.
**Modules:** `packages/firebase-layer/src/ai/{schemas,prompts,extraction,classification,guard}.ts`

| File | Purpose | Notes |
|---|---|---|
| `ai/schemas.ts` | Both response schemas | One object serves both tiers |
| `ai/prompts.ts` | Locked system instructions + prompt builders | Pure functions, no SDK |
| `ai/extraction.ts` | Stage 1, `PREFER_ON_DEVICE` | Device init, typed failures |
| `ai/classification.ts` | Stage 2, `ONLY_IN_CLOUD` | Parallel, per-claim persistence |
| `ai/guard.ts` | Citation + absence guards | Where the claims become true |

Gates: lint `51 files, no fixes` · typecheck 4/4 · tests **73 passing** (24 + 49) · build 146.83 kB.

---

## 1. The spec would have failed on demo day

Step 7 specifies `gemini-2.5-flash-lite` and `gemini-2.5-flash`. Both are dead.

| Model | Status |
|---|---|
| `gemini-2.5-flash-lite` | Shut down **Oct 16 2026** |
| `gemini-2.5-flash` | Shut down **Oct 16 2026** |
| `gemini-2.5-*` on Agent Platform | Shut down **Oct 20 2026** |

Both shutdowns are *weeks before submission*. New Firebase projects cannot even
start using 2.5 models. Every cloud call in the specified design would have
returned a 404 — with no compile error, no type error, and no test failure, at
whatever moment a judge clicked the button.

Two independent confirmations:

1. **Firebase docs**: 2.5 shut down October 2026; documented replacements are
   `gemini-3.5-flash-lite` (for Flash-Lite) and `gemini-3.8-flash` (for Flash).
2. **The installed SDK contains its own answer**:
   ```
   const DEFAULT_HYBRID_IN_CLOUD_MODEL = 'gemini-3.5-flash-lite';
   ```
   The SDK's fallback is already a 3.x model. Anyone following the spec would
   have overridden a working default with a dead one.

**Correction applied**, both in `REMOTE_CONFIG_DEFAULTS` and
`firebase/remoteconfig.template.json`:

| Stage | Was | Now |
|---|---|---|
| Extraction (fallback) | `gemini-2.5-flash-lite` | `gemini-3.5-flash-lite` |
| Judgement | `gemini-2.5-flash` | `gemini-3.8-flash` |

A test now reads the SDK's bundled source, extracts
`DEFAULT_HYBRID_IN_CLOUD_MODEL`, and fails if our default disagrees with it. A
second test asserts the two stages use *different* models — extraction is
mechanical and does not need the expensive one, judgement is the stage judges
look at most closely and does.

---

## 2. `initializeDeviceModel` is a method, not a function

The spec describes it as a pre-flight step. It is, but the name resolves
differently than a reader would guess:

```ts
import { initializeDeviceModel } from "firebase/ai";   // ✗ undefined
model.initializeDeviceModel(cb);                        // ✓ method on the model
```

It lives on `GenerativeModel` and the model must therefore be constructed
*before* it can be initialized. That has a concrete consequence: the model is
memoised at module scope, because `mode` is fixed per model instance and
rebuilding on every call would silently discard the download and load state,
adding seconds to each extraction.

Verified signature:
```
initializeDeviceModel(onDownloadProgress?: (progressValue: number) => void): Promise<void>
```

The JSDoc states the gesture requirement as a hard constraint, and says
inference before readiness produces **silent cloud fallback** under
`PREFER_ON_DEVICE` — which is exactly why the tier is read from the response
and never inferred from the requested mode.

### Progress callback

The spec's three ranges are implemented, with `onDeviceParams.createOptions
.initialPrompts` carrying the system instruction — the only on-device path for
one. Consecutive duplicate updates are suppressed: the SDK fires the callback
far more often than a human can perceive, and re-rendering every tick is how
progress bars end up janky in a screen recording.

---

## 3. `Schema.object()` takes one argument

The first implementation passed `{ title: ... }` as a second argument. TypeScript
rejected it — `Expected 1 arguments, but got 2`. `title`, `description` and
`propertyOrdering` are siblings of `properties` *inside* the single object.

It matters beyond the type error: anything placed under `properties` becomes a
**real field the model is asked to emit**. A `title` nested there would appear
in every response.

`propertyOrdering` was dropped entirely. It is only a hint, the on-device
runtime ignores it, and a hint that disagrees with `required` is worse than no
hint.

---

## 4. `inferenceSource` is read, never asserted

```ts
const rawSource = response.response.inferenceSource;
const sourceParse = InferenceSourceSchema.safeParse(rawSource);
```

`InferenceSource` in the installed SDK is exactly `{ ON_DEVICE: "on_device",
IN_CLOUD: "in_cloud" }` — matching `INFERENCE_SOURCES` in shared-types, so the
existing parity test holds.

When the value is missing or unrecognised, the code reports **`in_cloud`**.
Under-reporting on-device is an embarrassment; over-reporting it is the single
lie that would invalidate the submission.

---

## 5. The guards — where the integrity claims become true

`guardVerdict()` runs on every cloud response, because a `responseSchema` is a
request to the model, not a contract it honours.

### Invented citations

The model may only cite atom IDs the deterministic parser minted. Anything else
is stripped and recorded in `rejectedCitations` so the evidence drawer can show
what was refused. An adjusted verdict has its confidence capped at 0.5 — a
verdict that needed correcting should not also look certain.

### A truncated diff cannot prove absence

```
if truncated && (verdict === UNSUPPORTED || verdict === CONTRADICTED)
   && no cited atom is decisive
   → UNKNOWN
```

A juror reading a partial diff cannot distinguish "this function is not there"
from "this function is in the part I was not shown". Without this rule the tool
confidently accuses someone of lying.

A **decisive** atom survives the rule: a parsed failing-test count came from the
complete test output, not the truncated diff, so it can still refute a test
claim even when the diff was cut.

### Unparseable tests are not passing tests

```
if !testCountsKnown && claim is about tests
   && verdict is SUPPORTED or CONTRADICTED
   → UNKNOWN
```

This is the false-confirmation failure the nullable test counts were introduced
to prevent, enforced at last. "All tests pass" against output nobody could parse
must not resolve to a confident SUPPORTED.

### Failure fallback never returns SUPPORTED

```ts
fallbackVerdict(reason) // → UNKNOWN, confidence 0
```

A failed classification is not evidence of anything. Defaulting to the
optimistic verdict turns a network blip into a fabricated confirmation.

---

## 6. Stage 2 parallelisation, and one deviation from the spec

The spec says fire every classification simultaneously and write each result as
it lands. Both are implemented:

```ts
await Promise.all(requests.map(async (req, i) => {
  const outcome = await classifyClaim(...);
  await onResult(i, outcome);   // wrapped in try/catch
}));
```

`classifyClaim` never throws, and the `onResult` call is individually wrapped —
so a single lost call degrades to one UNKNOWN badge rather than cancelling the
`Promise.all` and losing four good verdicts.

**Deviation (D-35):** the spec passes `rawHandoffText` into the Stage 2 request.
That is a privacy regression — the handoff may quote proprietary code, and the
whole point of Stage 1 is that nothing raw crosses into the cloud tier.
`VerdictRequest` has no field for it and `buildVerdictRequests()` does not
accept it.

**Deviation (D-36):** only *relevant* atoms are sent per claim, not all of them.
A juror handed 40 statements picks the two that support the verdict it has
already formed. Probe atoms are matched to a claim by the claim index embedded
in their id.

**Deviation (D-37):** `buildVerdictPrompt` throws above 8,000 characters. This is
the runtime half of the type-level privacy boundary — `VerdictRequest` cannot
hold source, but a caller can still stuff a file into `claimText`. The guard
catches the realistic version of that mistake.

---

## 7. What is verified, and what is not

**Verified in the sandbox:** every schema constructs; both tiers receive the
identical object; the model-ID test reads real SDK internals; every guard and
prompt rule has a test (49 in this package); typecheck and lint are clean.

**Not verified, and cannot be here:**

- No real network call has been made. No API key, no billed project.
- No on-device run. Chromium needs `libnss3`, and `apt-get` is denied.
- `initializeDeviceModel` has never executed.

So the *logic* is tested and the *transport* is not. That distinction should be
stated plainly in the README rather than implied away — the Phase 0 runbook
already covers the browser check on the dev machine.

---

## 8. Deviation register

| ID | Deviation | Why |
|---|---|---|
| D-35 | Stage 2 never receives `rawHandoffText` | Privacy regression in the spec |
| D-36 | Per-claim atom filtering | Irrelevant evidence degrades judgement |
| D-37 | 8,000-char prompt cap throws | Runtime enforcement of a type-level boundary |
| D-38 | Model IDs corrected to live 3.x | Both spec IDs shut down in Oct 2026 |
| D-39 | On-device progress updates de-duplicated | Janky progress bars read as bugs on video |

---

## 9. Next

Step 8 (Cloud Functions) and Step 9 (UI foundation). Note the standing conflict:
Cloud Functions require Blaze/billing, and Phase 0 cut them (C-01). The MVP must
survive `generateExport` being unavailable — the client-side Markdown path
already exists in `lib/markdown.ts` for preview and can serve as the fallback.
