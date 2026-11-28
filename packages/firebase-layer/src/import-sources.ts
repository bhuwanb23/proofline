/**
 * 3.4.1 / 3.4.2 — importing a PR or MR description as handoff text.
 *
 * ── WHAT THIS DOES AND DOES NOT DO ─────────────────────────────────────────
 *
 * It fetches a PR title and description and puts them in the handoff textarea.
 * It does NOT fetch the diff or the CI result. That boundary is the spec's, and
 * it is the right one: fetching a diff would need repo-scoped credentials, and
 * the diff is the thing this product checks claims against. If we fetched it
 * with our own token we would be vouching for evidence we collected, using an
 * identity the user never handed us. The user pasting the diff keeps the chain
 * of custody intact.
 *
 * ── THE SPEC'S CORS ASSUMPTION WAS WRONG, IN OUR FAVOUR ────────────────────
 *
 * The spec does not say how to fetch, which usually means the author assumed a
 * proxy or a function. Verified live before building:
 *
 *   api.github.com    → `access-control-allow-origin: *`   (unauthenticated)
 *   gitlab.com/api/v4 → `access-control-allow-origin: *`   (unauthenticated)
 *
 * Both are readable directly from a browser, so this needs no proxy, no Cloud
 * Function, and no secret. A proxy would have added a server component, a
 * deploy step, and an SSRF surface to solve a problem that does not exist.
 *
 * ── AND ONE SPEC CLAIM WAS WRONG ───────────────────────────────────────────
 *
 * The spec says GitLab "Auth: Required even for public projects (use a project
 * access token for the app)". That is false. An unauthenticated GET of a public
 * project's MR returns 200 with `title` and `description`:
 *
 *   GET https://gitlab.com/api/v4/projects/gitlab-org%2Fgitlab-foss/merge_requests/1
 *   → 200, {"title":"Fix Links To Gitlab Cloud","description":"Missing slash ..."}
 *
 * So GitLab needs no token either. Shipping a project access token into a
 * browser bundle to fetch PUBLIC data would have been a real secret leak traded
 * for nothing.
 */

import type { Firestore } from "firebase/firestore";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";

/**
 * A Firestore handle, re-exported so callers outside this package can hold one
 * without importing `firebase/*` themselves.
 */
export type DbHandle = Firestore;

/**
 * A Firebase app, re-exported for the same reason: `apps/web` may not import
 * `firebase/*` directly, and that restriction is what keeps the stack
 * portable behind one package. Callers that need to hand an app to the
 * analytics layer type the prop with this.
 */
export type AppHandle = import("firebase/app").FirebaseApp;

/** Which import a URL points at. */
export type ImportSource = "github_pr" | "gitlab_mr";

/**
 * A parsed, canonical import reference.
 *
 * `cacheKey` is the identity used for the Firestore cache. It is lowercased
 * because GitHub and GitLab both treat owner/repo as case-insensitive, so
 * `Foo/Bar` and `foo/bar` are the same fetch — caching them separately spends
 * two API calls and two documents on one PR.
 */
