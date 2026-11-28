# Troubleshooting

Four problems account for almost every report. Read them in this order — the first
is the most common by a wide margin.

| problem | most likely cause |
|---|---|
| [Verdict accuracy is low for my handoffs](accuracy-low.md) | the handoff states nothing checkable — **start here** |
| [Gemini Nano not available](nano.md) | browser support, or disk, or the download was declined |
| [My diff isn't being parsed correctly](diff.md) | two-dot instead of three-dot `git diff`, or a summary instead of a diff |
| [Claims seem wrong or incomplete](claims.md) | extraction paraphrase, or a compound sentence |

## The general first response

Before reporting anything, open the evidence drawer on one bad verdict and check
whether the **cited atoms** actually say what the verdict claims.

- If the atoms are wrong → a parser problem. [Report it](diff.md).
- If the atoms are right but the verdict is wrong → a model problem. [Report
  it](claims.md), and override with a reason.
- If both are right and the claim just isn't checkable → read [What Makes a Good
  Handoff](../writing-good-handoffs.md). Not a bug.

That triage takes thirty seconds and lands your report in the right place.
