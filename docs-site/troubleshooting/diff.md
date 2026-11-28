# My Diff Isn't Being Parsed Correctly

## Symptoms

- "0 file(s) changed" on a real diff
- files counted that look like directories, or double
- a `github_pr_format_detected` note
- a `binary_files_only` note on a text diff

## Check these, in order

### 1. Did you use two dots instead of three?

```bash
git diff main        # WRONG — compares tips, inverts other people's work into your diff
git diff main...HEAD # RIGHT — changes since you branched
```

This is the most common cause by a wide margin. Symptom: your diff shows deletions
of code you never touched.

### 2. Is it actually a diff?

```bash
gh pr diff 412       # RIGHT
git diff --staged    # RIGHT
git status           # WRONG — no hunks
```

The parser needs `diff --git a/… b/…` headers and `@@` hunk lines. A file listing
has neither.

### 3. Pasted from the GitHub web UI?

The rendered PR page is not a unified diff. Use `gh pr diff`. If you must use the
web UI, use a file's raw diff view.

### 4. Truncated?

A large diff is truncated to fit the on-device context window. A `diff_truncated`
atom appears, and absence-based verdicts soften to UNKNOWN. This is by design — the
alternative is confidently proving a negative from partial evidence.

Upload cap is 500,000 characters; nothing is silently cut below that.

## Renames count as one file

A rename shows two paths but is one file. If you see a count that looks like double
what you expected, check whether the diff includes renames.

## Still wrong?

Include, in your report:

- the command you ran
- the first `@@` hunk header
- the file-changed count you expected and the count you got

That is enough to reproduce a parser problem exactly, because the parser is
deterministic.