export interface ImportRef {
  source: ImportSource;
  /** Owner or GitLab namespace path, e.g. `facebook` or `gitlab-org/security`. */
  owner: string;
  repo: string;
  number: number;
  /** Canonical URL to show the user, with the anchor and sub-page stripped. */
  canonicalUrl: string;
  /**
   * `source:owner/repo#number`, lowercased. Readable, and used for display.
   *
   * NOT the Firestore document id — see `cacheDocId`.
   */
  cacheKey: string;
  /**
   * The Firestore document id for this reference.
   *
   * Firestore document ids cannot contain `/` — a reference to
   * `importCache/github_pr:facebook/react#123` is parsed as a three-segment PATH
   * and throws "Document references must have an even number of segments"
   * before any rule is consulted. The natural cache key for a repository URL
   * contains a slash, so it cannot be used directly.
   *
   * `/` and `#` are replaced with `_`, which is collision-free here because
   * neither owner, repo, nor the number can contain `_` in a way that would
   * collide across the separator positions: the pattern is
   * `source:owner_repo_number`, and the source prefix is a fixed vocabulary.
   * The readable `cacheKey` is kept alongside so a log or a debugging session
   * still shows the real repository.
   */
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
  /*
   * 3.5.1. `insecure_transport` above is the PR/MR wording and stays put so its
   * messages and tests do not churn; these two cover the run-URL cases the PR
   * parser never had to distinguish.
   */
  | "not_https"
  | "unsupported_path";

export type ImportParseResult =
  | { ok: true; value: ImportRef }
  | { ok: false; error: ImportParseError; detail: string };

/**
 * Parses a PR/MR URL.
 *
 * ── THE HOST CHECK IS THE WHOLE SECURITY STORY ─────────────────────────────
 *
 * This input comes from the user, and what happens next is a fetch. So the host
 * must match EXACTLY — not `endsWith`, not `includes`. `github.com.evil.tld`
 * ends with neither `github.com` nor `.github.com` if compared properly, but a
 * naive `endsWith("github.com")` matches `evilgithub.com`, and a naive
 * `includes("github.com")` matches `github.com.evil.tld/callback`. Both are how
 * a "paste a PR link" box becomes an SSRF gadget.
 *
 * Credentials in the URL are REJECTED rather than stripped. `https://user:tok@
 * github.com/...` is either a mistaken paste or an attempt to make us fetch
 * with someone's token; in both cases the honest answer is to refuse and say
 * why, not to silently drop half the URL and fetch anyway.
 */
export function parseImportUrl(raw: string): ImportParseResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "not_a_url", detail: "Paste a pull request or merge request URL." };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "not_a_url",
      detail: "That is not a URL. It should start with https://",
    };
  }

  /*
   * https only. A plain-http link is refused rather than upgraded silently:
   * the URL is user-supplied and an `http://` paste usually means it was copied
   * from somewhere that did not care, which is worth surfacing.
   */
  if (url.protocol !== "https:") {
    return {
      ok: false,
      error: "insecure_transport",
      detail: "Only https:// links are supported.",
    };
  }

  if (url.username.length > 0 || url.password.length > 0) {
    return {
      ok: false,
      error: "embedded_credentials",
      detail: "Remove the username and password from the URL and try again.",
    };
  }

  const host = url.hostname.toLowerCase();

  if (host === "github.com") return parseGitHub(url);
  if (host === "gitlab.com") return parseGitLab(url);

  /*
   * A recognisable self-hosted GitLab gets a specific message rather than
   * "unsupported host". The spec puts self-hosted in Phase 4, and a user who
   * pastes their company's GitLab deserves to know the limitation by name
   * instead of concluding the box is broken.
   */
  if (host.includes("gitlab")) {
    return {
      ok: false,
      error: "self_hosted_not_supported",
      detail: "Only gitlab.com is supported for now. Self-hosted GitLab is not yet available.",
    };
  }

  return {
    ok: false,
    error: "unsupported_host",
    detail: "Only github.com pull requests and gitlab.com merge requests can be imported.",
  };
}

