# Claims Seem Wrong or Incomplete

## Symptom A — zero claims found

> The handoff had no checkable claims.

This is an answer, not an error. Your handoff contained no statement the evidence
could settle. See [What Makes a Good Handoff](../writing-good-handoffs.md) — this
is overwhelmingly a writing problem, and it is the single most common report.

Ask of each sentence: *could a reviewer with just my diff and test log check this?*
If none can, zero claims is correct.

## Symptom B — a claim was reworded

The extractor sometimes paraphrases instead of quoting:

> handoff: "dropped from 3 minutes to 40 seconds"
> extracted: "down from 3 minutes to 40 seconds"

Usually harmless. Occasionally the rewrite changes what the claim asserts, and then
the verdict is judging something you didn't say.

**This is a known measured failure mode** — see [Verdict
Accuracy](../concepts/accuracy.md#the-known-failure-modes). A newer extraction
prompt reduces it but is not yet the default.

**Workaround:** check the claim text in the drawer. If it doesn't match your
intent, override with the correct reading. Your override is the ground-truth signal
the accuracy work depends on.

## Symptom C — a compound sentence got one verdict

> "Implemented retry logic, added tests, and updated docs."

One claim, one verdict, even though the docs line may be false. Write one claim per
sentence — [see the habit](../writing-good-handoffs.md#1-one-claim-per-sentence).

## Symptom D — a claim seems to have been dropped

If the model found fewer claims than you can see in your own text, check whether
the missing statements are actually checkable. "Should be safer now" is not a
checkable claim, whatever it means to you.

## Reporting a real extraction bug

Include the handoff text, the extracted claim list, and what you expected instead.
An extraction bug is reproducible from those three things — the same handoff and
the same prompt version produce the same claims at the same temperature.
