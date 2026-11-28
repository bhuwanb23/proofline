# Git Diff — How to Get the Right Output

The diff is Proofline's primary evidence. Getting it wrong is the single most
common cause of bad verdicts, and the app cannot detect that you did.

## The commands

### A pull request

```bash
gh pr diff 412
```

Output includes `diff --git a/path b/path` headers, which is what the parser needs.

### A branch against main

```bash
git diff main...HEAD
```

**Three dots.** This shows the changes *you* made since branching. The two-dot
form `git diff main` compares the two tips, so if `main` moved while you worked,
their commits appear inverted in your diff. That inversion reads as "I deleted
everything main added," and produces frightening, meaningless verdicts.

### The most recent commit

```bash
git diff HEAD~1
```

### Staged changes only

```bash
git diff --staged
```

## What the parser needs

```diff
diff --git a/src/auth/session.ts b/src/auth/session.ts
index 111111..222222 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -1,5 +1,8 @@
 export function createSession(user: User): Session {
   return {
     userId: user.id,
+    createdAt: Date.now(),
     expiresAt: Date.now() + SESSION_DURATION,
   };
 }
```

Required:

- the `diff --git a/… b/…` line — this is where file paths come from
- the `---` and `+++` markers
- the `@@ … @@` hunk header
- the `+`/`-`/` ` lines

Optional but used if present: `index`, mode lines, `rename from/to`.

## What does not work

| input | what happens |
|---|---|
| `git status` output | no hunks parsed; 0 files changed |
| a list of changed filenames | no diff headers in the right form |
| a commit message log | 0 files changed |
| a GitHub "Files changed" **summary** | see below |

If the parser finds nothing it adds a `diff_empty` atom saying so, rather than
letting the model guess. An empty diff does not produce silence — it produces
UNSUPPORTED/UNKNOWN verdicts with that atom attached.

## GitHub PR pages

Pasting the rendered page text usually fails: the page shows a summary and
per-file headers, not a unified diff. If you must use the web UI, open a file's
"View file" diff view, or better, use `gh pr diff`.

When the parser detects GitHub's PR-page format specifically, it records the
`github_pr_format_detected` note. That note exists so the cause is visible rather
than looking like a mysterious absence.

## Renames and binary files

- **Renames** are detected and count as **one** file, not two. (This was a real
  defect found in Phase 2.6: paths were counted instead of files.)
- **Binary files** produce `binary_files_only` when the diff contains nothing
  parseable as text.

## Very large diffs

Two different limits apply, and confusing them produces wrong conclusions:

1. **Input cap** — 500,000 characters. Larger input is refused, not truncated
   silently.
2. **On-device window** — the model's context is much smaller than that. Beyond it
   the diff is **truncated** and the run is marked `truncated`.

Once truncated, **absence can no longer be proven.** A partial diff cannot
distinguish "this function isn't there" from "it's in the part I wasn't shown," so
UNSUPPORTED and CONTRADICTED are softened to UNKNOWN. A `diff_truncated` atom is
added and the UI says so.

> Practical consequence: on a big refactor, delete claims that depend on something
> being *absent*. They cannot be checked.

## Multi-commit branches

`git diff main...HEAD` on a 40-commit branch produces everything at once, which is
usually right — the reviewer cares about the net change. If you want to verify one
commit's handoff, verify that commit's diff alone.

---

**Next:** [Test Output — Supported Formats](test-output.md)