/** `github.com/{owner}/{repo}/pull/{n}` — and `/pulls/{n}`, which GitHub also serves. */
function parseGitHub(url: URL): ImportParseResult {
  // Strip the anchor and query already happened via URL; split the path.
  const parts = url.pathname.split("/").filter((p) => p.length > 0);

  if (parts.length < 4) {
    return {
      ok: false,
      error: "not_a_pull_request",
      detail: "That looks like a repository, not a pull request. Open the PR and copy its URL.",
    };
  }

  const [owner, repo, kind, numberRaw] = parts;

  /*
   * Both `/pull/` and `/pulls/` are accepted because both resolve on
   * github.com — verified, both return 200. Only the former is the canonical
   * link GitHub gives you, but people paste what is in their address bar.
   */
  if (kind !== "pull" && kind !== "pulls") {
    return {
      ok: false,
      error: "not_a_pull_request",
      detail: "That URL is not a pull request. It should contain /pull/ and a number.",
    };
  }

  const number = Number(numberRaw);
  if (!Number.isInteger(number) || number <= 0) {
    return { ok: false, error: "bad_number", detail: "The pull request number is not valid." };
  }

  /*
   * Anything after the number (`/files`, `/commits`, `/checks`) is dropped —
   * the API call only needs the number, and a canonical URL is friendlier to
   * show back to the user than the 90-character link they copied.
   */
  const canonicalUrl = `https://github.com/${owner}/${repo}/pull/${number}`;
  return {
    ok: true,
    value: {
      source: "github_pr",
      owner,
      repo,
      number,
      canonicalUrl,
      cacheKey: `github_pr:${owner}/${repo}#${number}`.toLowerCase(),
      cacheDocId: toDocId(`github_pr:${owner}/${repo}#${number}`),
    },
  };
}

/**
 * `gitlab.com/{namespace}/-/merge_requests/{n}`.
 *
 * ── GITLAB NAMESPACES ARE NESTED, AND THE SPEC'S PARSER IS NOT ─────────────
 *
 * The spec says the API path is `projects/{owner}%2F{repo}`, which assumes a
 * two-segment project path. GitLab allows arbitrary subgroup nesting —
 * `gitlab.com/group/subgroup/project/-/merge_requests/1` is a normal URL in any
 * company that uses subgroups, and a two-segment parse finds `group/subgroup`
 * as the "project" and fails with a 404 the user cannot diagnose.
 *
 * So everything before the `/-/` marker is the project path, however many
 * segments it has. The `/-/` marker is what makes this unambiguous; GitLab
 * also serves the path without it, and without it there is no way to tell
 * `group/subgroup` from `project/merge_requests`.
 */
function parseGitLab(url: URL): ImportParseResult {
  const segments = url.pathname.split("/").filter((p) => p.length > 0);

  const marker = segments.indexOf("-");
  const hasMarker = marker !== -1 && segments[marker + 1] === "merge_requests";

  if (!hasMarker) {
    return {
      ok: false,
      error: "not_a_pull_request",
      detail: "That URL is not a merge request. It should contain /-/merge_requests/ and a number.",
    };
  }

  const numberIdx = marker + 2;
  const numberRaw = segments[numberIdx];
  const projectSegments = segments.slice(0, marker);

  if (projectSegments.length < 2) {
    return {
      ok: false,
      error: "not_a_pull_request",
      detail: "That looks like a group, not a merge request.",
    };
  }

  const number = Number(numberRaw);
  if (!Number.isInteger(number) || number <= 0) {
    return { ok: false, error: "bad_number", detail: "The merge request number is not valid." };
  }

  const projectPath = projectSegments.join("/");
  const repo = projectSegments[projectSegments.length - 1];
  const owner = projectSegments.slice(0, -1).join("/");

  const canonicalUrl = `https://gitlab.com/${projectPath}/-/merge_requests/${number}`;
  return {
    ok: true,
    value: {
      source: "gitlab_mr",
      owner,
      repo,
      number,
      canonicalUrl,
      /*
       * The cache key uses the FULL project path. Using only `owner/repo` would
       * collide `a/b/proj` with `b/proj` — different projects, same key, one
       * team reading another's merge request description.
       */
      cacheKey: `gitlab_mr:${projectPath}#${number}`.toLowerCase(),
      cacheDocId: toDocId(`gitlab_mr:${projectPath}#${number}`),
    },
  };
}

/**
 * Turns a human-readable cache key into a legal Firestore document id.
 *
 * Kept as its own function because it is the one place the two forms are known
 * to correspond, and the rule in `firestore.rules` validates the RESULT against
 * a pattern — so a change here must be matched there or every cache write is
 * denied.
 */
