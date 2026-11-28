import { describe, expect, it, vi } from "vitest";
import { ANALYTICS_EVENTS, IMPORT_METHODS } from "../src/analytics.js";
import {
  ACTIONS_LOGS_REQUIRE_AUTH,
  ACTIONS_LOG_UNAVAILABLE_REASON,
  IMPORT_CACHE_TTL_MS,
  MAX_CLOCK_SKEW_MS,
  actionsLogUrlFor,
  apiUrlFor,
  canFetchActionsLogs,
  fetchImport,
  handoffTextFor,
  importErrorMessage,
  isCacheFresh,
  looksLikeActionsLog,
  parseActionsRunUrl,
  parseImportUrl,
  toDocId,
  toImportedHandoff,
} from "../src/import-sources.js";

/** Asserts a URL parses and returns the value, narrowing for the test body. */
function parse(raw: string) {
  const r = parseImportUrl(raw);
  if (!r.ok) throw new Error(`expected ${raw} to parse, got ${r.error}: ${r.detail}`);
  return r.value;
}

function rejects(raw: string) {
  const r = parseImportUrl(raw);
  if (r.ok) throw new Error(`expected ${raw} to be rejected, but it parsed as ${r.value.cacheKey}`);
  return r.error;
}

/* ------------------------------------------------------------------ */
/* URL parsing — the security boundary                                 */
/* ------------------------------------------------------------------ */

describe("github url parsing", () => {
  it("parses the canonical PR url", () => {
    const ref = parse("https://github.com/facebook/react/pull/123");
    expect(ref).toMatchObject({
      source: "github_pr",
      owner: "facebook",
      repo: "react",
      number: 123,
      canonicalUrl: "https://github.com/facebook/react/pull/123",
    });
  });

  it("accepts /pulls/ as well as /pull/", () => {
    // Verified live: github.com/o/r/pulls/1 returns 200. Not the link GitHub
    // gives you, but it is what ends up in an address bar.
    expect(parse("https://github.com/o/r/pulls/7").number).toBe(7);
  });

  it("strips an anchor and sub-page path", () => {
    expect(parse("https://github.com/o/r/pull/5#issue-123").canonicalUrl).toBe(
      "https://github.com/o/r/pull/5"
    );
    expect(parse("https://github.com/o/r/pull/5/files").canonicalUrl).toBe(
      "https://github.com/o/r/pull/5"
    );
  });

  it("produces a slash-free document id, which Firestore requires", () => {
    /*
     * A Firestore doc id cannot contain `/`. A reference to
     * `importCache/github_pr:facebook/react#123` is parsed as a three-segment
     * PATH and throws before any rule runs — found by the rules test, not by
     * any unit test, because the unit tests only ever looked at the key.
     */
    const ref = parse("https://github.com/Foo/Bar/pull/1");
    expect(ref.cacheDocId).not.toContain("/");
    expect(ref.cacheDocId).not.toContain("#");
    expect(ref.cacheDocId).toMatch(/^(github_pr|gitlab_mr):[a-z0-9._-]+_\d+$/);
    // The readable form is kept for logs and display.
    expect(ref.cacheKey).toContain("/");
  });

  it("gives distinct repositories distinct document ids", () => {
    // `a/b/proj` vs `b/proj`: different projects, and the id must say so.
    const deep = parse("https://gitlab.com/a/b/proj/-/merge_requests/1");
    const shallow = parse("https://gitlab.com/b/proj/-/merge_requests/1");
    expect(deep.cacheDocId).not.toBe(shallow.cacheDocId);
  });

  it("lowercases the cache key so Foo/Bar and foo/bar share a fetch", () => {
    // GitHub treats owner/repo case-insensitively. Caching them separately
    // spends two API calls and two documents on one pull request.
    expect(parse("https://github.com/Foo/Bar/pull/1").cacheDocId).toBe(
      parse("https://github.com/foo/bar/pull/1").cacheDocId
    );
  });

  it("rejects a repository url with a message that says what to do", () => {
    // "unsupported" would leave the user confused: it IS a GitHub URL.
    expect(rejects("https://github.com/facebook/react")).toBe("not_a_pull_request");
  });

  it("rejects an issues url", () => {
    expect(rejects("https://github.com/o/r/issues/5")).toBe("not_a_pull_request");
  });

  it("rejects a non-numeric PR number", () => {
    expect(rejects("https://github.com/o/r/pull/abc")).toBe("bad_number");
    expect(rejects("https://github.com/o/r/pull/0")).toBe("bad_number");
    expect(rejects("https://github.com/o/r/pull/-3")).toBe("bad_number");
  });
});

