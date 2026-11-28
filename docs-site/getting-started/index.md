# Getting Started

| page | what it answers |
|---|---|
| [What is Proofline?](what-is-proofline.md) | what it does, the five verdicts, what it is not |
| [Quick Start](quick-start.md) | the sixty-second sample walkthrough |
| [Your First Real Verification](first-real-verification.md) | getting a correct diff and test output, and judging the result honestly |

## The short version

1. Paste a handoff, the git diff, and the test output.
2. Proofline extracts each claim and checks it against the evidence.
3. Every claim gets SUPPORTED, CONTRADICTED, UNSUPPORTED, STALE, or UNKNOWN —
   with the evidence cited.
4. You can override any verdict.

## The two mistakes to avoid

**Pasting a summary instead of a diff.** Proofline counts files and lines from the
diff body. A file listing is not a diff.

**Judging the tool on a vague handoff.** Proofline verifies what is stated
explicitly. A handoff that states nothing checkable gets nothing back. Read [What
Makes a Good Handoff](../writing-good-handoffs.md) first if your first run is
empty.