export function toDocId(cacheKey: string): string {
  return cacheKey.toLowerCase().replace(/\//g, "_").replace(/#/g, "_");
}

/* ------------------------------------------------------------------ */
/* API endpoints                                                       */
/* ------------------------------------------------------------------ */

/**
 * The URL to GET for a parsed reference.
 *
 * GitLab needs the whole project path percent-encoded as ONE segment — the API
 * takes `projects/:id` where `:id` is the URL-encoded full path. Encoding the
 * segments and joining with `%2F` is what GitLab documents; encoding them
 * separately and leaving real slashes produces a 404.
 */
export function apiUrlFor(ref: ImportRef): string {
  if (ref.source === "github_pr") {
    return `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(
      ref.repo
    )}/pulls/${ref.number}`;
  }
  const projectPath = `${ref.owner}/${ref.repo}`;
  return `https://gitlab.com/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${ref.number}`;
}

/** What an import produces. Both providers' payloads reduce to this. */
export interface ImportedHandoff {
  title: string;
  body: string;
  /** Which provider, for the "Fetched from …" label. */
  source: ImportSource;
  canonicalUrl: string;
  /** Present on GitHub responses; used to show why a fetch was rate-limited. */
  rateLimitRemaining?: number;
}

export type ImportFetchError =
  | { kind: "rate_limited"; retryAfterSeconds: number | null }
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | { kind: "network" }
  | { kind: "bad_response"; detail: string };

export type ImportFetchResult =
  | { ok: true; value: ImportedHandoff }
  | { ok: false; error: ImportFetchError };

/**
 * Turns a provider JSON payload into `ImportedHandoff`.
 *
 * Separate from the fetch so it can be tested without a network, and so the
 * shape differences are in one readable place:
 *   GitHub: `title` + `body`      (body may be null)
 *   GitLab: `title` + `description`
 *
 * The title is joined to the body with a blank line because the handoff textarea
 * is plain prose and the extraction prompt reads claims out of it. A PR whose
 * title carries the claim ("Auth module complete") and whose body carries the
 * detail would otherwise lose the claim when only the body is imported.
 */
export function toImportedHandoff(
  payload: unknown,
  ref: ImportRef,
  rateLimitRemaining?: number
): ImportFetchResult {
  if (typeof payload !== "object" || payload === null) {
    return { ok: false, error: { kind: "bad_response", detail: "Unexpected response shape." } };
  }
  const record = payload as Record<string, unknown>;

  const title = typeof record.title === "string" ? record.title.trim() : "";
  const bodyRaw = ref.source === "github_pr" ? record.body : record.description;
  const body = typeof bodyRaw === "string" ? bodyRaw.trim() : "";

  if (title.length === 0 && body.length === 0) {
    return {
      ok: false,
      error: {
        kind: "bad_response",
        detail: "That pull request has no title and no description to import.",
      },
    };
  }

  return {
    ok: true,
    value: {
      title,
      body,
      source: ref.source,
      canonicalUrl: ref.canonicalUrl,
      ...(rateLimitRemaining === undefined ? {} : { rateLimitRemaining }),
    },
  };
}

/**
 * The text a successful import puts in the textarea.
 *
 * Title, blank line, body — and the title is omitted rather than left as a
 * dangling blank line when a PR has no title, because a leading newline in the
 * textarea reads as a bug.
 */
export function handoffTextFor(imported: ImportedHandoff): string {
  if (imported.title.length === 0) return imported.body;
  if (imported.body.length === 0) return imported.title;
  return `${imported.title}\n\n${imported.body}`;
}

/* ------------------------------------------------------------------ */
/* Caching                                                             */
/* ------------------------------------------------------------------ */

/**
 * How long a fetched PR body stays good.
 *
 * The spec asks for 1 hour to soften GitHub's 60-requests-per-hour-per-IP
 * limit. An hour matches that limit's own window, which is the only reason the
 * number is defensible: a longer cache serves stale text, a shorter one does
 * not help with the quota it exists to protect.
 */
export const IMPORT_CACHE_TTL_MS = 60 * 60 * 1000;

export const IMPORT_CACHE_COLLECTION = "importCache";

/** The cached document's shape. Mirrors what the rules validate. */
export interface CachedImport {
  title: string;
  body: string;
  source: ImportSource;
  canonicalUrl: string;
  /** Server timestamp, set by the writing client — see the rule comment. */
  fetchedAt: unknown;
}

/** True when a cached document is still inside its TTL. */
export function isCacheFresh(fetchedAtMs: number, nowMs: number): boolean {
  const age = nowMs - fetchedAtMs;

  /*
   * A negative age is normal and must NOT be treated as expired.
   *
   * `fetchedAt` is the SERVER's clock (the rules force `serverTimestamp()`);
   * `nowMs` is the CLIENT's. A user whose machine is ten minutes fast reads a
   * just-written document as ten minutes in the future, and calling that stale
   * would make every read a miss — a refetch loop for that one user, against a
   * limit that is per IP, so it would spend their whole team's quota.
   *
   * But "fresh forever" is not the answer either: a document dated a year ahead
   * (a bad write, a timezone bug, a tampered record) would then never expire
   * and would serve one stale PR body indefinitely.
   *
   * So: tolerate real skew, reject nonsense. A clock more than five minutes out
   * is not skew, and one extra fetch is the cheap side of getting it wrong.
   */
  if (age < 0) return -age <= MAX_CLOCK_SKEW_MS;
  return age < IMPORT_CACHE_TTL_MS;
}

/**
 * How far a client's clock may lead the server's before a cache entry is
 * treated as untrustworthy rather than merely fresh.
 *
 * Five minutes: larger than ordinary NTP drift on a laptop that just woke, far
 * smaller than any interval at which a wrong answer would matter.
 */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* The fetch                                                           */
/* ------------------------------------------------------------------ */

/**
 * Fetches one PR or MR.
 *
 * ── WHY THIS TAKES A `fetch` ───────────────────────────────────────────────
 *
 * Injected rather than reached for, so every branch below is testable without a
 * network. The tests that matter here are the failures: a 403 that means
 * "rate limited" versus a 403 that means "forbidden" are different messages to
 * the user and the same status code.
 *
 * ── THE RATE LIMIT IS PER IP, AND THAT IS A REAL LIMIT ─────────────────────
 *
 * GitHub gives 60 unauthenticated requests per hour per IP. Fifty beta teams
 * behind a shared corporate NAT, all importing PRs, is one IP with fifty users'
 * worth of traffic. The cache helps only for REPEATED fetches of the same PR, so
 * a team importing fifty different PRs will hit the ceiling and the message must
 * be honest about whose limit it is — it is ours, not theirs.
 */
export async function fetchImport(
  ref: ImportRef,
  fetchImpl: typeof fetch = fetch
): Promise<ImportFetchResult> {
  const url = apiUrlFor(ref);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        /*
         * GitHub documents a version header for its REST API. Without one the
         * response is pinned to whatever the default was when the account was
         * created, which drifts between users and makes "it worked yesterday"
         * impossible to reason about.
         */
        ...(ref.source === "github_pr" ? { "X-GitHub-Api-Version": "2022-11-28" } : {}),
      },
    });
  } catch {
    return { ok: false, error: { kind: "network" } };
  }

  if (response.status === 404) {
    /*
     * One status, three causes: the repo is private, the PR was deleted, or the
     * repository requires authentication. Reporting "not found" as "not found"
     * is correct — the alternative, guessing that a 404 means private and saying
     * so, would be a guess dressed as information. The UI adds the hint.
     */
    return { ok: false, error: { kind: "not_found" } };
  }

  if (response.status === 403 || response.status === 429) {
    /*
     * GitHub returns 403 (not 429) when the unauthenticated rate limit is
     * exhausted, and the ONLY way to tell that apart from a permission denial
     * is the `x-ratelimit-remaining: 0` header. Treating every 403 as
     * rate-limited would tell a user with a private repo to wait an hour, and
     * treating none as rate-limited would tell fifty users to check their
     * access to a public repository.
     */
    const remaining = response.headers.get("x-ratelimit-remaining");
    const isRateLimit = remaining === "0" || response.status === 429;
    if (!isRateLimit) return { ok: false, error: { kind: "forbidden" } };

    const reset = response.headers.get("x-ratelimit-reset");
    const retryAfter = response.headers.get("retry-after");
    let seconds: number | null = null;
    if (retryAfter) {
      const n = Number(retryAfter);
      if (Number.isFinite(n)) seconds = n;
    } else if (reset) {
      const epoch = Number(reset);
      if (Number.isFinite(epoch)) {
        seconds = Math.max(0, Math.ceil(epoch - Date.now() / 1000));
      }
    }
    return { ok: false, error: { kind: "rate_limited", retryAfterSeconds: seconds } };
  }

  if (!response.ok) {
    return { ok: false, error: { kind: "bad_response", detail: `HTTP ${response.status}` } };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, error: { kind: "bad_response", detail: "The response was not JSON." } };
  }

  const remainingHeader = response.headers.get("x-ratelimit-remaining");
  const remaining = remainingHeader === null ? undefined : Number(remainingHeader);
  return toImportedHandoff(payload, ref, remaining);
}

