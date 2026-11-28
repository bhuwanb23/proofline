# What Makes a Good Handoff for Proofline

**This is the most important page in these docs.**

Proofline can only verify what is explicitly stated. A vague handoff produces vague
verdicts, and the most common reason people conclude "Proofline is bad" is that
they handed it a paragraph that stated nothing checkable.

Nothing here is required. A bad handoff still gets a result — usually all
UNSUPPORTED. This page is about getting a *useful* one.

---

## The one question

Before you paste, read your handoff and ask of each sentence:

> **Could a careful reviewer with only my diff and my test log decide whether this
> is true?**

If yes, Proofline can settle it. If no, Proofline will say UNSUPPORTED, and it will
be right.

---

## What verifies well, and what does not

The right-hand column is the one people get wrong. It is not a list of failures;
it is a list of **claims whose evidence isn't in a diff.**

### Verifies well

| claim | why the evidence can settle it |
|---|---|
| "All 512 unit tests pass" | the test log contains a count |
| "Auth module complete — login.ts and session.ts" | the diff contains those paths |
| "Refresh token rotation implemented" | the diff contains the function |
| "Updated login.ts and session.ts" | exact file paths are in the diff |
| "2 tests skipped, 510 passed" | you stated the skip, so the log agrees |
| "Removed the legacy auth helper" | a deletion is visible as `-` lines |
| "New retry tests added — 6 cases" | added test blocks are in the diff |

### Does not verify — and why

| claim | why it's hard | what it returns |
|---|---|---|
| "Code reviewed by Sarah" | no code evidence possible | UNSUPPORTED |
| "Deployed to staging" | deployment state isn't in git | UNSUPPORTED |
| "Code is clean and readable" | no deterministic measure | UNSUPPORTED |
| "Will add tests next sprint" | no evidence for future claims | UNSUPPORTED |
| "50% faster than before" | benchmark isn't in the diff | UNSUPPORTED |
| **"94% test coverage"** | **coverage reports are not parsed** | UNSUPPORTED |
| "Should be more reliable now" | unfalsifiable as written | UNSUPPORTED |

Two entries on this list deserve their own note.

### "Deployed to staging" is the one that hurts

Nearly every handoff ends with it. It will **always** be UNSUPPORTED, and that is
correct — the deployment is not in a diff. Teams see this on their first run and
conclude the tool is broken.

It is not broken. It is telling you the truth: *this part of your handoff is not
checkable from this evidence.* If you want that line verified, that is a different
product with different access.

### Coverage is a known gap

Coverage is deterministic evidence and *could* be parsed. It currently is not. If
your handoff leans on a coverage number, expect UNSUPPORTED. See [What Proofline
Cannot Catch](concepts/limits.md).

---

## The four habits that matter most

### 1. One claim per sentence

Compound sentences get extracted as one claim, so a partial match reads as total
failure.

> **Not checkable:** "Implemented retry logic, added tests, and updated the docs, all passing."

If the docs update is missing, what verdict is that? Break it up:

> Pass: "Implemented retry logic in `retry.ts`."
> Pass: "Added 6 tests for the retry path — all passing."
> Pass: "Updated `docs/retry.md`."

Now each part is checkable and a failure points somewhere specific.

### 2. Name things that appear in the diff

The model can only match a claim to evidence that shares vocabulary with it.

> **Not checkable:** "Fixed the auth bug."
> Pass: "Fixed the nil-deref in `ParseHeader` — `TestExporterStart` now passes."

The second names a symbol and a test that are both in the evidence. The first could
be almost anything.

### 3. State counts as counts

> **Not checkable:** "Tests are passing."
> Pass: "512 tests pass, 0 failed, 2 skipped."

Quantified claims are checkable against quantified evidence. Qualitative ones are
not.

### 4. Say what you did *not* do — carefully

> Pass: "No changes outside the auth module."
> Pass: "I did not touch the Cypress suite."

These are checkable **against a complete diff**, and they are genuinely useful to a
reviewer. But read the [absence caveat](concepts/limits.md#absence) first: if your
diff was truncated, absence claims soften to UNKNOWN — correctly, because a partial
diff cannot prove a negative.

---

## Before and after, one full example

### Before — the kind of handoff everyone writes

> "Cleaned up the auth module and fixed the issues we discussed. Tests are all
> passing now and it should be much more reliable. Deployed to staging for review."

Six assertions, none checkable. Proofline returns mostly UNSUPPORTED and the human
learning nothing.

### After — the same work, written checkably

> "Rewrote session expiry in `session.ts` — sessions now expire after
> `SESSION_DURATION` (30 min).
> Removed the unused `legacyAuth` helper from `login.ts`.
> Added `validateUser()` input validation on the login path.
> Fixed the race in the token-refresh test harness.
> 512 tests pass, 0 failed, 2 skipped.
> No changes outside `src/auth/`.
> Deployed to staging."

What happens:

| line | verdict |
|---|---|
| session expiry rewritten | SUPPORTED — `session.ts` changed |
| legacyAuth removed | SUPPORTED — deletion visible |
| validateUser added | SUPPORTED — added in `login.ts` |
| race fixed | depends on whether the fix is visible |
| 512 pass, 2 skipped | SUPPORTED — and the skip is *stated*, so no contradiction |
| No changes outside src/auth | SUPPORTED — if the diff is complete |
| Deployed to staging | UNSUPPORTED — correctly |

Six useful verdicts and one honest "can't check that." Compare with the "before,"
which produced nothing.

---

## A checklist

Before pasting:

- [ ] Every sentence could be settled by someone reading the diff and test log
- [ ] Claims are one per sentence, not compound
- [ ] Names appear that also appear in the diff (files, functions, tests)
- [ ] Counts are stated as numbers
- [ ] Absence claims only if the diff is complete
- [ ] Deployment/review/opinion lines are written knowing they'll be UNSUPPORTED

That last item is not "remove them." Keep them — a handoff should be honest about
what happened. Just don't read UNSUPPORTED on those lines as a tool failure.

---

## Why this matters for the beta

Proofline's own accuracy is measured on handoffs it can check. Your handoffs
determine whether the numbers you see describe the tool or describe your writing.

If your team's first run is disappointing, the honest question is not "is the AI
good?" but "did we give it something checkable?" This page exists so you can answer
that in a minute instead of a week.

---

**Next:** [Understanding Verdicts](using/verdicts.md) · [Verdict Accuracy](concepts/accuracy.md)
