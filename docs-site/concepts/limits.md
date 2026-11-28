# What Proofline Cannot Catch

Proofline checks whether a handoff's claims match the evidence. Anything the
evidence cannot contain, it cannot check — and it should not pretend otherwise.

## The rule

> If a careful reviewer with only your diff and your test log could not settle the
> claim, Proofline cannot either.

## By claim type

### Human actions

*"Reviewed by Sarah."* *"Approved by the team."* *"Discussed with security."*

A review leaves no artifact in a diff. These come back **UNSUPPORTED** — which is
accurate and often reads as failure to people who wrote perfectly true things.

### External systems

*"Deployed to staging."* *"Rolled back in production."* *"Migration applied to the
replica."*

Deployment state lives in your infrastructure, not in git. **UNSUPPORTED.**

This is the one to warn your team about: almost every handoff ends with "deployed
to staging," and it will always be UNSUPPORTED. That is correct behaviour, not a
bug.

### Performance claims

*"50% faster than before."* *"P99 dropped to 12ms."*

Checkable **only if the benchmark output is in your test log**. A diff shows that
you changed a loop; it does not show the loop got faster.

### Subjective quality

*"Cleaner."* *"More maintainable."* *"Better error handling."*

No deterministic measure exists. UNSUPPORTED, always.

### Future promises

*"Will add tests next sprint."* *"Following up with docs."*

Not evidence-settleable. A future claim has no artifact yet.

### Coverage numbers

*"94% test coverage."*

**Not currently parsed.** Proofline reads test pass/fail/skip counts; it does not
read coverage reports. A true coverage claim will come back UNSUPPORTED.

This is a gap, not a philosophical limit — coverage is deterministic and could be
parsed. It is listed here because the design documents claim coverage is a strength,
and that claim is wrong for the shipped code.

## <a name="absence"></a>Absence, and why it is subtle

*"I did not touch the database layer."*

Absence claims are checkable **only against a complete diff.** Two failure modes:

**A complete diff that doesn't mention a file** genuinely supports "I didn't touch
it."

**A truncated or scoped diff** proves nothing about absence. If your diff cut off
at 10,000 lines, anything could be in the rest. Proofline marks this and softens
absence-based verdicts to UNKNOWN — see [truncation](../using/diff.md#very-large-diffs).

The distinction is: *could the evidence have shown the thing, if it were there?*
If yes, absence is meaningful. If no, it is not.

## Handoff quality is a hard limit

The largest source of bad results is not the model. It is a handoff that states
nothing checkable:

> "Cleaned up some auth stuff, should be better now."

No model can verify that. If your run comes back empty or all-UNSUPPORTED, the
first thing to read is [What Makes a Good
Handoff](../writing-good-handoffs.md).

## What Proofline deliberately does not do

- **Does not judge code quality.** It checks claims against evidence, not whether the evidence is good.
- **Does not run your tests.** It reads the output you paste.
- **Does not need your repository.** No git integration, no clone, no OAuth to your source.
- **Does not claim completeness.** A claim absent from the diff is not a claim Proofline checked.

---

**Next:** [Troubleshooting](../troubleshooting/index.md)