/**
 * The user-facing sentence for each failure.
 *
 * Kept beside the fetch so no call site invents its own wording — three
 * different phrasings of "rate limited" across three screens is how a product
 * ends up looking like it has three bugs.
 */
export function importErrorMessage(error: ImportFetchError): string {
  switch (error.kind) {
    case "rate_limited": {
      const wait =
        error.retryAfterSeconds === null
          ? "in a little while"
          : error.retryAfterSeconds < 120
            ? `in ${Math.ceil(error.retryAfterSeconds / 60)} minute${error.retryAfterSeconds < 60 ? "" : "s"}`
            : `in about ${Math.ceil(error.retryAfterSeconds / 60)} minutes`;
      /*
       * "GitHub limits unauthenticated requests to 60 an hour PER NETWORK
       * ADDRESS" — the per-address part is the surprising bit and the whole
       * reason a team behind one NAT hits it together. Saying "you made too many
       * requests" would be wrong and would send people looking for a bug in
       * their own usage.
       */
      return `GitHub's limit for requests without a token has been reached for this network. Try again ${wait}, or paste the description directly.`;
    }
    case "not_found":
      return "That pull request could not be found. It may be in a private repository, or the link may be wrong. You can still paste the description directly.";
    case "forbidden":
      return "GitHub refused the request. Try again, or paste the description directly.";
    case "network":
      return "Could not reach GitHub. Check your connection, or paste the description directly.";
    case "bad_response":
      return `${error.detail} You can still paste the description directly.`;
  }
}

