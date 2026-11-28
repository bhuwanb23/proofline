# Understanding Verdicts

Five verdicts. The difference between three of them is the difference between
"I couldn't check that" and "that's wrong," and Proofline is careful about which
one it says.

> **Spelling note:** the product and API say **CONTRADICTED**. Some older design
> documents say "CONTRADICTORY". They are the same verdict; the shipped spelling is
> CONTRADICTED.

---

## SUPPORTED

**The evidence shows the claim is true.**

> *"Added `validateUser()` input validation."*
> diff includes `+ import { validateUser } from './validation';` in `login.ts`

Supported is not a compliment. It means the claim and the evidence agree. It does
**not** mean the code is good, the tests are comprehensive, or the work is done.

---

## CONTRADICTED

**The evidence shows the claim is false.**

> *"All unit tests are passing."*
> test output: `Tests: 2 failed, 2 passed, 4 total`

This is the verdict the product exists for, and the one it is most careful about.
A CONTRADICTED verdict always cites the specific evidence that produced it — the
failed test name, the line that disagrees.

### When CONTRADICTED is suppressed

**Truncated diff.** On a partial diff, CONTRADICTED softens to UNKNOWN for claims
that depend on absence. The tool will not accuse someone on evidence it only
partly has.

**Uncited.** If the model says CONTRADICTED without citing a real atom, the
citation is stripped and the adjustment is shown in the drawer as
`adjustmentReason`.

**Low confidence.** Below the confidence threshold, the result is reported with
its confidence rather than promoted to an accusation.

### Why CONTRADICTED precision is the metric that matters

Of the claims Proofline labels CONTRADICTED, how many really are? If that number is
low, the tool is accusing people wrongly — which is worse than saying nothing.

The project's own accuracy gate requires **90% CONTRADICTED precision** before
Phase 3. Read [Verdict Accuracy](../concepts/accuracy.md) for the measured number,
which is not currently met on every prompt version.

---

## UNSUPPORTED

**The evidence does not show the claim. It may still be true.**

> *"Deployed to staging environment."*
> there is no deployment evidence in a diff or a test log

This is the most misread verdict. UNSUPPORTED is **not** a lie detector. It says:
*this cannot be confirmed from what I was given.* The deployment may have happened.
It is simply not in the evidence.

Common UNSUPPORTED claims:

- deployments, releases, rollbacks
- human actions — review, approval, a conversation
- opinions and quality judgements
- future promises
- claims about systems outside the diff

If everything in your handoff is UNSUPPORTED, the handoff is describing things the
evidence cannot contain — see [What Makes a Good
Handoff](../writing-good-handoffs.md).

---

## STALE

**The evidence is real but older than the claim implies.**

If the diff and tests are from three weeks ago and the handoff reads as though the
work just landed, that is a STALE claim. The evidence still supports the *content*;
the problem is timing.

Thresholds: a gap of **7 days** triggers staleness, **30 days** is strong
staleness. Both are configurable.

STALE is deliberately **not** softened by truncation. Truncation cannot make
evidence younger or older — staleness is not an absence claim.

### What STALE is not

It is not "the code changed since." It compares the timestamp carried in the
evidence against the handoff's own temporal language. If the evidence carries no
timestamp, no staleness signal exists — the app does not guess at one.

---

## UNKNOWN

**The evidence is insufficient to decide either way.**

Unknown is an honest answer and a common one. Causes:

- the diff was truncated
- the claim is ambiguous enough that two readings are defensible
- the evidence is present but neither confirms nor refutes

**A tool that never says UNKNOWN is a tool that guesses.** The proportion of
UNKNOWN is a health signal, not a failure rate.

---

## The comparison table

|  | claim true? | evidence present? |
|---|---|---|
| SUPPORTED | yes, as far as evidence goes | yes, and it agrees |
| CONTRADICTED | **no** | yes, and it disagrees |
| UNSUPPORTED | unknown — maybe true | no |
| STALE | probably true, but old | yes, but outdated |
| UNKNOWN | unknown | insufficient |

The gap between CONTRADICTED and UNSUPPORTED is the whole product philosophy: only
one of them is an accusation, and it is never made on partial evidence.

---

**Next:** [The Evidence Drawer](evidence-drawer.md) — where each verdict shows its
work.