describe("look-alike hosts", () => {
  /**
   * This is the whole reason the host is compared for equality and not
   * `endsWith`/`includes`. A pasted URL is followed by a fetch, so the host
   * check IS the SSRF boundary.
   */
  it("rejects a host that merely ends with the real domain", () => {
    expect(rejects("https://evilgithub.com/o/r/pull/1")).toBe("unsupported_host");
    expect(rejects("https://notgithub.com/o/r/pull/1")).toBe("unsupported_host");
  });

  it("rejects a domain that uses the real one as a prefix", () => {
    expect(rejects("https://github.com.evil.tld/o/r/pull/1")).toBe("unsupported_host");
  });

  it("rejects a userinfo trick where the real host is in the username", () => {
    /*
     * `https://github.com@evil.tld/o/r/pull/1` has hostname `evil.tld` and
     * username `github.com`. A check that searched the whole URL STRING for
     * "github.com" would pass it and then fetch from evil.tld.
     *
     * It is rejected by the credentials check, which runs first — `github.com`
     * is parsed AS the username, and any userinfo is refused. That is the
     * stricter of the two rejections and the right one: whatever this URL was
     * for, it was not a link someone meant to paste.
     */
    expect(rejects("https://github.com@evil.tld/o/r/pull/1")).toBe("embedded_credentials");
  });

  it("still refuses the host even with the userinfo removed", () => {
    // Proves the host check is independent of the credentials check and is not
    // doing its job by accident.
    expect(rejects("https://evil.tld/o/r/pull/1")).toBe("unsupported_host");
  });

  it("rejects embedded credentials rather than silently stripping them", () => {
    // A token pasted into a URL is either a mistake or an attempt to make us
    // fetch with someone's credentials. Refuse and say so.
    expect(rejects("https://user:tok@github.com/o/r/pull/1")).toBe("embedded_credentials");
  });

  it("rejects plain http rather than upgrading it silently", () => {
    expect(rejects("http://github.com/o/r/pull/1")).toBe("insecure_transport");
  });

  it("names the self-hosted GitLab limitation instead of saying unsupported", () => {
    // The spec defers self-hosted to Phase 4; the user deserves the real reason.
    expect(rejects("https://git.corp.example.com/g/p/-/merge_requests/1")).toBe("unsupported_host");
    expect(rejects("https://gitlab.mycompany.com/g/p/-/merge_requests/1")).toBe(
      "self_hosted_not_supported"
    );
  });

  it("rejects an empty or non-URL input with a readable error", () => {
    expect(rejects("")).toBe("not_a_url");
    expect(rejects("facebook/react/pull/1")).toBe("not_a_url");
    expect(rejects("just some text")).toBe("not_a_url");
  });
});

