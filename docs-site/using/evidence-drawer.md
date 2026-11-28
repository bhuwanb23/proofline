# The Evidence Drawer

Click any claim and the drawer opens. It is the answer to "why did Proofline say
that?" — and it is deliberately built so you can check the answer rather than
trust it.

## What is in it

### 1. The verdict and the claim

The claim as it was extracted, its type, and the verdict. If a guard adjusted the
verdict — for example, softening CONTRADICTED to UNKNOWN because the diff was
truncated — the adjustment appears here as a plain sentence, not a code.

### 2. The cited evidence atoms

The specific pieces of evidence the verdict rests on. These are **not** model
output. Every atom is minted by the Rust parser from your diff and test log:

| atom | says |
|---|---|
| `diff_files` | "2 file(s) changed, +4 / −0 lines" |
| `diff_modules` | "Modules touched: auth" |
| `test_total` | "4 test(s) reported by the Jest parser" |
| `test_passed` | "2 test(s) passed" |
| `test_failed` | "2 of 4 test(s) failing (refresh token rotation, session timeout)" |
| `diff_truncated` | "the diff was truncated — absence cannot be proven" |
| `diff_empty` | "no parseable diff was provided" |

The model may **cite** an atom id. It cannot **create** one. If it cites an id the
parser never minted, `guardVerdict` strips the citation and records it in
`rejectedCitations` — which is why "the evidence is never invented" is literally
true and not a marketing line.

### 3. The abstracted summary

**The exact payload the cloud model received**, recorded at extraction time. It
contains file names, counts, module names and claim text — not your source lines.
This panel exists so the privacy claim is auditable instead of asserted.

### 4. Provenance badges

Where each stage ran:

| badge | means |
|---|---|
| On-Device On-Device | extraction ran in your browser; your code stayed local |
| Cloud Cloud | extraction ran in the cloud — the app says why |
| Human | the verdict is your override, not the model's |

Read these as facts about that run, not about the product in the abstract. The
cloud badges are the honest ones to watch.

### 5. The override form

At the bottom: set a verdict yourself, give a reason, save. The original AI
verdict is preserved; yours is recorded as `human_override` with your reason.

## How to use it as a reviewer

When you see a verdict you disagree with:

1. **Look at the atoms first.** If the atoms do not contain what the verdict
   claims, that is a bug worth reporting — the guard should have caught it.
2. **Look at the abstracted summary.** If your claim was misread because the
   summary lost something, that is a finding about the abstraction, not the model.
3. **Then override, with a reason.** The reason is the valuable part. It is how
   accuracy gets measured honestly.

## What the drawer does not show

- Your raw diff or test output. Those stay in the browser; the drawer shows the
  atoms derived from them and the abstraction sent onward.
- The model's reasoning as prose. The model's *conclusions* are shown with
  citations; a model's narration of its own reasoning is not evidence and is not
  presented as such.

---

**Next:** [Human Override](override.md)
