# Test Output — Supported Formats

Test counts are **deterministic evidence**. They come from a Rust parser that runs
in your browser, not from the model — which is what lets Proofline say it never
invents a test count.

## Supported on the first try

| runner | the shape it looks for |
|---|---|
| **Jest** | `Tests: 2 failed, 2 passed, 4 total` |
| **Vitest** | `Tests  2 failed | 2 passed (4)` |
| **Pytest** | `== 2 failed, 510 passed, 2 skipped in 41.2s ==` |
| **Go test** | `--- FAIL: TestName (0.00s)` and `ok` / `FAIL` package lines |
| **Mocha** | `passing` / `failing` counts |
| **JUnit XML** | `<testsuite tests="4" failures="2" errors="0" skipped="0">` |
| **generic PASS/FAIL** | lines containing `PASS` and `FAIL` |

Bonus formats: GitHub Actions job summaries and CircleCI output are recognised
where they appear.

## JUnit XML is trusted over counting

If the file carries `<testsuite tests= failures= skipped=>` attributes, those
numbers win over anything the parser would infer from the text. Structure beats
prose.

Cap: 200 `<testcase>` entries are read. Beyond that the counts still come from the
attributes.

## Skipped is not passed

This is the one to internalise:

```
Tests:  2 skipped | 510 passed (512)
```

- total **512**, passed **510**, skipped **2**
- the fact that 512 = 510 + 2 is the point: **a skipped test did not run**

A handoff that says *"the suite is fully green at 512"* is a **CONTRADICTED**
claim, and it is one of the most valuable catches Proofline makes. Someone got CI
green by skipping the two tests that were failing.

Proofline's own accuracy gate once scored exactly that case as SUPPORTED. It was
one of the errors that forced a prompt revision — see [Verdict
Accuracy](../concepts/accuracy.md).

## Failure names matter

The parser keeps failing test names (cap 200). They let the model connect a claim
to a specific failure without inventing anything:

```
● refresh token rotation › should rotate token on each request
  Received: same token returned
```

> "Refresh token rotation has been implemented and tested."

The claim is CONTRADICTED by the test's own name and message. Neither the file path
nor the phrase appears in the claim.

## What is not test output

| pasted | result |
|---|---|
| `echo "all tests passed"` | not parsed; no counts |
| a CI green check screenshot text | nothing to count |
| `npm test` with zero test files | `no_test_counts_in_output` |
| an empty string | `empty_test_output` |

These produce the codes above rather than a silent zero, so the drawer can say why.

## If your format is not supported

It falls into the generic PASS/FAIL path, which counts lines containing `PASS` and
`FAIL`. That is crude but usually right for single-suite outputs and wrong for
parallel-runner output that prints both words per line.

Signs your format was read crudely: counts that look like the number of log lines
rather than the number of tests. [Tell us](../troubleshooting/index.md) — the
parser is deterministic and a new format is a contained change.

## What the counts become

The parser's numbers become **evidence atoms** with ids like `test_total`,
`test_passed`, `test_failed`. The model may cite these ids. It **cannot create
one** — invented citations are stripped and reported. That is the mechanism behind
[evidence is never invented](../concepts/deterministic-evidence.md).

---

**Next:** [Understanding Verdicts](verdicts.md)
