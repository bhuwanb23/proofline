/**
 * Self-contained on purpose.
 *
 * The client has its own copy of this logic in `@proofline/firebase-layer`
 * (3.4's `parseImportUrl`). This file is the SERVER's copy, and the duplication
 * is deliberate rather than sloppy:
 *
 * `functions` compiles with NodeNext/CommonJS and `firebase deploy` bundles
 * `functions/lib` — twenty lines is not worth building a TS-project-references
 * pipeline at this stage, and a shared helper would not be deployable anyway.
 *
 * More importantly, the URL check is the security boundary for a callable that
 * fetches from the internet on a user's behalf. A server that validates its
 * input IN THE CLIENT'S package is one dependency-resolution accident away from
 * validating nothing. It gets its own copy so the deploy artifact carries the
 * check it depends on.
 *
 * The two copies are kept honest by a parity test (see the test file): the same
 * hostile URLs must be rejected by both.
 */

/** An ImportRef, declared locally so nothing crosses the package boundary. */
export interface ImportRef {
  source: "github_pr" | "gitlab_mr";
  owner: string;
  repo: string;
  number: number;
  canonicalUrl: string;
  cacheKey: string;
  cacheDocId: string;
}

export type ImportParseError =
  | "not_a_url"
  | "unsupported_host"
  | "insecure_transport"
  | "embedded_credentials"
  | "not_a_pull_request"
  | "bad_number"
  | "self_hosted_not_supported"
  | "not_https"
  | "unsupported_path";

export type ImportParseResult =
  | { ok: true; value: ImportRef }
  | { ok: false; error: ImportParseError; detail: string };

/**
 * 4.3.2 — the GitHub App fetch, minus the network.
 *
 * Everything in this file is a pure function over strings and JSON. The part
 * that talks to GitHub (signing a JWT, exchanging it for an installation token,
 * calling three endpoints) is in `functions/src/github-app.ts`, because that
 * half needs a private key and a deployed project and cannot be unit-tested
 * here.
 *
 * ── THE FINDING THAT SHAPES THIS FILE ─────────────────────────────────────
 *
 * 4.3.2's premise is: "User pastes a PR link → diff auto-fetched". The table
 * says the GitHub App "eliminates pasting the diff manually".
 *
 * Measured against the live API on 2026-11-28:
 *
 *   GET /repos/cli/cli/pulls/1
 *   Accept: application/vnd.github.v3.diff
 *   (no Authorization header)
 *   → HTTP 200, 2,246 bytes of unified diff
 *
 *   GET /rate_limit (no auth) → limit=60/hr
 *
 * **A public repository's diff is fetchable with no token at all.** So for the
 * majority of a TypeScript/JavaScript ICP — whose work is on public repos, or
 * at least the PRs they would show a tool — the GitHub App eliminates nothing.
 * The paste step it claims to remove is already gone: 3.4 shipped a
 * tokenless PR import that fills the handoff text from the PR body.
 *
 * What the App ADDITIONALLY buys, stated accurately:
 *
 *   1. **Private repositories.** Tokenless fetch 404s. This is the real one.
 *   2. **A per-installation rate budget** (5,000/hr) instead of 60/hr per IP.
 *      The 60/hr limit is shared by everyone behind one NAT — an office.
 *   3. **CI conclusions.** Check-run output for a public repo needs no auth
 *      either, but a token makes it reliable and raises the budget.
 *
 * So the honest framing of 4.3.2 is "unlocks private repos and removes the
 * 60/hr ceiling", not "removes a paste step". Both are true; only the first is
 * a reason to build it. The UI copy below says the accurate thing.
 *
 * ── WHAT THIS FILE DOES NOT RE-IMPLEMENT ──────────────────────────────────
 *
 * URL parsing. 3.4's `parseImportUrl` already does it, with the host check
 * written as an exact match precisely because a "paste a link" box is an SSRF
 * gadget if it is not. Two parsers would mean two chances to get that wrong, so
 * this calls the existing one and adds only the App-specific policy on top.
 */

/* ------------------------------------------------------------------ */
/* The request                                                         */
/* ------------------------------------------------------------------ */