describe("gitlab url parsing", () => {
  it("parses a merge request url", () => {
    const ref = parse("https://gitlab.com/gitlab-org/gitlab-foss/-/merge_requests/42");
    expect(ref).toMatchObject({
      source: "gitlab_mr",
      owner: "gitlab-org",
      repo: "gitlab-foss",
      number: 42,
    });
  });

  it("handles nested subgroups, which a two-segment parser cannot", () => {
    /*
     * The spec's API path assumes `projects/{owner}%2F{repo}` — two segments.
     * GitLab allows arbitrary nesting, and this is an ordinary URL in any
     * company that uses subgroups. Everything before `/-/` is the project.
     */
    const ref = parse("https://gitlab.com/group/subgroup/project/-/merge_requests/9");
    expect(ref.owner).toBe("group/subgroup");
    expect(ref.repo).toBe("project");
    expect(apiUrlFor(ref)).toBe(
      "https://gitlab.com/api/v4/projects/group%2Fsubgroup%2Fproject/merge_requests/9"
    );
  });

  it("does not collide two projects that share a trailing path", () => {
    // `a/b/proj` and `b/proj` are different projects. A cache key built from
    // only the last two segments would let one team read another's MR.
    const deep = parse("https://gitlab.com/a/b/proj/-/merge_requests/1");
    const shallow = parse("https://gitlab.com/b/proj/-/merge_requests/1");
    expect(deep.cacheDocId).not.toBe(shallow.cacheDocId);
  });

  it("rejects a url without the /-/ marker", () => {
    expect(rejects("https://gitlab.com/g/p/merge_requests/1")).toBe("not_a_pull_request");
  });

  it("rejects a group url", () => {
    expect(rejects("https://gitlab.com/my-group")).toBe("not_a_pull_request");
  });
});

describe("api endpoints", () => {
  it("builds the github endpoint", () => {
    expect(apiUrlFor(parse("https://github.com/o/r/pull/3"))).toBe(
      "https://api.github.com/repos/o/r/pulls/3"
    );
  });

  it("percent-encodes the gitlab project path as ONE segment", () => {
    // Real slashes produce a 404; GitLab wants `projects/group%2Fproject`.
    expect(apiUrlFor(parse("https://gitlab.com/g/p/-/merge_requests/3"))).toBe(
      "https://gitlab.com/api/v4/projects/g%2Fp/merge_requests/3"
    );
  });
});

/* ------------------------------------------------------------------ */
/* Payload reduction                                                   */
/* ------------------------------------------------------------------ */

