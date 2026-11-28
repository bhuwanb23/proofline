# Human Override — When and How

The model can be wrong. When it is, you correct it — and the correction is kept.

## How

Open the evidence drawer for the claim, scroll to the override section, choose a
verdict, write a reason, save.

The record then holds:

- your verdict, marked `human_override`
- your reason, verbatim
- the original AI verdict, still there

Nothing is overwritten. An override is an annotation on top of a machine judgement,
not a deletion of it.

## When to override

**The model got the evidence wrong.** It cited a passed test to support "tests
failing". Override, say why.

**The model got the interpretation wrong.** The claim meant something narrower than
the model read. Override, and quote the intended reading.

**The verdict is technically right but misleading in context.** This is the
subtlest one and the most worth recording.

## When not to override

**Because you dislike the verdict.** A CONTRADICTED you disagree with is exactly
the case the override log needs to capture *as disagreement*. If you override it to
make the dashboard look better, you destroy the signal.

**Because the claim was badly written.** If Proofline misread a vague sentence,
the fix is the handoff, not the verdict. Overriding hides a handoff-quality problem
that the tool is correctly surfacing.

## Why it matters beyond your session

Overrides are the only place ground truth enters the system. Everything else is
model output or parser output. Phase 3's accuracy measurement depends on
overrides and human judgements being honest — an override made to tidy a screen is
a corrupted measurement.

The rule of thumb: **override when you can point at the evidence that contradicts
the verdict.** Not when you can explain why you wish it were otherwise.

---

**Next:** [Why On-Device?](../concepts/on-device.md)
