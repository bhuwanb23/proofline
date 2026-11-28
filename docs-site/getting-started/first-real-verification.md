# Your First Real Verification

The sample is clean. Your own handoff will not be, and the first run is usually
disappointing for a reason that has nothing to do with the software. This page
walks through doing it properly.

## 1. Pick a handoff you have already written

Not one you write now. A real PR description from the last month, ideally one you
shipped and someone else reviewed. You remember what you meant, which makes it
easy to judge whether Proofline understood you.

## 2. Get the diff right — this matters more than anything else

The diff is the primary evidence. A wrong diff produces wrong verdicts, and the app
cannot tell that you gave it the wrong one.

**For a PR:**

```bash
gh pr diff 412
```

**For your working branch:**

```bash
git diff main
```

**For the last commit only:**

```bash
git diff HEAD~1
```

### Use the three-dot form for a branch, not two-dot

```bash
git diff main...HEAD    # correct: changes since you branched
git diff main           # different: also shows changes on main since then
```

The two-dot form compares the tips, so if `main` moved while you worked, you get
their commits inverted into your diff. This is the most common cause of a confusing
first run.

### What the diff must include

- full file paths (a `diff --git a/… b/…` header)
- the `+`/`−` lines themselves

Do not paste a file listing, a commit log, or a summary. Proofline counts files
and lines from the diff body; a summary has neither.

## 3. Get real test output, not a summary

Paste the raw output of the test runner — the thing that scrolls past in your
terminal, including the frows of dots and the `FAIL` blocks.

Supported on the first try:

| runner | notes |
|---|---|
| Jest | including `●` failure blocks |
| Vitest | including `Tests  2 failed | 2 passed` |
| Pytest | `== 2 failed, 510 passed ==` |
| Go test | `--- FAIL: TestName` |
| Mocha | passing/failing counts |
| JUnit XML | `<testsuite tests= failures=` attributes win over parsed counts |
| any PASS/FAIL format | generic fallback |

**Do not paste** `echo "all tests passed"`. A shell echo is not test output. If
your CI only shows a green check, get the log — the counts are the evidence.

## 4. Run it and read the processing steps

The step list is honest about what it is doing, and a failure in a step tells you
where to look:

| step | if it stalls or fails |
|---|---|
| Loading on-device model | Nano unavailable → falls back to cloud, and says so |
| Parsing evidence | malformed diff, or test output the parser could not read |
| Extracting claims | handoff had no checkable claims — rewrite it (§5) |
| Classifying claims | model or quota problem |

## 5. The most likely disappointing outcome: zero claims

If Proofline finds no verifiable claims, that is a real answer and not a bug. The
model could not find a statement in your handoff that evidence could settle:

> "Cleaned up some auth stuff, should be better now."

There is nothing there to check. That is a **write-better-handoff** problem, not a
Proofline problem, and it is common enough that the entire [next
page](../writing-good-handoffs.md) is about it.

## 6. Judge the verdicts, not the count

A good first run is not one where everything is SUPPORTED. It is one where every
verdict matches your own reading of the evidence.

For each CONTRADICTED verdict, open the drawer and check the cited evidence. If
Proofline is wrong, **override it and say why** — that correction is logged and is
how the accuracy numbers get honest. If Proofline is right and it caught something
you missed, that is the moment the product exists for.

---

## Next

- [Understanding Verdicts](../using/verdicts.md)
- [What Makes a Good Handoff](../writing-good-handoffs.md)
- [Verdict Accuracy — What to Expect](../concepts/accuracy.md)
