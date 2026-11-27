# Step 14 — End-to-end integration test

**What is automated, what is not, and what to do about the gap.**

---

## 1. What is already verified by machine

`pnpm test:e2e` runs `demo/e2e.test.ts` — 16 assertions against the **exact text
that will be pasted in the video**. These are real, passing, and reproducible.

### The demo inputs produce the intended numbers

| Fact | Value | Asserted |
|---|---|---|
| Characters total | 1,464 | fits a 9,000 budget, no truncation |
| Files changed | 2 (`login.ts`, `session.ts`) | ✅ |
| Modules touched | `["auth"]` | ✅ |
| Insertions / deletions | 4 / 0 | ✅ |
| Test format detected | `jest-vitest` | ✅ |
| Passed / failed / total | 2 / 2 / 4 | ✅ |
| Failing test names | "refresh token rotation…", "session timeout…" | ✅ |
| Parse errors | none | ✅ |

### The evidence reaching the cloud is correct and safe

- Every Stage 2 request carries `{passed: 2, failed: 2, total: 4}` and
  `filesChanged: 2`.
- The statement `"2 of 4 test(s) failing (refresh token rotation…, session
  timeout…)"` is what makes *"all unit tests are passing"* resolve to
  CONTRADICTED rather than UNSUPPORTED. Asserted, because if it regresses the
  headline verdict of the demo degrades silently.
- No prompt contains `diff --git`, `@@ -`, `--- a/`, `+++ b/`, `validateUser`,
  `findByEmail`, or `expiresAt:`.
- Guards behave: a well-cited CONTRADICTED survives untouched; an invented
  atom ID is stripped and recorded.

### One correction to the checklist

The checklist predicts failing tests named `login_refresh_test` and
`session_timeout_test`. Jest actually prints the **describe chain**:

```
refresh token rotation › should rotate token on each request
session timeout › should expire after SESSION_DURATION
```

That is the real output and it is better for the demo — it reads as English and
names the behaviour that was claimed. The checklist's names were an
approximation and should not be repeated verbatim in the video.

---

## 2. What only a human can verify

Twenty-one of the thirty checkboxes need a browser, a Firebase project, and a
Gemini Nano download. They are not automatable in this environment and pretending
otherwise would be worse than saying so.

| Group | Boxes | Needs |
|---|---|---|
| Authentication | 4 | Google account, Auth provider enabled |
| Form | 4 | browser |
| Processing | 4 | Chrome 139+ with Nano |
| Results | 5 | live AI calls |
| Evidence drawer | 5 | a completed run |
| Human override | 4 | Firestore rules deployed |
| Export | 3 | a completed run |
| Firestore | 5 | console access |
| Console | 3 | browser devtools |

**Nine of these are environment questions**, and those are now answerable in ten
seconds: open `/diagnostics` on the machine you will record from. It probes
Chrome version, `LanguageModel.availability()`, secure context, clipboard, WASM,
parser correctness on the demo inputs, and whether the demo would truncate. Each
row is pass / warn / fail with the concrete reason.

---

## 3. The manual walkthrough

```bash
# 1. Environment gate
pnpm dev                       # then open http://localhost:5173/diagnostics
```

Every row must be ✅ or a justified ⚠️. A ❌ in "Chrome 139+" or "Gemini Nano
present" means the video cannot show the on-device badge — fix before recording.

```bash
# 2. Full flow
open http://localhost:5173
```

Work through the checklist with the demo text from `demo/scenario.ts`.

### The five checks most likely to fail, and why

**Claims arriving all at once instead of one by one.** If `classifyAllClaims`
were ever rewritten as `Promise.all` over a batch write, five badges would appear
simultaneously. The code writes each verdict as it lands; watch for this
specifically, because it is the difference between "watching AI work" and
"waiting for a spinner".

**A source badge saying On-Device over a cloud run.** Read the badge against the
`extractionSource` field in Firestore. The code reads
`response.inferenceSource`, never the requested mode — but this is the one
failure that would make the whole submission dishonest, so verify it by hand once.

**Override returning permission-denied.** The rules were written twice and were
wrong twice (see docs/12). The override writes seven fields; the rule allows
exactly those seven and models both writers. If it fails, the Firebase console
logs the rule name.

**Export rendering an empty pane.** `generateExport` needs Blaze. The local
report renders immediately and the banner says which copy you are looking at —
"Countersigned by the server" versus "Generated in this browser". Either is
correct; an empty pane is not.

**Console errors from App Check on the live URL.** A debug token is
per-browser. On localhost the debug token works; on the hosted URL it must be
reCAPTCHA. This is covered in `docs/06` step 2 and is the single most likely
deploy-day failure.

---

## 4. Fill this in as you go

```
AUTHENTICATION
□ Sign in with Google works ................. [ ]
□ Redirected to HomeScreen after sign-in .... [ ]
□ Sign out returns to AuthScreen ............ [ ]
□ / without auth redirects to /auth ......... [ ]

FORM
□ Submit disabled while fields are empty .... [ ]
□ Truncation warning appears on large input . [ ]
□ Field-level errors on short input ......... [ ]
□ Submit creates a document and navigates ... [ ]

PROCESSING
□ Model progress bar appears at step 2 ...... [ ]
□ Steps advance in order .................... [ ]
□ Source badge matches reality .............. [ ]
□ Claims appear before verdicts ............. [ ]

RESULTS
□ Five claims extracted ..................... [ ]
□ At least two CONTRADICTED ................. [ ]
□ Badge colours correct ..................... [ ]
□ Source badges correct per claim ........... [ ]
□ Verdict reveal animates ................... [ ]

EVIDENCE DRAWER
□ Opens from a claim ........................ [ ]
□ Three sections present .................... [ ]
□ Counts read 2 passed / 2 failed / 4 total . [ ]
□ Failed test names shown ................... [ ]
□ File paths correct ........................ [ ]

HUMAN OVERRIDE
□ Selecting a verdict highlights it ......... [ ]
□ Save writes to Firestore .................. [ ]
□ Card shows new verdict + ✏️ ................ [ ]
□ Non-override fields still immutable ....... [ ]

EXPORT
□ Report renders ............................ [ ]
□ Download produces a .md ................... [ ]
□ Copy puts Markdown on the clipboard ....... [ ]
□ All five claims present with verdicts ..... [ ]

FIRESTORE
□ Handoff status transitions correct ........ [ ]
□ Five claim documents ...................... [ ]
□ inferenceSource present per claim ......... [ ]
□ Overridden claim has humanCorrected: true . [ ]
□ Export document written ................... [ ]

CONSOLE
□ Zero JavaScript errors .................... [ ]
□ Zero unhandled rejections ................. [ ]
□ No unexpected rule denials ................ [ ]

ENVIRONMENT (/diagnostics)
□ Parser reads demo inputs correctly ........ [ ]
□ Demo inputs fit the budget ................ [ ]
□ Chrome 139+ ............................... [ ]
□ Gemini Nano available ..................... [ ]
□ Secure context ............................ [ ]
```

---

## 5. Honest status

**Passing now, in this repository:** the automated half (16 assertions), lint,
typecheck across 6 packages, 158 unit tests + 16 end-to-end assertions, and a
production build.

**Not run, and cannot be here:** everything in sections 3–4 that needs a
browser, a Firebase project, or a model download. No AI call has ever executed.
No page has ever rendered. The `/diagnostics` screen exists so those gaps close
in ten minutes instead of an evening.