/* ------------------------------------------------------------------ */
/* Firestore cache                                                     */
/* ------------------------------------------------------------------ */

/**
 * Reads a cached import, if one exists and is fresh.
 *
 * Returns null for "miss", "stale", and "unreadable" alike. The caller's next
 * step is the same in all three cases — fetch — so distinguishing them would
 * only add branches at the call site for the sake of a diagnostic nobody reads.
 *
 * Timestamps come back as Firestore `Timestamp` objects, which have a
 * `toMillis()`. A document written by a different client (or by hand) may carry
 * a string instead, so both are handled: a cache read must never throw, because
 * a broken cache should degrade to a fetch, not to an error screen.
 */
export async function readCachedImport(
  db: DbHandle,
  ref: ImportRef,
  nowMs: number = Date.now()
): Promise<ImportedHandoff | null> {
  try {
    const snap = await getDoc(doc(db, IMPORT_CACHE_COLLECTION, ref.cacheDocId));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;

    const fetchedAt = data.fetchedAt as { toMillis?: () => number } | string | undefined;
    const ms =
      typeof fetchedAt === "string"
        ? Date.parse(fetchedAt)
        : typeof fetchedAt?.toMillis === "function"
          ? fetchedAt.toMillis()
          : Number.NaN;
    if (Number.isNaN(ms) || !isCacheFresh(ms, nowMs)) return null;

    const source = data.source;
    if (source !== "github_pr" && source !== "gitlab_mr") return null;

    return {
      title: typeof data.title === "string" ? data.title : "",
      body: typeof data.body === "string" ? data.body : "",
      source,
      canonicalUrl: typeof data.canonicalUrl === "string" ? data.canonicalUrl : "",
    };
  } catch {
    // A cache miss caused by a permission error or an offline client is still a
    // miss. Never let the cache become a reason a feature fails.
    return null;
  }
}