describe("payload reduction", () => {
  const gh = parse("https://github.com/o/r/pull/1");
  const gl = parse("https://gitlab.com/g/p/-/merge_requests/1");

  it("reads `body` on github and `description` on gitlab", () => {
    // The single real difference between the two payloads, in one place.
    const a = toImportedHandoff({ title: "T", body: "B" }, gh);
    const b = toImportedHandoff({ title: "T", description: "B" }, gl);
    expect(a.ok && a.value.body).toBe("B");
    expect(b.ok && b.value.body).toBe("B");
  });

  it("treats a null body as empty rather than failing", () => {
    // GitHub returns body: null for a PR with no description. That is a valid
    // import — the title alone may carry the claim.
    const r = toImportedHandoff({ title: "Auth module complete", body: null }, gh);
    expect(r.ok).toBe(true);
    if (r.ok) expect(handoffTextFor(r.value)).toBe("Auth module complete");
  });

  it("refuses a pull request with neither title nor description", () => {
    const r = toImportedHandoff({ title: "", body: "  " }, gh);
    expect(r.ok).toBe(false);
  });

  it("joins title and body with a blank line", () => {
    // The title often carries the claim; importing only the body would lose it.
    const r = toImportedHandoff({ title: "Auth done", body: "Bar the refresh flow." }, gh);
    if (!r.ok) throw new Error("expected ok");
    expect(handoffTextFor(r.value)).toBe("Auth done\n\nBar the refresh flow.");
  });

  it("does not leave a leading blank line when the title is empty", () => {
    const r = toImportedHandoff({ title: "", body: "Only a body." }, gh);
    if (!r.ok) throw new Error("expected ok");
    expect(handoffTextFor(r.value)).toBe("Only a body.");
  });

  it("rejects a non-object payload", () => {
    expect(toImportedHandoff("<html>", gh).ok).toBe(false);
    expect(toImportedHandoff(null, gh).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Fetch failures — where the messages come from                       */
/* ------------------------------------------------------------------ */

describe("fetch failure classification", () => {
  const ref = parse("https://github.com/o/r/pull/1");

  const respond = (status: number, headers: Record<string, string> = {}, body: unknown = {}) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json", ...headers },
        })
    ) as unknown as typeof fetch;

  it("classifies 404 as not_found", async () => {
    const r = await fetchImport(ref, respond(404));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("not_found");
  });

  it("classifies a 403 with x-ratelimit-remaining: 0 as rate limited", async () => {
    /*
     * GitHub returns 403, not 429, when the unauthenticated limit is exhausted.
     * The header is the ONLY way to tell it from a permission denial — and the
     * two need different advice: wait, versus check your access.
     */
    const reset = String(Math.floor(Date.now() / 1000) + 300);
    const r = await fetchImport(
      ref,
      respond(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset })
    );
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.kind === "rate_limited") {
      expect(r.error.retryAfterSeconds).toBeGreaterThan(200);
    } else {
      throw new Error("expected rate_limited");
    }
  });

  it("classifies a 403 without the exhausted header as forbidden", async () => {
    // Telling this user to wait an hour would be wrong and unhelpful.
    const r = await fetchImport(ref, respond(403, { "x-ratelimit-remaining": "42" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("forbidden");
  });

  it("classifies 429 as rate limited regardless of headers", async () => {
    const r = await fetchImport(ref, respond(429, { "retry-after": "90" }));
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.kind === "rate_limited") expect(r.error.retryAfterSeconds).toBe(90);
  });

  it("classifies a network throw without leaking the exception", async () => {
    const throwing = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const r = await fetchImport(ref, throwing);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("network");
  });

  it("classifies a non-JSON 200 as a bad response", async () => {
    const html = vi.fn(
      async () => new Response("<html>rate limited</html>", { status: 200 })
    ) as unknown as typeof fetch;
    const r = await fetchImport(ref, html);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("bad_response");
  });

  it("passes the remaining quota through on success", async () => {
    const r = await fetchImport(
      ref,
      respond(200, { "x-ratelimit-remaining": "59" }, { title: "T", body: "B" })
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.rateLimitRemaining).toBe(59);
  });
});

describe("error messages", () => {
  it("says the limit is per network, not per person", () => {
    /*
     * This is the surprising part and the reason a whole team behind one NAT
     * hits it together. "You made too many requests" would be false and would
     * send people looking for a bug in their own usage.
     */
    const msg = importErrorMessage({ kind: "rate_limited", retryAfterSeconds: 2400 });
    expect(msg).toContain("network");
    expect(msg).toContain("40 minutes");
  });

  it("offers the paste fallback on every failure", () => {
    // The import is a convenience. It must never be the only way in.
    for (const error of [
      { kind: "rate_limited" as const, retryAfterSeconds: 60 },
      { kind: "not_found" as const },
      { kind: "forbidden" as const },
      { kind: "network" as const },
      { kind: "bad_response" as const, detail: "HTTP 500" },
    ]) {
      expect(importErrorMessage(error).toLowerCase()).toContain("paste");
    }
  });
});

describe("cache freshness", () => {
  it("is fresh inside the hour and stale after it", () => {
    const now = 1_700_000_000_000;
    expect(isCacheFresh(now - 59 * 60 * 1000, now)).toBe(true);
    expect(isCacheFresh(now - 61 * 60 * 1000, now)).toBe(false);
    expect(IMPORT_CACHE_TTL_MS).toBe(60 * 60 * 1000);
  });

  it("treats a future timestamp as fresh, not as ancient", () => {
    // A clock skew must not turn every document into a refetch storm.
    expect(isCacheFresh(1_700_000_000_000 + 60_000, 1_700_000_000_000)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* The analytics vocabulary                                            */
/* ------------------------------------------------------------------ */

describe("import method vocabulary", () => {
  it("names every input source the UI can show", () => {
    // A closed list, so a typo in an emit call is a type error rather than an
    // event that silently never appears in the console.
    expect([...IMPORT_METHODS]).toEqual(["paste", "github_pr", "gitlab_mr", "slack", "linear"]);
  });

  it("includes paste, because paste is the denominator", () => {
    /*
     * "12% of handoffs came from an import" is the only sentence this event can
     * support, and it is not computable from import events alone — Firebase
     * reports counts, not the absence of a call.
     */
    expect(IMPORT_METHODS).toContain("paste");
  });

  it("matches the source names the parser produces", () => {
    // The event's `method` for an import is the ImportRef's `source`, verbatim.
    // If these drifted, the dashboard would show two names for one provider.
    const ref = parse("https://github.com/a/b/pull/1");
    expect(IMPORT_METHODS).toContain(ref.source);
    const mr = parse("https://gitlab.com/a/b/-/merge_requests/1");
    expect(IMPORT_METHODS).toContain(mr.source);
  });

  it("is registered in the event catalog", () => {
    expect(ANALYTICS_EVENTS).toContain("handoff_import_used");
  });
});

/* ------------------------------------------------------------------ */
/* Cache decisions                                                     */
/* ------------------------------------------------------------------ */

describe("cache freshness", () => {
  /*
   * The cache exists because GitHub's ceiling is 60 requests per hour PER IP
   * ADDRESS — so a team behind one NAT shares it. The TTL is the whole
   * mechanism; these tests pin its edges.
   */
  it("treats an entry exactly one hour old as stale", () => {
    // Half-open, like every other window in this codebase: `[fetchedAt, +ttl)`.
    expect(isCacheFresh(Date.now() - IMPORT_CACHE_TTL_MS, Date.now())).toBe(false);
  });

  it("treats an entry one millisecond short of the ttl as fresh", () => {
    const now = 1_700_000_000_000;
    expect(isCacheFresh(now - IMPORT_CACHE_TTL_MS + 1, now)).toBe(true);
  });

  it("tolerates a client clock that is a little ahead", () => {
    /*
     * `fetchedAt` is the server's clock, `now` is the client's. A user whose
     * machine is a few minutes fast reads a just-written entry as future-dated.
     * Calling that stale would make every read a miss for that user — a
     * refetch loop against a limit that is per IP, so it would burn their whole
     * team's quota.
     */
    const now = 1_700_000_000_000;
    expect(isCacheFresh(now + 60_000, now)).toBe(true);
  });

  it("rejects a timestamp far in the future", () => {
    /*
     * But not unboundedly: a document dated a year ahead would never expire and
     * would serve one stale body forever. Past five minutes it is not skew, and
     * one extra fetch is the cheap side of being wrong.
     */
    const now = 1_700_000_000_000;
    expect(isCacheFresh(now + MAX_CLOCK_SKEW_MS + 1, now)).toBe(false);
  });
});

describe("toDocId", () => {
  it("produces an id Firestore will accept", () => {
    expect(toDocId("github_pr:facebook/react#123")).toBe("github_pr:facebook_react_123");
  });

  it("keeps distinct projects distinct", () => {
    expect(toDocId("gitlab_mr:a/b/proj#1")).not.toBe(toDocId("gitlab_mr:b/proj#1"));
  });
});

/* ------------------------------------------------------------------ */
/* 3.5.1 — GitHub Actions run URLs                                     */
/* ------------------------------------------------------------------ */

describe("actions run url parsing", () => {
  function run(raw: string) {
    const r = parseActionsRunUrl(raw);
    if (!r.ok) throw new Error(`expected ${raw} to parse, got ${r.error}`);
    return r.value;
  }
  function rejectsRun(raw: string) {
    const r = parseActionsRunUrl(raw);
    if (r.ok) throw new Error(`expected ${raw} to be rejected`);
    return r.error;
  }

  it("parses the run URL GitHub puts in the address bar", () => {
    const r = run("https://github.com/cli/cli/actions/runs/46150934339");
    expect(r.owner).toBe("cli");
    expect(r.repo).toBe("cli");
    expect(r.runId).toBe("46150934339");
    expect(r.canonicalUrl).toBe("https://github.com/cli/cli/actions/runs/46150934339");
  });

  it("accepts a url pointing at one job, and strips the job tail", () => {
    /*
     * A user looking at a single job's log copies THAT url. Refusing it would
     * be pedantry that costs a retry for a perfectly good pointer to the run
     * they mean.
     */
    const r = run("https://github.com/cli/cli/actions/runs/46150934339/job/140997206083");
    expect(r.runId).toBe("46150934339");
    expect(r.canonicalUrl).not.toContain("/job/");
  });

  it("puts the owner and repo in the right slots", () => {
    // `/actions/runs/` is at a fixed depth only because owner and repo are
    // exactly two segments. Reading them off the end would swap them silently.
    const r = run("https://github.com/facebook/react/actions/runs/1");
    expect(r.owner).toBe("facebook");
    expect(r.repo).toBe("react");
  });

  it("rejects a gitlab pipeline url, and says what IS supported", () => {
    const r = parseActionsRunUrl("https://gitlab.com/a/b/-/pipelines/1");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("unsupported_host");
      expect(r.detail).toContain("GitLab merge requests can be imported");
    }
  });

  it("rejects a pull request url, because that is the other importer", () => {
    // Pasting a PR link into the run box is the single most likely mistake, and
    // the message has to point at the right control rather than say "invalid".
    const r = parseActionsRunUrl("https://github.com/a/b/pull/1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("unsupported_path");
  });

  it("rejects a non-numeric run id", () => {
    expect(rejectsRun("https://github.com/a/b/actions/runs/abc")).toBe("unsupported_path");
  });

  it("rejects http and credentials, same as the pr parser", () => {
    expect(rejectsRun("http://github.com/a/b/actions/runs/1")).toBe("not_https");
    expect(rejectsRun("https://u:p@github.com/a/b/actions/runs/1")).toBe("embedded_credentials");
    expect(rejectsRun("https://evil.tld/a/b/actions/runs/1")).toBe("unsupported_host");
  });

  it("builds the log url the api expects", () => {
    const r = run("https://github.com/cli/cli/actions/runs/46150934339");
    expect(actionsLogUrlFor(r)).toBe(
      "https://api.github.com/repos/cli/cli/actions/runs/46150934339/logs"
    );
  });
});

describe("actions logs are honestly unavailable", () => {
  /*
   * Verified against api.github.com on 2026-11-27:
   *   GET /repos/{o}/{r}/actions/runs/{id}       → 200 unauthenticated
   *   GET /repos/{o}/{r}/actions/runs/{id}/logs  → 403 unauthenticated
   *   …/logs with a bogus bearer token           → 401
   *
   * The spec is RIGHT this time (unlike its GitLab claim in 3.4): logs need
   * auth. A browser-only build cannot hold a token, so the feature is off and
   * the reason is stated rather than faked.
   */
  it("is off, and the flag says so", () => {
    expect(canFetchActionsLogs).toBe(false);
    expect(ACTIONS_LOGS_REQUIRE_AUTH).toBe(true);
  });

  it("gives a reason that names the credential and offers the working path", () => {
    // A disabled control with no explanation is indistinguishable from a bug.
    expect(ACTIONS_LOG_UNAVAILABLE_REASON).toContain("credential");
    expect(ACTIONS_LOG_UNAVAILABLE_REASON.toLowerCase()).toContain("paste");
  });

  it("recognises actions output a user pasted instead", () => {
    // So the UI can confirm "this is already what we needed" rather than
    // leaving them to wonder whether the disabled button mattered.
    expect(
      looksLikeActionsLog("##[group]Run npm test\n##[error]Process completed with exit code 1")
    ).toBe(true);
    expect(looksLikeActionsLog("FAIL src/auth.test.ts\n  ● rotates token")).toBe(false);
  });
});