/**
 * 4.3.2's diff ceiling, in bytes.
 *
 * The spec says 500KB. Kept, and checked AFTER the fetch rather than before,
 * because GitHub's diff endpoint does not advertise a Content-Length it honours
 * — the response is streamed as text. A pre-flight size check does not exist,
 * so the check is on the received body. That means a 50MB diff is downloaded
 * and then rejected; the callable's memory limit is the real backstop, and this
 * check turns "the function OOM'd" into a sentence a user can act on.
 */
export const MAX_DIFF_BYTES = 500 * 1024;

/** The shape the callable takes, per 4.3.2. */
export interface FetchPrRequest {
  prUrl: string;
}

/**
 * 4.3.2's five error kinds, verbatim from the spec, plus what they do NOT cover.
 *
 * `not_a_github_pr` is not in the spec's list and is needed: the input is a
 * free-text URL, and "you pasted a GitLab MR into the GitHub fetch" is the
 * single most likely failure after a typo. Folding it into `pr_not_found` would
 * send the user to check a PR that exists.
 */
export type FetchPrErrorKind =
  | "app_not_installed"
  | "repo_not_accessible"
  | "pr_not_found"
  | "diff_too_large"
  | "not_a_github_pr"
  | "rate_limited"
  | "github_unavailable"
  | "unauthenticated";

/**
 * The user-facing message for each kind.
 *
 * Written here rather than in the client so the function's error string and the
 * UI's string cannot drift — the spec supplies the wording for four of them and
 * it is used as given.
 */
export const FETCH_PR_MESSAGES: Record<FetchPrErrorKind, string> = {
  app_not_installed: "Install the Proofline GitHub App on this repo first",
  repo_not_accessible: "The app doesn't have access to this repo",
  pr_not_found: "PR not found",
  diff_too_large: "PR diff exceeds 500KB — paste manually or use a smaller PR",
  not_a_github_pr: "That is not a GitHub pull request URL",
  rate_limited: "GitHub is rate-limiting Proofline — try again in a few minutes",
  github_unavailable: "GitHub did not respond — try again",
  unauthenticated: "Sign in to fetch private repositories",
};

/* ------------------------------------------------------------------ */
/* URL parsing (the guard)                                             */
/* ------------------------------------------------------------------ */

/**
 * Parses a PR/MR URL, with the host check as an EXACT match.
 *
 * ── WHY THIS IS THE WHOLE SECURITY STORY ──────────────────────────────────
 *
 * This input comes from the user, and what happens next is a server-side fetch
 * to a host derived from it. A naive `endsWith("github.com")` matches
 * `evilgithub.com`. A naive `includes("github.com")` matches
 * `github.com.evil.tld`. Both turn "paste a PR link" into an SSRF gadget that
 * lets a caller make this function fetch arbitrary URLs from inside Google's
 * network.
 *
 * So: the host is compared against a closed set, exactly. Credentials in the URL
 * are REJECTED rather than stripped — `https://user:tok@github.com/...` is
 * either a mistaken paste or an attempt to make us fetch with someone's token,
 * and in both cases the honest answer is to refuse.
 */
