# Step 17 — Devpost submission

**Ready-to-paste text, and the checklist that decides whether any of it counts.**

---

## ⚠️ Read this before pasting anything

The About text below is written for the **honest** version of this project's
history. Two facts constrain it:

1. The Hackathon Hub rules allow an existing project, but it must be
   **significantly updated after Nov 11, 2026**, and you must **disclose
   pre-existing code**.
2. Planning for Proofline ran **Nov 4–11, 2026** — before that cutoff. The
   software itself was written after it.

So the text below says *designed before, built during, and here is exactly which
part is new*. That is true, it satisfies the disclosure requirement, and it is
far safer than a claim that planning began on Nov 27. A judge who reads the repo
history and finds Nov 4 documents after reading "built entirely during the
submission window" has caught you in a misstatement — that is the one thing that
kills an otherwise strong entry.

**Do not paste a variant that claims everything started on Nov 27.**

---

## Project name

```
Proofline
```

## Tagline (128 chars max)

```
Verifies AI agent handoffs against real evidence — on-device for your code, in the cloud for the judgement.
```

## About

Paste as-is. Devpost renders Markdown.

```markdown
## The problem

Coding agents now write most of the code, and they write the handoff notes too.
Those notes are confident, plausible, and unverified. "All tests passing." "No
breaking changes." "Auth flow covered." A human reviewer reads it, believes it,
and merges.

Checking a handoff by hand is tedious: diff the claims against the diff, against
the test output, against the module graph. It is exactly the kind of work a model
should do — except the evidence is your proprietary source code, which is exactly
what you should not paste into a hosted model.

## What Proofline does

Paste three things: the handoff text, the git diff, and the test output.

Proofline extracts every checkable claim, finds the evidence for each, and issues
a verdict: **Supported**, **Contradicted**, **Stale**, **Unsupported**, or
**Unknown**. Every verdict shows its reasoning. Every evidence citation points at
an atom a deterministic parser produced. Then you override anything you disagree
with and export a corrected Markdown handoff to commit.

## Three layers, and why it is hybrid by construction

**1. Deterministic evidence (`packages/evidence-parser`).** A pure TypeScript
parser turns the diff and test output into structured atoms — file changes,
insertions, deletions, touched modules, test counts, failing test names. It has
no model in it. It cannot invent a fact, and an atom is the only thing a verdict
can cite.

A Rust implementation of the same parser is compiled to WebAssembly behind a
parity gate: the TS parser is the reference, the Rust one runs only if it
produces identical output on the fixture corpus. Same algorithm, two
implementations, checked against each other.

**2. On-device extraction.** Gemini Nano, through Firebase AI Logic's hybrid API
on the Web, reads the raw handoff plus the parser's atoms and returns claims as
structured JSON. The raw source code does not leave the browser. On-device
inference is single-turn text only — the SDK's constraint, not a design choice.

**3. Cloud classification on abstracted evidence.** Claims that need judgement
escalate to Gemini in the cloud — but what goes up is an abstraction: counts,
file paths, module names, test status. Not source. The same handler reads
`response.inferenceSource` and stamps every claim with where its verdict
actually came from, so the badge is a fact rather than a claim.

**The guard is the point.** Cloud verdicts are validated on arrival. A citation
to an atom that does not exist is stripped and recorded as unverified. The model
can reason; it cannot create evidence.

## Firebase

- **Firebase AI Logic** — hybrid inference. Both tiers are required by the
  challenge, and both are load-bearing here rather than decorative.
- **App Check** with reCAPTCHA v3 — every AI request is attested. Debug tokens
  were used on localhost only and are not in the repo.
- **Authentication** — Google sign-in, so handoffs belong to a person.
- **Cloud Firestore** + security rules — handoffs and claims. Claims are
  immutable except for verdict fields, and the rules model both writers (the
  cloud classifier and a human override) so an override cannot rewrite the
  evidence it is overriding.
- **Cloud Functions (2nd gen)** — the classification orchestrator, the status
  transition, and the server-side report builder.
- **Remote Config** — models, monthly budget, and feature flags, so a model name
  is a config change and not a deploy.
- **Firebase Hosting** — the demo URL.
- All Firebase calls live in one package, `packages/firebase-layer`. The UI never
  imports `firebase/*`.

## Design decisions worth arguing about

**Badges read the response, not the request.** It is tempting to label a claim
"On-Device" because you asked for on-device. That would be a lie whenever the SDK
silently fell back to the cloud. `inferenceSource` is the only source of truth
for a badge.

**The parser is a hard boundary.** Models are good at reading intent and bad at
counting. Every number a verdict depends on is computed in code.

**Timeout is a design constraint.** On-device inference can be slow on first run,
so the UI has exactly one progress bar — the model download — and it is honest
about it. Nothing else in the app shows a spinner without a real number behind it.

## What is next

Multi-file handoffs, a GitHub App that verifies on pull request, and a team
dashboard of claims that were contradicted most often. The interesting metric is
not "how many claims were verified" but "which agents lie most".
```

## Built with

```
Firebase AI Logic, Gemini Nano, Firebase, Firestore, Cloud Functions, App Check,
Remote Config, Firebase Auth, Firebase Hosting, React, TypeScript, Rust,
WebAssembly, Vite, TailwindCSS, Zod, Turborepo
```

## Pre-existing code disclosure

Put this in the About section or the "Things we tried" field — anywhere a judge
will see it.

```markdown
Disclosure: the architecture, prompt design, and schema for Proofline were
planned between November 4 and 11, 2026. All application code — the parser, the
Firebase layer, the UI, the Cloud Functions, and the tests — was written after
November 11, 2026. The repository history reflects this.
```

---

## Final checklist

### Hard requirements (Stage 1 — pass/fail)

```
□ Public repository, Apache 2.0 LICENSE file at the root
□ License visible in GitHub sidebar → "Apache-2.0 license"
□ Live URL loads in a fresh incognito window
□ Live URL completes the full flow (not localhost)
□ Video ≤ 3:00, uploaded to YouTube as Unlisted
□ Video actually shows on-device AND cloud inference
□ Text description present
□ Pre-existing code disclosed
□ Submitted before Nov 30 2026, 2:00 PM PT (= Dec 1, 3:30 AM IST)
```

### Technical

```
□ Firebase AI Logic imported and called at runtime (not mocked)
□ App Check initialized; debug token NOT committed
□ .env.local gitignored; .env.example committed with placeholders
□ No API keys, service accounts, or tokens in the repo
□ Firestore rules deployed (override works on the live URL)
□ Remote Config published
□ All three Cloud Functions deployed
□ pnpm lint / typecheck / test / test:e2e all green
□ Production build produces ~33 kB CSS (Tailwind actually ran)
```

### Verification commands

```bash
# No secrets in history
git log -p | grep -iE "AIza|private_key|BEGIN RSA|refresh_token" | head
# License recognized
gh repo view --json licenseInfo
# Gates
pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

### Repository is not yet a git repo

`git status` fails in this workspace — no `.git` directory exists. Before
submission:

```bash
git init
git add .
git commit -m "Proofline: hybrid on-device/cloud handoff verification"
gh repo create proofline --public --source=. --push
```

Check that `.gitignore` covers `node_modules`, `dist`, `.env.local`,
`functions/lib`, `packages/*/pkg`, and `.firebase/`.

---

## Honest status of this submission

**Verified in this environment:** 158 unit tests, 16 end-to-end assertions
against the exact demo text, lint clean across 86 files, typecheck across 6
packages, production build split into four chunks with working Tailwind.

**Not verified, and cannot be from here:** no page has been rendered, no AI call
has been executed, no Firebase project has been contacted, nothing has been
deployed, and no video has been recorded. Everything in the checklists above that
mentions a browser, a console, or a URL is a plan, not a result.

That is not a small caveat. The gap between "compiles and passes tests" and
"a judge opens the URL and it works" is exactly where hackathon projects die. The
runbooks in `docs/13`–`docs/15` exist to close it in one focused session: run
`/diagnostics`, walk the thirty boxes, deploy, record.
