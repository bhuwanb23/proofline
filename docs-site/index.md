# Proofline Documentation

Proofline checks a developer handoff against the code that actually changed. Paste a
PR description, a git diff and a test log; get a verdict per claim, with the
evidence attached.

## Start here

1. **[What is Proofline?](getting-started/what-is-proofline.md)** — two minutes
2. **[Quick Start](getting-started/quick-start.md)** — the sample, sixty seconds
3. **[What Makes a Good Handoff](writing-good-handoffs.md)** — **the most important page**

## The whole tree

### Getting Started
- [What is Proofline?](getting-started/what-is-proofline.md)
- [Quick Start](getting-started/quick-start.md)
- [Your First Real Verification](getting-started/first-real-verification.md)

### Using Proofline
- [Handoff Text — What Works Best](using/handoff-text.md)
- [Git Diff — How to Get the Right Output](using/diff.md)
- [Test Output — Supported Formats](using/test-output.md)
- [Understanding Verdicts](using/verdicts.md)
- [The Evidence Drawer](using/evidence-drawer.md)
- [Human Override](using/override.md)

### Concepts
- [Why On-Device?](concepts/on-device.md)
- [What is Deterministic Evidence?](concepts/deterministic-evidence.md)
- [Verdict Accuracy — What to Expect](concepts/accuracy.md)
- [What Proofline Cannot Catch](concepts/limits.md)

### Troubleshooting
- [Gemini Nano Not Available](troubleshooting/nano.md)
- [My Diff Isn't Being Parsed Correctly](troubleshooting/diff.md)
- [Claims Seem Wrong or Incomplete](troubleshooting/claims.md)
- [Verdict Accuracy is Low](troubleshooting/accuracy-low.md)

---

## The most important page

**[What Makes a Good Handoff for Proofline](writing-good-handoffs.md)** — Proofline
verifies what is explicitly stated. A handoff that states nothing checkable gets
nothing back, and the most common reason people think the tool is bad is that they
pasted a paragraph with no claims in it.

## Honest status

Proofline is in beta. Its measured verdict accuracy is **71.4% overall** on a
nine-handoff synthetic set, with **50% CONTRADICTED precision** — below the
project's own bar of 75% / 90%. Every number is published, with its provenance, on
the [accuracy page](concepts/accuracy.md). Treat a CONTRADICTED badge as a lead to
investigate, not a verdict.