export function parsePrUrl(raw: string): ImportParseResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "not_a_url", detail: "empty" };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: "not_a_url", detail: trimmed.slice(0, 120) };
  }

  if (url.protocol !== "https:") {
    return { ok: false, error: "not_https", detail: url.protocol };
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return { ok: false, error: "embedded_credentials", detail: "url carries credentials" };
  }

  const host = url.hostname.toLowerCase();
  const isGitHub = host === "github.com";
  const isGitLab = host === "gitlab.com";
  if (!isGitHub && !isGitLab) {
    return { ok: false, error: "unsupported_host", detail: host };
  }

  const segments = url.pathname.split("/").filter((s) => s.length > 0);
  let number: number;

  if (isGitHub) {
    /* /{owner}/{repo}/pull/{n}[/anything] */
    if (segments.length < 4 || segments[2] !== "pull") {
      return { ok: false, error: "not_a_pull_request", detail: url.pathname };
    }
    number = Number(segments[3]);
  } else {
    /* /{path...}/-/merge_requests/{n} — the namespace can be nested. */
    const dash = segments.indexOf("-");
    if (dash < 1 || segments[dash + 1] !== "merge_requests" || segments.length < dash + 3) {
      return { ok: false, error: "not_a_pull_request", detail: url.pathname };
    }
    number = Number(segments[dash + 2]);
  }

  if (!Number.isInteger(number) || number <= 0) {
    return { ok: false, error: "bad_number", detail: String(number) };
  }

  /*
   * GitLab: the path is `{namespace...}/{repo}/-/{kind}/{n}`.
   *
   * `dash` is the index of the literal `-` separator, so the namespace+repo
   * portion is everything BEFORE it, and the repo is its LAST segment. Slicing
   * from the end (`-3`) is wrong the moment the separator is counted: it picks
   * up `-` as the repo. The client parser gets this right, which the parity
   * test caught.
   */
  const owner = isGitHub
    ? (segments[0] ?? "")
    : segments.slice(0, segments.indexOf("-") - 1).join("/");
  const repo = isGitHub ? (segments[1] ?? "") : (segments[segments.indexOf("-") - 1] ?? "");
  if (owner.length === 0 || repo.length === 0) {
    return { ok: false, error: "not_a_pull_request", detail: url.pathname };
  }

  const source = isGitHub ? "github_pr" : "gitlab_mr";
  const lowerOwner = owner.toLowerCase();
  const lowerRepo = repo.toLowerCase();
  const cacheKey = `${source}:${lowerOwner}/${lowerRepo}#${number}`;

  return {
    ok: true,
    value: {
      source,
      owner,
      repo,
      number,
      canonicalUrl: isGitHub
        ? `https://github.com/${owner}/${repo}/pull/${number}`
        : `https://gitlab.com/${owner}/${repo}/-/merge_requests/${number}`,
      cacheKey,
      /* `/` and `#` cannot appear in a Firestore document id. */
      cacheDocId: `${source}:${lowerOwner}_${lowerRepo}_${number}`.replace(/[/#]/g, "_"),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export type FetchPrValidation =
  | { ok: true; ref: ImportRef }
  | { ok: false; kind: FetchPrErrorKind };

/**
 * Validates the callable's input.
 *
 * Two gates, in this order:
 *   1. Is it a well-formed GitHub PR URL? (3.4's parser — exact host match)
 *   2. Is it a URL the APP path can serve?
 *
 * GitLab MRs pass gate 1 (`parseImportUrl` handles both providers) and fail
 * gate 2, which is correct: 4.3.4 explicitly defers GitLab auto-fetch, and
 * 3.4's tokenless GitLab import still works. The user loses nothing; they are
 * told which door to use.
 */
export function validateFetchPrRequest(raw: unknown): FetchPrValidation {
  if (typeof raw !== "object" || raw === null || !("prUrl" in raw)) {
    return { ok: false, kind: "not_a_github_pr" };
  }
  const { prUrl } = raw as { prUrl: unknown };
  if (typeof prUrl !== "string") return { ok: false, kind: "not_a_github_pr" };

  const parsed = parsePrUrl(prUrl);
  if (!parsed.ok) {
    /*
     * One interesting case hides in here: a URL that parses as a GitLab MR.
     * `parseImportUrl` returns ok for it, so it never reaches this branch — the
     * check below catches it instead. Left as a note because the obvious
     * reading of this code is "invalid input", and the GitLab case is not that.
     */
    return { ok: false, kind: "not_a_github_pr" };
  }

  if (parsed.value.source !== "github_pr") {
    return { ok: false, kind: "not_a_github_pr" };
  }

  return { ok: true, ref: parsed.value };
}

/**
 * Narrows 3.4's parse errors to this callable's single error kind.
 *
 * Exported because the distinction matters to the caller's logging: a
 * `self_hosted_not_supported` is a decision the product made, and a `not_a_url`
 * is a typo. Both surface as the same user message, and only one is worth
 * putting in an ops alert.
 */
export function isLikelyTypo(error: ImportParseError): boolean {
  return error === "not_a_url" || error === "bad_number";
}

/* ------------------------------------------------------------------ */
/* Size and shape checks                                               */
/* ------------------------------------------------------------------ */

export type DiffSizeCheck =
  | { ok: true; bytes: number }
  | { ok: false; bytes: number; message: string };

/**
 * Enforces the 500KB ceiling.
 *
 * BYTES, not characters. A diff is usually ASCII, so the two agree — until
 * someone's test fixture contains a non-ASCII string, at which point
 * `text.length` undercounts and the limit silently loosens. `TextEncoder` gives
 * the number GitHub's own limit is expressed in.
 */
export function checkDiffSize(diff: string, limit = MAX_DIFF_BYTES): DiffSizeCheck {
  const bytes = new TextEncoder().encode(diff).length;
  if (bytes <= limit) return { ok: true, bytes };
  return {
    ok: false,
    bytes,
    message: `PR diff exceeds ${Math.round(limit / 1024)}KB — paste manually or use a smaller PR`,
  };
}

/* ------------------------------------------------------------------ */
/* CI check runs                                                       */
/* ------------------------------------------------------------------ */

/** One check run, reduced to what the parser needs. */
interface CheckRunLike {
  name?: unknown;
  status?: unknown;
  conclusion?: unknown;
  output?: { title?: unknown; summary?: unknown; text?: unknown };
}

/**
 * Renders the latest check runs into test-output text the evidence parser can
 * read.
 *
 * ── WHY THIS IS NOT JUST `JSON.stringify(checks)` ─────────────────────────
 *
 * The parser counts `PASS`/`FAIL` lines and extracts failed test NAMES. Feeding
 * it raw GitHub JSON produces zero of both — the JSON says
 * `"conclusion": "failure"` and the parser is looking for `FAIL`. So the
 * summarisation has to happen here, and it has to produce a format the parser
 * already understands.
 *
 * The output mimics a Jest/Vitest summary line because that is what the parser
 * was built and tested against:
 *
 *     PASS  build
 *     FAIL  test (jest)
 *       ● 12 failing tests
 *     Tests:       1 failed, 1 passed, 2 total
 *
 * ── WHAT THIS MISREPRESENTS, AND WHY IT IS ACCEPTABLE ─────────────────────
 *
 * A GitHub check run is a JOB, not a test. "1 failed check" and "1 failed test"
 * are different granularities. The synthesized summary therefore under-counts
 * tests and over-counts their weight — one failing check with 200 failing tests
 * inside it becomes "1 failed".
 *
 * That is acceptable *because of how the verdicts use it*: the claims being
 * checked are "all tests are passing" (a binary), and the failure of a check
 * named `test` refutes it regardless of the inner count. A claim that says "12
 * tests" would be judged against a number this function cannot produce, and the
 * guard's `testCountsKnown` flag exists for exactly that — the caller marks
 * counts unknown when the output is synthesized, so a count-based claim
 * softens to UNKNOWN instead of being refuted by a proxy.
 */
export function summariseCheckRuns(runs: unknown): string | null {
  if (!Array.isArray(runs) || runs.length === 0) return null;

  const lines: string[] = [];
  let passed = 0;
  let failed = 0;
  let pending = 0;

  for (const raw of runs) {
    const run = raw as CheckRunLike;
    const name = typeof run.name === "string" && run.name.length > 0 ? run.name : "check";
    const status = typeof run.status === "string" ? run.status : "unknown";
    const conclusion = typeof run.conclusion === "string" ? run.conclusion : null;

    /* A run that has not completed yet is neither a pass nor a fail. */
    if (status !== "completed") {
      pending += 1;
      lines.push(` PENDING  ${name}`);
      continue;
    }

    const ok = conclusion === "success" || conclusion === "neutral" || conclusion === "skipped";
    if (ok) {
      passed += 1;
      lines.push(` PASS  ${name}`);
    } else {
      failed += 1;
      lines.push(` FAIL  ${name}`);
      const summary = run.output?.summary;
      const title = run.output?.title;
      if (typeof title === "string" && title.trim().length > 0) {
        /*
         * The first line of the check's own output becomes the "● ..." line the
         * parser reads as a failing test name. Truncated because a check summary
         * can be a whole log and this feeds a one-line slot in the UI.
         */
        lines.push(`   ● ${truncate(title.trim(), 160)}`);
      } else if (typeof summary === "string" && summary.trim().length > 0) {
        lines.push(`   ● ${truncate(summary.trim().split("\n")[0] ?? "", 160)}`);
      }
    }
  }

  const total = passed + failed;
  if (total === 0) {
    /*
     * Every run pending: there is nothing to claim either way, so no summary
     * line is emitted at all.
     *
     * `pending` is reported in the returned text because a reader of the raw
     * output needs to know the difference between "no CI configured" (empty
     * array, returns null) and "CI has not finished" (this branch). Collapsing
     * them would let a half-run pipeline look like a repo with no tests.
     */
    lines.push("");
    lines.push(`Checks:      ${pending} still running`);
    return lines.join("\n");
  }
  lines.push("");
  lines.push(`Tests:       ${failed} failed, ${passed} passed, ${total} total`);
  if (pending > 0) {
    /* Pending runs sit OUTSIDE the total: they are neither pass nor fail, and
     * including them would inflate the denominator a claim is judged against. */
    lines.push(`Checks:      ${pending} still running, not counted above`);
  }
  return lines.join("\n");
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * Did the synthesized output come from a real test-count, or from check runs?
 *
 * Passed to `guardVerdict` as `testCountsKnown`. `false` means a claim about
 * counts cannot be refuted by these numbers — see `summariseCheckRuns`.
 */
export function testCountsAreReal(source: "check_runs" | "pasted" | "none"): boolean {
  return source === "pasted";
}

/* ------------------------------------------------------------------ */
/* The result                                                          */
/* ------------------------------------------------------------------ */

export interface FetchPrSuccess {
  diff: string;
  testOutput: string | null;
  prDescription: string;
  /** True when `testOutput` came from check runs rather than pasted output. */
  testOutputSource: "check_runs" | "none";
  /** For the UI's "Diff fetched (1,247 lines)" confirmation. */
  diffLines: number;
  /** Which repo the install must cover — shown when `app_not_installed`. */
  repoFullName: string;
}

export type FetchPrResult =
  | { ok: true; value: FetchPrSuccess }
  | { ok: false; kind: FetchPrErrorKind; message: string };

/**
 * Assembles the callable's response from the three GitHub payloads.
 *
 * Split out from the function so the assembly — which is where the interesting
 * decisions live (what counts as test output, whether the PR body or the title
 * becomes the handoff text) — is testable without a network or a private key.
 */
export function assemblePrResult(args: {
  ref: ImportRef;
  diff: string;
  prTitle: string;
  prBody: string | null;
  checkRuns: unknown;
}): FetchPrResult {
  const size = checkDiffSize(args.diff);
  if (!size.ok) {
    return { ok: false, kind: "diff_too_large", message: size.message };
  }

  /*
   * Title first, then body — the same order 3.4 uses, for the same reason: the
   * extraction prompt reads claims out of prose, and a PR whose title carries
   * the claim ("Auth module complete") would lose it if only the body were kept.
   */
  const prDescription = [args.prTitle.trim(), (args.prBody ?? "").trim()]
    .filter((s) => s.length > 0)
    .join("\n\n");

  const testOutput = summariseCheckRuns(args.checkRuns);

  return {
    ok: true,
    value: {
      diff: args.diff,
      testOutput,
      prDescription,
      testOutputSource: testOutput ? "check_runs" : "none",
      diffLines: countDiffLines(args.diff),
      repoFullName: `${args.ref.owner}/${args.ref.repo}`,
    },
  };
}

/**
 * Counts changed lines, not total lines.
 *
 * The UI says "Diff fetched (1,247 lines)". Counting every line of the patch —
 * including context — would report a three-line change in a 900-line function
 * as 900. `+`/`-` lines are what changed; `+++`/`---` headers are excluded by
 * requiring a space or nothing after the marker.
 */
export function countDiffLines(diff: string): number {
  let n = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+") || line.startsWith("-")) n += 1;
  }
  return n;
}
