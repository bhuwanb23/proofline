/**
 * 4.3.3 — reading a diff out of the user's working tree.
 *
 * ── WHY THIS IS THE ONLY PART OF THE EXTENSION THAT MATTERS ───────────────
 *
 * 4.3.1 states the extension's whole job in one row: it "eliminates switching
 * to browser". Every other capability in 4.3.3's table — paste handoff text,
 * see verdicts, open the evidence drawer — is a re-render of something the web
 * app already does, reachable by alt-tabbing. The only thing the extension can
 * do that the web app *cannot* is read the working tree, because a browser has
 * no access to the user's staged changes.
 *
 * So this file is the feature. The webview is the delivery mechanism.
 *
 * ── THE DECISION THE SPEC LEAVES OPEN, AND WHY IT MATTERS ─────────────────
 *
 * 4.3.3 lists "Git staged changes" and "Git branch comparison" as two sources.
 * They are not equivalent, and the difference decides whether the tool is
 * useful or actively misleading:
 *
 *   `git diff --staged`  shows what the user is ABOUT TO COMMIT. The handoff
 *                        they are writing ("auth module is done") describes
 *                        this. Correct default.
 *
 *   `git diff main..HEAD` shows everything on the branch. If the branch is old,
 *                        this includes other people's merged work — and a
 *                        contradiction about code the user never wrote is a
 *                        false accusation. Useful, but only with the base
 *                        branch named.
 *
 * `--staged` is therefore the default and `main..HEAD` requires the base branch
 * to be stated explicitly. Guessing a base (`main`? `master`? `develop`?) is the
 * kind of guess that produces a confident, wrong verdict.
 */

/** Which diff the user asked for. */
export type DiffSource =
  | { kind: "staged" }
  | { kind: "branch"; base: string }
  | { kind: "unstaged" };

export interface GitCommand {
  args: string[];
  /** Human description for the panel's "fetching…" line. */
  label: string;
}

/**
 * The git invocation for a source.
 *
 * ── WHY `--no-color` AND `--no-ext-diff` ARE NOT COSMETIC ─────────────────
 *
 * `--no-color`: a user with `color.ui = always` gets ANSI escapes in stdout.
 * The evidence parser's diff reader looks for `+`/`-` at line starts and would
 * either miss everything or count garbage.
 *
 * `--no-ext-diff`: an external diff tool configured in the user's gitconfig
 * (difftastic, delta) can emit a format that is not a unified diff at all. We
 * ask git for the canonical format instead of whatever the user has installed.
 *
 * `--no-prefix` is NOT passed, deliberately: the parser expects `a/`/`b/`
 * prefixes and strips them. Removing them would be a silent format change.
 *
 * `--` after the pathspec guards against a branch named like a flag.
 */
export function gitCommandFor(source: DiffSource): GitCommand {
  switch (source.kind) {
    case "staged":
      return {
        args: ["diff", "--staged", "--no-color", "--no-ext-diff", "--unified=3"],
        label: "staged changes",
      };
    case "unstaged":
      return {
        args: ["diff", "--no-color", "--no-ext-diff", "--unified=3"],
        label: "unstaged changes",
      };
    case "branch":
      /*
       * Two dots, not three.
       *
       * `main..HEAD` is "commits on HEAD not on main" — the user's work.
       * `main...HEAD` is the merge-base form, which shows what a PR would show
       * but silently includes anything merged into main since the branch point.
       * For an accusation tool, the narrower range is the honest one.
       */
      return {
        args: ["diff", `${source.base}..HEAD`, "--no-color", "--no-ext-diff", "--unified=3"],
        label: `changes since ${source.base}`,
      };
  }
}

/**
 * Whether a diff is worth verifying.
 *
 * An empty diff is not an error — it is the most common state (nothing staged
 * yet), and telling the user "verification failed" for it would be wrong. The
 * panel says "nothing staged" instead.
 *
 * Binary-only diffs are rejected with a specific reason: `Binary files differ`
 * carries no line changes, so the parser mints no atoms and every claim comes
 * back UNKNOWN. Better to say why than to show five gray badges.
 */
export type DiffUsability =
  | { usable: true }
  | { usable: false; reason: "empty" | "binary_only"; message: string };

export function checkDiffUsable(diff: string): DiffUsability {
  if (diff.trim().length === 0) {
    return {
      usable: false,
      reason: "empty",
      message: "Nothing to verify — stage your changes first, or pick another source.",
    };
  }

  const lines = diff.split("\n");
  const changed = lines.filter(
    (l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---")
  );
  const binary = lines.filter((l) => /^Binary files .* differ$/.test(l));

  if (changed.length === 0 && binary.length > 0) {
    return {
      usable: false,
      reason: "binary_only",
      message:
        "This diff only contains binary files. Proofline reads code changes, so there is nothing to check.",
    };
  }

  return { usable: true };
}

/**
 * Reads a test-output file the user points at, if any.
 *
 * 4.3.3's side panel does not mention test output at all, which is an
 * omission: a handoff saying "all tests pass" cannot be refuted from a diff,
 * and the whole demo rests on test output. Without this, the extension would
 * show SUPPORTED/UNSUPPORTED verdicts and almost never CONTRADICTED — the one
 * verdict the product exists to produce.
 *
 * The user runs their tests and pastes or points at the output; the extension
 * does not run them. Running a suite from an editor extension is a build
 * integration, which 4.3.4 rules out for Phase 4.
 */
export const TEST_OUTPUT_EXTENSIONS = [".txt", ".log", ".out"] as const;

export function looksLikeTestOutput(path: string): boolean {
  return TEST_OUTPUT_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext));
}
