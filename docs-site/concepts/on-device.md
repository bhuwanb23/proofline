# Why On-Device?

Proofline runs two kinds of AI work, in two places, for different reasons.

```
 your diff ──┬─▶ Rust parser (WASM, in your browser)  → evidence atoms
             │                                          deterministic, no model
             └─▶ on-device model (Gemini Nano)         → claims + abstract summary
                        │
                        ▼
                 abstracted summary  ──▶ cloud model   → per-claim verdicts
                 (file names, counts,                     semantic reasoning
                  module names, claims)                   over atoms only
```

The design intent: **your source code never has to leave the browser** for the
part that needs to see it in full.

## Why on-device for extraction

Extraction is the stage that must read the whole diff. It is also the stage where
a model could, in principle, exfiltrate or memorise proprietary code. Running it
locally means the full text is processed on hardware you control.

The on-device model produces two things:

1. the **claims** it found in your handoff
2. an **abstraction** — a summary of the evidence using file names, counts and
   module names rather than source lines

## Why cloud for the reasoning

Judging whether "refresh token rotation is implemented" is supported by
"`test_failed`: refresh token rotation, should rotate token on each request" is a
semantic task that needs a larger model than comfortably runs in a browser tab.

The cloud model receives the abstraction and the claim text. In the intended path
it does **not** receive your diff.

## The honest caveat, stated plainly

**The on-device path is a preference, not a guarantee.**

If Gemini Nano is unavailable — not installed, unsupported Chrome, no disk space,
download declined — the SDK falls back to cloud, and the fallback runs the
**same extraction prompt over your raw diff and raw test output**. Your source
code is sent to the API.

The app tells you this before it happens, in the processing line:

> Cloud Processing in cloud — on-device model unavailable. Code context is not
> stored.

So:

- **"Your code stays in your browser"** is true **when the on-device model is
  available**, which is the common case on current Chrome.
- **"Your code never leaves your browser"** is **not true in general.** If you are
  verifying code you may not send to a third party, check the routing badge before
  you paste, or run in an environment with Nano installed.

We would rather say this here than have you discover it in a security review. The
fix — blocking the cloud fallback, or redacting it end-to-end — is a planned
product change, not a documentation matter.

## What is true on every path

**The evidence atoms are always produced locally.** They are minted by the Rust
parser, in the browser, before any model call. No model — local or cloud — can
invent a test count or a file path. Invented citations are stripped.

So even when extraction falls back to cloud, the *numbers* in a verdict are
deterministic and local. Only the reading of your prose is remote.

## Checking it yourself

The evidence drawer has an **Abstracted** panel showing the exact payload the cloud
tier received. If you want to audit the privacy claim, that panel is the audit.

---

**Next:** [What is Deterministic Evidence?](deterministic-evidence.md)
