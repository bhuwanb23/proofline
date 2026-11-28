# What is Proofline?

Proofline checks a **developer handoff** against the code that actually changed.

A handoff is the prose a developer writes when handing work to someone else: a PR
description, a standup update, a transition doc. It is the most trusted document in
a codebase and the least verified one. It says *"all tests passing"*, *"refresh
token rotation implemented"*, *"deployed to staging"* — and the reviewer reads it
and moves on.

Proofline reads that prose, extracts every checkable claim, and checks each one
against two things:

- the **git diff** — what actually changed
- the **test output** — what the tests actually reported

Each claim gets one verdict, with the specific evidence behind it.

## The one thing Proofline does that grep cannot

Anyone can search a diff for a filename. The hard part is that handoff prose and
evidence are written in different vocabularies:

> *"The refresh token rotation has been implemented and tested."*

The diff contains `rotateRefreshToken()`. The test output contains:

```
FAIL  src/auth/refresh.test.ts
  ● refresh token rotation › should rotate token on each request
    Expected: new token to be different from old token
    Received: same token returned
```

Nothing string-matches. But the claim is false, and its own test says so.
Connecting those is what the semantic model is for.

## The five verdicts

| verdict | means |
|---|---|
| **SUPPORTED** | the evidence shows the claim is true |
| **CONTRADICTED** | the evidence shows the claim is **false** |
| **UNSUPPORTED** | the evidence does not show the claim; it may still be true |
| **STALE** | the evidence is real but older than the claim implies |
| **UNKNOWN** | the evidence is insufficient to decide either way |

The distinction between UNSUPPORTED and CONTRADICTED matters more than it looks.
UNSUPPORTED says *"I can't see this here."* CONTRADICTED says *"the evidence says
this is wrong."* Only one of those is an accusation, and Proofline only makes it
when it can point at the line that justifies it. Read [Understanding
Verdicts](../using/verdicts.md) for the full treatment.

## What Proofline is not

It is **not** a linter, a test runner, or a code reviewer. It does not judge whether
your code is good. It checks whether the **description of your code** matches your
code. That is a narrower job than it first appears, and the narrowness is what
makes it reliable.

It also cannot check things the evidence cannot contain. A deployment, a
conversation, an opinion, a promise about next sprint — see [What Proofline Cannot
Catch](../concepts/limits.md).

## Try it without an account

The app has an **"Explore without an account"** button on the sign-in screen that
loads a sample handoff with mixed results. It takes about sixty seconds and shows
you both CONTRADICTED verdicts the sample is built to produce.
