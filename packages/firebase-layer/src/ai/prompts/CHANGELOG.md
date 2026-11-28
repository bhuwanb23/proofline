# Prompt changelog

Per-version record for `claim_extraction_prompt_version`. Required by Phase 2.3.5:
each version states what changed, its metrics against the previous version, and
what is still wrong.

**Read this before flipping the Remote Config key.** A version that has no entry
here has not been evaluated, and a config flip to it is an untested prompt in
production.

## How a version ships

1. Copy the newest `extraction-vX.Y.ts` to the next version number. Change only
   what the failure-mode analysis justifies.
2. Add it to `EXTRACTION_PROMPTS` in `registry.ts`.
3. Run `pnpm eval:prompt --version vX.Y` against the annotated dataset,
   capturing predictions to JSON.
4. Record the scorecard below — including the numbers that got WORSE.
5. Deploy. Flip the Remote Config key. If the live metrics disagree, flip it
   back: rollback is a config change, never a redeploy.

---

## v1.2 — pending evaluation

**Status: written, not yet scored at 20+ handoffs.** Ships disabled.

Changes from v1.1:

- **E2 (under-extraction).** New rule 9: a claim with a caveat is still a claim.
  v1.1's tightened rule 1 read as licence to drop whole sentences when part was
  conditional, losing the main assertion in "the migration is done, though I
  still need to backfill".
- **E5 (hedging lost).** Rule 2 extended: hedges are part of the claim. "should
  be fine" was being rewritten as "is fine", turning a hedge into an assertion
  which then got judged CONTRADICTED against evidence that was never disagreeing
  with it.

Metrics vs v1.1: **not yet measured.** Do not promote on the strength of the
reasoning alone — E2 and E5 fixes both ADD claims, and adding claims can lower
extraction precision. That trade is only worth making if CONTRADICTED precision
holds.

Remaining known issues: no version yet distinguishes a claim the author marked
tentative from one they asserted confidently when the hedge is implicit rather
than lexical ("I think the cache is fine").

## v1.1 — pending evaluation

**Status: written, not yet scored at 20+ handoffs.** Ships disabled.

Changes from v1.0:

- **E1 (over-extraction).** Rule 1 tightened so a split only happens where each
  part is separately checkable; a value judgement riding along with an assertion
  is not its own claim.
- New rule 8: granularity follows the evidence. If nothing in the diff or test
  output could confirm a fragment, it is not worth extracting.

Metrics vs v1.0: **not yet measured.**

Known risk: this is the version most likely to trade recall for precision. Watch
F1 and not just precision when scoring it.

## v1.0 — baseline

Shipped in Phase 1. Frozen; text is asserted in `tests/prompt-versions.test.ts`
so historical scores stay comparable.

**Amended in Phase 2.5 (security fix, not a version bump).** A prompt-injection
guard was added to the system instruction of v1.0 — and v1.1, v1.2 — in Phase
2.5.4. This breaks the usual rule that a frozen prompt is never edited, on
purpose, and the reasoning is worth stating because someone will eventually diff
this file against an older copy and wonder:

- The guard is a **structural** property of the task (these three fields are user
  input), not a **tuning** decision. It adds no examples, changes no wording the
  model is judged on, and does not change the definition of a claim.
- Bumping to v1.3 for a security fix would mean the safest operational action —
  rolling the prompt version back to v1.0 — is also the action that **removes the
  injection defence**. A rollback must not be a security regression.
- Consequence, stated plainly: a replay against v1.0 will **not** reproduce a
  pre-2.5 v1.0 run byte for byte. The added sentences are ≈40 tokens at the front
  of the system instruction. Any score measured before 2.5.4 and any score
  measured after are measuring slightly different prompts.

Text is still asserted in `tests/prompt-versions.test.ts`; the assertion was
updated to include the guard, which is how the change is now pinned. If you are
removing the guard to "restore the baseline", you are re-opening the hole.

Baseline scorecard, `eval:prompt --replay eval/replay-v1.0-baseline.json`,
dataset `v1-seed` (9 handoffs, 33 annotated claims, **all synthetic**):

```
Extraction  P 100.0%  R 100.0%  F1 100.0%
            TP 33  FP 0  FN 0
claimType   100.0% over 33 matched claims
Verdicts    overall 81.8% over 33 claims

Per verdict            acc     prec    rec     n
SUPPORTED          100.0%   73.7%   100.0%   14
CONTRADICTED       0.0%    n/a   0.0%   3
STALE              0.0%    n/a   0.0%   2
UNSUPPORTED        90.9%   100.0%   90.9%   11
UNKNOWN            100.0%   75.0%   75.0%   3
```

**These numbers are not a model result.** The replay file is a hand-authored
prediction set built to exercise the scorer, not output from `gemini-3.5-flash-lite`
on those 9 handoffs. It is useful for exactly one thing: proving the scoring
pipeline computes what it claims to, and establishing the shape of a scorecard.
It must not be quoted as v1.0's accuracy.

What the baseline already shows, and what v1.1/v1.2 must not regress:

- **Verdict anchoring (C3) is visible.** The replay never returns CONTRADICTED or
  STALE even where the evidence clearly refutes the claim (2 of 4 tests failing;
  a failed `TestBackoffCapped`). It reads the evidence summary, sees a claim it
  resembles, and returns SUPPORTED. That is why SUPPORTED precision is 73.7%
  while SUPPORTED recall is 100% — the failure mode is over-eagerness to confirm.
  **C1 (false SUPPORTED) is the critical failure in the taxonomy and it is
  already present.**
- The gate fails, correctly, on both CONTRADICTED precision (`n/a` — never
  predicted) and SUPPORTED precision. An unmeasured metric fails rather than
  passing silently.

Known issues carried out of Phase 1:

- No sentence-level context in the extraction prompt: a handoff paragraph that
  changes subject mid-way produces claims with the wrong subject.
- `claimType` confusion between `completion` and `other` on vaguely-scoped
  assertions ("the runbook is up to date").
