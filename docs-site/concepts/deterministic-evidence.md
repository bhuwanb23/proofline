# What is Deterministic Evidence?

A model that can invent a test count is a model that can invent a failure. The
central design decision in Proofline is that it structurally **cannot** — not
because the prompt asks it nicely, but because the model is never given the
opportunity.

## The two-track design

```
                    ┌──────────────────────────┐
 diff + test output │  Rust parser (WASM)      │ → evidence atoms
                    │  deterministic, no AI    │   with fixed ids
                    └──────────────────────────┘
                              │
                    ┌─────────▼────────────────┐
                    │ model (local or cloud)   │ → may CITE atom ids
                    │                          │   cannot CREATE them
                    └─────────┬────────────────┘
                              │
                    ┌─────────▼────────────────┐
                    │ guardVerdict             │ → strips invented ids
                    └──────────────────────────┘
```

## What "deterministic" means here

The same diff and the same test output always produce the same atoms. No sampling,
no temperature, no model. Run it a thousand times: `test_failed` says "2 of 4
failing" every time.

That property is what makes a count citable as evidence. A number a model produced
is an estimate; a number a parser produced is a fact about your input.

## What the atoms are

A fixed vocabulary, minted in `buildAtomsFromEvidence`:

| id | example statement |
|---|---|
| `diff_files` | "2 file(s) changed, +4 / −0 lines" |
| `diff_modules` | "Modules touched: auth" |
| `test_total` | "4 test(s) reported by the Jest parser" |
| `test_passed` | "2 test(s) passed" |
| `test_failed` | "2 of 4 test(s) failing (refresh token rotation, session timeout)" |
| `diff_truncated` | "the diff was truncated before on-device processing — absence cannot be proven" |
| `diff_empty` | "No parseable diff was provided." |
| `parse_<code>` | "Parser note: no test counts in output" |

Note how some atoms carry meaning beyond the number. `diff_truncated` is not a
measurement, it is a **constraint on what any verdict may conclude** — and it is
attached deterministically, before the model runs.

## Why this is not pedantry

Consider the failure this design prevents. A model reading a long pytest log with
`2 skipped` at the end could report "512 passed, 0 failed" — which is *true* and
*deeply misleading*, because two tests were skipped and skipping is how people make
CI green.

With deterministic counts, the atom is `512 total, 510 passed, 2 skipped`. The
model can misread that; the model cannot change it. And if it produces a verdict
that contradicts the atom, the citation is visible and checkable in the drawer.

## The guard is the enforcement, not the prompt

Prompts are requests. `guardVerdict` is code:

```ts
const allowed = new Set(atoms.map((atom) => atom.id));
const kept = raw.citedAtomIds.filter((id) => allowed.has(id));
const rejected = raw.citedAtomIds.filter((id) => !allowed.has(id));
```

Any id the parser did not mint is **dropped and reported**. The drawer never shows
an invented citation as evidence, because there is no code path that would let it.

Two more guards run here:

**Truncation softening.** A truncated diff can prove presence, never absence. So
CONTRADICTED and UNSUPPORTED soften to UNKNOWN when the diff is partial — except
STALE, which truncation cannot affect.

**Verdict adjustment is recorded.** Any change is surfaced as a plain sentence in
the drawer, not swallowed.

## What is still probabilistic

The **mapping from prose to claim** is a model judgement, and the **verdict given
those atoms** is a model judgement. Both can be wrong. What is deterministic is
the evidence both rest on.

That is the honest split:

- **evidence** — deterministic, local, invented by nobody
- **interpretation** — model judgement, measured, and sometimes wrong

Read [Verdict Accuracy](accuracy.md) for how wrong it currently is.

---

**Next:** [Verdict Accuracy — What to Expect](accuracy.md)
