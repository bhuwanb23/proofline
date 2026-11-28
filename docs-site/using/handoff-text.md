# Handoff Text — What Works Best

Proofline verifies what you state. This page is about stating it well, and it is
the difference between a useful run and an empty one.

## The rule everything else follows

**If a claim could not be checked by someone reading your diff and your test log,
Proofline cannot check it either.**

That is not a limitation of the AI. It is a limit on what evidence *is*. No amount
of semantic reasoning can settle "the code is cleaner" from a diff.

## Filling it without retyping it

If your handoff starts life as a pull request, you do not have to copy its
description by hand. Above the handoff field there is a link:

> Import from a GitHub pull request or GitLab merge request

Paste the pull request URL (`https://github.com/owner/repo/pull/123` or
`https://gitlab.com/owner/repo/-/merge_requests/123`) and the title and
description fill the field for you. Public repositories only — no account, no
token, nothing to authorise.

It fetches **the description, not your code**. The diff and the test output are
still yours to paste, because they are the evidence, and Proofline is built so
that evidence arrives only because you chose to give it.

A message you already sent a teammate — a standup update, a Slack summary — works
as handoff text too. Paste it in; it is prose about what changed, which is exactly
what this field wants.

## What tends to produce verdicts

### Counts and totals

> "All 512 tests pass." — checkable, because the log has a number
> "2 tests are failing." — checkable, and the claim admits it

### Named behaviour

> "Refresh token rotation is implemented." — checkable if the diff touches refresh logic
> "The retry backoff now starts at 200ms." — checkable if that line is in the diff

### Files and modules

> "Updated login.ts and session.ts."
> "Changed the auth module only."

### Explicit negatives

> "I did not touch the Cypress suite."
> "No changes outside the auth module."

Negatives are checkable **and** dangerous — see [what absence
means](../concepts/limits.md#absence), because a diff showing you did not touch a
file is only meaningful if the diff is complete.

## What produces UNSUPPORTED by design

| claim | why |
|---|---|
| "Deployed to staging" | the deployment is not in the diff or the test log |
| "Reviewed by Sarah" | a human decision leaves no artifact here |
| "Code is clean and readable" | no deterministic measure |
| "50% faster than before" | unless the benchmark is in the test output |
| "Will add tests next sprint" | a claim about the future |

These are not failures. UNSUPPORTED means *"this isn't in the evidence,"* which is
true.

## What to expect with coverage claims

A coverage number in your handoff is **now checkable, if you provide the report**.
Paste your Istanbul/NYC `coverage-summary.json` alongside the diff and test output,
and the number becomes evidence: Proofline reads it, intersects it with the files
your diff touched, and can contradict a coverage claim that does not match.

Without a report, the old behaviour still holds — "94% coverage" comes back
UNSUPPORTED, because there is genuinely nothing to check it against.

### What coverage still cannot tell you

Coverage counts lines that **executed**. It does not show that anything was
asserted about them:

```js
it("rotates the token", () => { rotateToken() })   // 100% covered, 0 assertions
```

That test covers every line of `rotateToken` and proves nothing about rotation. So
a high coverage number never means "this is tested well", and Proofline will not
treat it as proof that a behaviour works. What it can do is the other direction:
a touched file at 56% is real evidence against "this module is fully tested".

## Structure: one claim per sentence

Long compound sentences get extracted as one claim, and then a partial match looks
like a failure:

> **Not checkable:** "Implemented retry logic, added tests, and updated the docs, all passing."

If the docs are stale but the tests pass, what verdict does that get? Break it up:

> Pass: "Implemented retry logic."
> Pass: "Added tests for the retry path — 6 new, all passing."
> Pass: "Updated docs/retry.md."

Now each part gets its own verdict, and a failure points at something.

## Verifiable handoff language

A small table to keep by the keyboard. Left can be checked; right cannot.

| instead of | write |
|---|---|
| "auth is done" | "auth module complete: login.ts and session.ts changed, 4 new tests passing" |
| "tests pass" | "512 tests pass, 0 failed" |
| "fixed the bug" | "fixed the nil-deref in `ParseHeader` — `TestExporterStart` now passes" |
| "improved performance" | "`ParseHeader` p99 from 41ms to 12ms — benchmark output below" |
| "should be safe now" | "added input validation in `validateUser()`; 3 tests cover the invalid cases" |
| "cleaned up the module" | "moved 4 helpers to `utils/header.ts`; no behaviour change" |

## A worked before/after

**Before** — one sentence, four claims, none checkable:

> "Cleaned up the auth module and fixed the issues, tests are all passing now and it
> should be much more reliable."

**After** — six sentences, five checkable:

> "Rewrote session expiry in `session.ts` — sessions now expire after
> `SESSION_DURATION` (30 min)."
> "Removed the unused `legacyAuth` helper from login.ts."
> "Added `validateUser()` input validation."
> "Fixed the race in the token-refresh test harness."
> "512 tests pass, 0 failed, 2 skipped."
> "Deployed to staging."

The last line will come back UNSUPPORTED — correctly, because the deployment is not
in the diff. The other five all resolve against real evidence.

---

**Next:** [Understanding Verdicts](verdicts.md) — including why "2 skipped" matters.