/**
 * Writes an import to the cache.
 *
 * Fire-and-forget by contract: the caller already has the data it needs, and a
 * failed cache write costs one extra API call later, not a failed import. So
 * this swallows and returns a boolean for tests rather than throwing into a
 * path whose job is to fill a textarea.
 */
export async function writeCachedImport(
  db: DbHandle,
  ref: ImportRef,
  imported: ImportedHandoff
): Promise<boolean> {
  try {
    await setDoc(doc(db, IMPORT_CACHE_COLLECTION, ref.cacheDocId), {
      title: imported.title,
      body: imported.body,
      source: imported.source,
      canonicalUrl: imported.canonicalUrl,
      fetchedAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 3.5.1 — GitHub Actions run URLs                                     */
/* ------------------------------------------------------------------ */

/**
 * A GitHub Actions workflow run reference.
 *
 * Kept separate from `ImportRef` rather than bolted onto it: a PR and a run
 * answer different questions and populate different fields. Folding them into
 * one type would mean every `ImportRef` consumer learning to ignore fields it
 * cannot use.
 */
export interface ActionsRunRef {
  owner: string;
  repo: string;
  runId: string;
  canonicalUrl: string;
}

/**
 * Parses a workflow-run URL.
 *
 * Accepts the two shapes GitHub actually produces:
 *   https://github.com/{owner}/{repo}/actions/runs/{run_id}
 *   https://github.com/{owner}/{repo}/actions/runs/{run_id}/job/{job_id}
 *
 * The `/job/` tail is STRIPPED rather than rejected: a user who is looking at
 * one job's log and copies the address bar has pasted a perfectly good pointer
 * to the run they mean. Refusing it would be pedantry that costs a retry.
 */
export function parseActionsRunUrl(
  raw: string
): { ok: true; value: ActionsRunRef } | { ok: false; error: ImportParseError; detail: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "not_a_url", detail: "That does not look like a URL." };
  }

  if (url.protocol !== "https:") {
    return {
      ok: false,
      error: "not_https",
      detail: "Only https:// links can be imported.",
    };
  }
  if (url.username !== "" || url.password !== "") {
    return {
      ok: false,
      error: "embedded_credentials",
      detail: "Remove the username and password from the URL and try again.",
    };
  }
  if (url.hostname !== "github.com") {
    return {
      ok: false,
      error: "unsupported_host",
      detail:
        url.hostname === "gitlab.com"
          ? "GitLab merge requests can be imported, but not GitLab CI pipelines."
          : "Only github.com workflow runs can be imported.",
    };
  }

  const segments = url.pathname.split("/").filter(Boolean);
  // owner / repo / actions / runs / {run_id} [/ job / {job_id}]
  if (segments.length < 5 || segments[2] !== "actions" || segments[3] !== "runs") {
    return {
      ok: false,
      error: "unsupported_path",
      detail:
        "That is a GitHub URL, but not a workflow run. Expected /owner/repo/actions/runs/123.",
    };
  }

  const [owner, repo, , , runId] = segments;
  if (!owner || !repo || !runId || !/^\d+$/.test(runId)) {
    return {
      ok: false,
      error: "unsupported_path",
      detail: "The run id should be a number, like /actions/runs/123456789.",
    };
  }

  return {
    ok: true,
    value: {
      owner,
      repo,
      runId,
      canonicalUrl: `https://github.com/${owner}/${repo}/actions/runs/${runId}`,
    },
  };
}

/** The public API path for one run's log archive. */
export function actionsLogUrlFor(ref: ActionsRunRef): string {
  return `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(
    ref.repo
  )}/actions/runs/${ref.runId}/logs`;
}

/**
 * Whether this build can fetch Actions logs at all.
 *
 * It cannot, and the constant exists so the UI reads the reason from one place
 * instead of hard-coding a lie or a mystery.
 *
 * WHAT THE ENDPOINTS ACTUALLY DO (verified against api.github.com, 2026-11-27):
 *
 *   GET /repos/{owner}/{repo}/actions/runs/{id}        → 200 unauthenticated
 *   GET /repos/{owner}/{repo}/actions/runs/{id}/logs   → 403 unauthenticated
 *   GET /repos/{owner}/{repo}/actions/jobs/{id}/logs   → 403 unauthenticated
 *   …/logs with a bogus bearer token                   → 401
 *
 * So the spec is RIGHT that logs require auth — unlike its GitLab claim in 3.4,
 * which was wrong. A listing is public; a log is not.
 *
 * There is no path to this from a browser-only build without shipping a token,
 * and a token in the client bundle is readable by anyone. The spec's answer is a
 * Cloud Function holding the token, and the rest of `canFetchActionsLogs`'s
 * comment explains why that is not a small addition here.
 */
export const ACTIONS_LOGS_REQUIRE_AUTH = true;

/**
 * Why this is false, in full.
 *
 * The obvious objection: `functions/src/index.ts` ALREADY calls `defineSecret`
 * (for `DISCORD_WEBHOOK_URL`), so "there is no secret path" would be false. The
 * infrastructure exists and is proven.
 *
 * What does not exist is everything else the spec's Cloud Function needs:
 *
 * 1. A GitHub App or a PAT with `actions:read`. `DISCORD_WEBHOOK_URL` is a
 *    capability scoped to one channel of our own Discord; a GitHub token reads
 *    every repository the installation covers. Same mechanism, completely
 *    different blast radius, and the second one needs a security review that
 *    has not happened.
 *
 * 2. A ZIP reader. The logs endpoint returns an archive. `functions/` has two
 *    dependencies — `firebase-admin` and `firebase-functions` — and no zip
 *    library. Adding one is fine; adding one under deadline to a function that
 *    also holds a repo-reading token is not.
 *
 * 3. A decision about the 5,000/hour ceiling being SHARED. The spec says
 *    "5,000 requests/hour per installation — not the user's personal token",
 *    presenting that as the safe choice. It is the opposite for abuse: one
 *    token serves every user, so one user in a loop exhausts the ceiling for
 *    everybody, and the failure is invisible to everyone but the people it
 *    breaks. A per-user ceiling is worse for privacy and better for blast
 *    radius; the spec picks the option that is easier to implement.
 *
 * The honest ordering is: ship coverage (§3.5.3), which needs no token at all
 * and no network, and defer the log fetch until it has a reviewed credential
 * story. Pasting test output already works today and always will.
 */
export const canFetchActionsLogs = false;

/**
 * What the UI tells a user who tries anyway.
 *
 * It names the reason and offers the thing that works. A disabled control with
 * no explanation is the same experience as a bug.
 */
export const ACTIONS_LOG_UNAVAILABLE_REASON =
  "Fetching workflow logs needs a GitHub credential, and this build keeps no tokens in the browser. Paste the failing test output instead — the parser reads GitHub Actions logs as-is.";

/**
 * True when the pasted test output already looks like GitHub Actions output.
 *
 * Used to reassure a user who DID paste their log that nothing further is
 * needed. The parser already handles the `##[group]` / `##[error]` wrapper (see
 * `ci_formats.rs`), so this is a confirmation, not a new capability.
 */
export function looksLikeActionsLog(text: string): boolean {
  return /##\[(group|error|warning|command|section)\]/.test(text) || /Run .*\n/.test(text);
}
