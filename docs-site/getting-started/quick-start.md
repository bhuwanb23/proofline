# Quick Start — the sample walkthrough

Six steps, about sixty seconds. No account needed.

## 1. Open the app and choose "Explore without an account"

On the sign-in screen, the second button. You land on the onboarding overlay
because you have no handoffs yet.

The overlay explains what Proofline does and offers two paths:

- **Try with sample data** — recommended, takes 60 seconds
- **Use my own data** — goes straight to the standard form

Choose the sample. Demo mode holds everything in memory and never writes to a
server.

## 2. Three fields are already filled

The form has three inputs. With sample data they contain:

- **Handoff text** — a short PR-style description
- **Git diff** — a real 2-file unified diff
- **Test output** — Jest/Vitest styled output

Read them. What you are about to watch is the app disagreeing with the first one
based on the other two.

## 3. Click "Verify handoff"

You will see five processing steps. Two of them are worth watching:

- **Loading on-device model** — the first run downloads and starts Gemini Nano in
  your browser. This can take a while on a cold cache.
- **Parsing evidence** — a Rust parser compiled to WebAssembly reads the diff and
  test output. This is deterministic; no model is involved.

## 4. Read the verdict badges

You should see **two CONTRADICTED** claims. The sample handoff says the refresh
token rotation is "implemented and tested", and its own test output says:

```
● refresh token rotation › should rotate token on each request
  Expected: new token to be different from old token
  Received: same token returned
```

That is Proofline working. The author believed it. The test disagreed.

## 5. Click a claim to open the evidence drawer

The drawer shows, for that claim:

- the **verdict** and why it was reached
- the **evidence atoms** it cited — the actual test counts and file changes
- the **abstracted summary** the cloud model received
- where the inference ran (on-device or cloud)

## 6. Disagree with a verdict? Override it

At the bottom of the drawer, you can set a verdict yourself and give a reason. Your
override is marked `human_override` and the original AI verdict is kept in the
record. Proofline is a tool that assists a reviewer, not one that replaces them.

---

## Next

The sample is deliberately simple. Your own handoffs are messier, and their
quality varies enormously. Read [Your First Real
Verification](first-real-verification.md), and — more importantly — [What Makes a
Good Handoff](../writing-good-handoffs.md) before you conclude anything from a
disappointing first run.
