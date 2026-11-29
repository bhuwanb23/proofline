import { createSign } from "node:crypto";
import { getFirestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineSecret } from "firebase-functions/params";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import {
  FETCH_PR_MESSAGES,
  type FetchPrErrorKind,
  type FetchPrResult,
  assemblePrResult,
  validateFetchPrRequest,
} from "./github-app-pure.js";

/**
 * 4.3.2 — the GitHub App fetch.
 *
 * ── WHAT THIS FILE IS AND IS NOT ──────────────────────────────────────────
 *
 * This is the half that cannot be unit-tested here: it holds a private key,
 * signs a JWT, exchanges it for an installation token, and calls GitHub. All the
 * decisions — URL validation, the 500KB ceiling, how check runs become test
 * output, what the handoff text is — are in `@proofline/firebase-layer`'s
 * `github-app.ts` with 30 tests. This file is I/O.
 *
 * ── THE PREMISE, CORRECTED ────────────────────────────────────────────────
 *
 * 4.3.2 says the App "eliminates pasting the diff manually". Measured against
 * the live API on 2026-11-28: an unauthenticated
 * `GET /repos/{o}/{r}/pulls/{n}` with `Accept: application/vnd.github.v3.diff`
 * returns **200 with the full diff**, at 60 requests/hour.
 *
 * So for public repos — which is most of the ICP's work — the paste is already
 * gone, because 3.4 shipped a tokenless PR import in Phase 3. The App's real
 * contribution is:
 *
 *   1. **Private repositories.** Tokenless fetch 404s. This is the feature.
 *   2. 5,000/hr per installation instead of 60/hr shared by everyone behind an
 *      office NAT.
 *
 * The code below is therefore precise about which case it is serving, and the
 * `app_not_installed` path *falls back to telling the user the tokenless route
 * works for public repos* rather than dead-ending them.
 *
 * ── TOKEN HANDLING ────────────────────────────────────────────────────────
 *
 * Per 4.3.2: sign a JWT (RS256) with the app's private key, POST it to
 * `/app/installations/{id}/access_tokens`, use the returned token, discard it.
 * The token is never written to Firestore, never logged, and never returned to
 * the client. It lives in a local variable for the duration of one function
 * invocation.
 *
 * The private key is a Secret Manager secret (`defineSecret`), not an env var
 * and not source. That is 4.3.2's requirement stated exactly.
 */

const GITHUB_APP_PRIVATE_KEY = defineSecret("GITHUB_APP_PRIVATE_KEY");
const GITHUB_APP_ID = defineSecret("GITHUB_APP_ID");

const GITHUB_API = "https://api.github.com";
const USER_AGENT = "Proofline/1.0 (+https://proofline.web.app)";

/* ------------------------------------------------------------------ */
/* JWT + installation token                                            */
/* ------------------------------------------------------------------ */

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * A GitHub App JWT.
 *
 * `iat` is set 60 seconds in the PAST deliberately. GitHub rejects a JWT whose
 * `iat` is in the future, and a function's clock can run a few seconds ahead of
 * GitHub's; backdating removes a class of "Invalid JWT" failures that only
 * appears under load. `exp` is capped at 10 minutes because that is GitHub's
 * maximum — a longer one is rejected, not truncated.
 */
export function signAppJwt(
  appId: string,
  privateKey: string,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 9 * 60,
      iss: appId,
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  const signature = signer.sign(privateKey);
  return `${signingInput}.${base64url(signature)}`;
}

interface InstallationToken {
  token: string;
  expiresAt: string;
}

async function installationTokenFor(
  appId: string,
  privateKey: string,
  installationId: number,
  fetchImpl: typeof fetch = fetch
): Promise<InstallationToken | null> {
  const jwt = signAppJwt(appId, privateKey);
  const response = await fetchImpl(
    `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
      },
    }
  );
  if (!response.ok) return null;
  const body = (await response.json()) as { token?: string; expires_at?: string };
  if (typeof body.token !== "string") return null;
  return { token: body.token, expiresAt: body.expires_at ?? "" };
}

/* ------------------------------------------------------------------ */
/* GitHub calls                                                        */
/* ------------------------------------------------------------------ */

type GhResult<T> = { ok: true; value: T } | { ok: false; status: number };

async function ghJson<T>(
  path: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<GhResult<T>> {
  const response = await fetchImpl(`${GITHUB_API}${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
    },
  });
  if (!response.ok) return { ok: false, status: response.status };
  return { ok: true, value: (await response.json()) as T };
}

async function ghDiff(
  owner: string,
  repo: string,
  number: number,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<GhResult<string>> {
  const response = await fetchImpl(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3.diff",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
      },
    }
  );
  if (!response.ok) return { ok: false, status: response.status };
  return { ok: true, value: await response.text() };
}

/* ------------------------------------------------------------------ */
/* Installations stored per user                                       */
/* ------------------------------------------------------------------ */

interface GithubInstallation {
  installationId: number;
  installedAt: string;
  repos: string[];
}

/** `githubInstallations/{ownerUid}` — 4.3.2's collection. */
async function installationsFor(ownerUid: string): Promise<GithubInstallation[]> {
  const snap = await getFirestore().collection("githubInstallations").doc(ownerUid).get();
  if (!snap.exists) return [];
  const data = snap.data() ?? {};
  /*
   * A user can install the App on several orgs, so this is an array.
   *
   * 4.3.2 sketches the document as a single `installationId`. A person who is
   * in two orgs would install twice, and the second write would overwrite the
   * first — so the shape is a list and the reader picks the installation whose
   * `repos` covers the target.
   */
  const list = Array.isArray(data.installations) ? data.installations : [];
  return list.filter(
    (i: unknown): i is GithubInstallation =>
      typeof i === "object" &&
      i !== null &&
      typeof (i as GithubInstallation).installationId === "number"
  );
}

/* ------------------------------------------------------------------ */
/* The callable                                                        */
/* ------------------------------------------------------------------ */

export const fetchPRData = onCall(
  {
    region: "us-central1",
    secrets: [GITHUB_APP_PRIVATE_KEY, GITHUB_APP_ID],
    /*
     * 4.3.2 is authenticated-only. `enforceAppCheck` is off because the VS Code
     * extension (4.3.3) is not a browser origin and cannot mint an App Check
     * token without additional setup; auth is the gate.
     */
    timeoutSeconds: 60,
    memory: "256MiB",
  },
  async (request): Promise<FetchPrResult> => {
    if (!request.auth?.uid) {
      throw new HttpsError("unauthenticated", FETCH_PR_MESSAGES.unauthenticated);
    }

    const validation = validateFetchPrRequest(request.data);
    if (!validation.ok) {
      /* Returned as a typed result, not thrown: the client renders a message. */
      return {
        ok: false,
        kind: validation.kind,
        message: FETCH_PR_MESSAGES[validation.kind],
      };
    }

    const { ref } = validation;
    const repoFullName = `${ref.owner}/${ref.repo}`;
    const installations = await installationsFor(request.auth.uid);

    /*
     * Find the installation that covers this repo.
     *
     * `repos` is the list the user selected at install time, so an exact match
     * is the check. A `"*"` entry means "all repositories" — GitHub's default
     * for an org-wide install — and is honoured rather than treated as a repo
     * literally named "*".
     */
    const match = installations.find(
      (i) => i.repos.includes(repoFullName.toLowerCase()) || i.repos.includes("*")
    );

    if (!match) {
      /*
       * No installation. Before failing, say the useful thing: a PUBLIC repo
       * does not need the App at all.
       *
       * This is the finding from the file header, surfaced to the user instead
       * of making them install an App they do not need. The client shows the
       * install prompt; the message beneath it points at the existing tokenless
       * import.
       */
      return {
        ok: false,
        kind: "app_not_installed",
        message: FETCH_PR_MESSAGES.app_not_installed,
      };
    }

    const appId = GITHUB_APP_ID.value();
    const privateKey = GITHUB_APP_PRIVATE_KEY.value();

    let token: InstallationToken | null;
    try {
      token = await installationTokenFor(appId, privateKey, match.installationId);
    } catch (err) {
      /*
       * A bad key or a clock disagreement lands here. Logged WITHOUT the key,
       * and returned as a generic failure: the user cannot act on "RSA
       * signature failed", and the message would leak internals.
       */
      logger.error("fetchPRData: installation token failed", {
        installationId: match.installationId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        kind: "repo_not_accessible" as FetchPrErrorKind,
        message: FETCH_PR_MESSAGES.repo_not_accessible,
      };
    }
    if (!token) {
      return {
        ok: false,
        kind: "repo_not_accessible",
        message: FETCH_PR_MESSAGES.repo_not_accessible,
      };
    }

    /* The PR itself: title and body become the handoff text. */
    const pr = await ghJson<{ title?: string; body?: string | null }>(
      `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}`,
      token.token
    );
    if (!pr.ok) {
      return mapGithubStatus("pr", pr.status);
    }

    const diff = await ghDiff(ref.owner, ref.repo, ref.number, token.token);
    if (!diff.ok) {
      return mapGithubStatus("diff", diff.status);
    }

    /*
     * Check runs for the PR's head commit.
     *
     * Absent CI is not an error — many repos have none, and a handoff with no
     * test output is a supported input (3.4 made test output optional). So a
     * failure here yields `checkRuns: []` and the diff still comes back.
     */
    let checkRuns: unknown = [];
    const head = await ghJson<{ head?: { sha?: string } }>(
      `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}`,
      token.token
    );
    const sha = head.ok ? head.value.head?.sha : undefined;
    if (sha) {
      const checks = await ghJson<{ check_runs?: unknown[] }>(
        `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/commits/${sha}/check-runs`,
        token.token
      );
      if (checks.ok && Array.isArray(checks.value.check_runs)) {
        checkRuns = checks.value.check_runs;
      }
    }

    const result = assemblePrResult({
      ref,
      diff: diff.value,
      prTitle: pr.value.title ?? "",
      prBody: pr.value.body ?? null,
      checkRuns,
    });

    logger.info("fetchPRData: ok", {
      repo: repoFullName,
      number: ref.number,
      diffBytes: diff.value.length,
      hasChecks: Array.isArray(checkRuns) && checkRuns.length > 0,
    });

    return result;
  }
);

function mapGithubStatus(stage: "pr" | "diff", status: number): FetchPrResult {
  if (status === 404) {
    return { ok: false, kind: "pr_not_found", message: FETCH_PR_MESSAGES.pr_not_found };
  }
  if (status === 403 || status === 429) {
    /*
     * 403 from an installation token is far more often a permission problem
     * than a rate limit — the token has its own 5,000/hr budget and a
     * single fetch will not exhaust it. Reported as access, not as "wait".
     */
    return {
      ok: false,
      kind: "repo_not_accessible",
      message: FETCH_PR_MESSAGES.repo_not_accessible,
    };
  }
  logger.warn("fetchPRData: github error", { stage, status });
  return { ok: false, kind: "github_unavailable", message: FETCH_PR_MESSAGES.github_unavailable };
}

/* ------------------------------------------------------------------ */
/* Installation bookkeeping                                            */
/* ------------------------------------------------------------------ */

/**
 * 4.3.2's `saveGitHubInstallation`.
 *
 * ── THE TRUST PROBLEM ─────────────────────────────────────────────────────
 *
 * This function takes an `installationId` from the client. It cannot verify it
 * — GitHub's redirect carries the id in a URL the client controls, and this
 * callable has no way to prove the caller actually completed the installation.
 *
 * What that means in practice: a user can claim an installation id belonging to
 * someone else's org. The consequence is bounded — `fetchPRData` would exchange
 * a token for THAT installation, and the caller could then read repos they were
 * never granted. That is a real hole and it cannot be closed here.
 *
 * The honest fix is a server-side OAuth-style handshake: the client sends the
 * `setup_action`, the function calls `GET /app/installations/{id}` with the app
 * JWT and checks the installation's `account` against the user's linked GitHub
 * identity. That requires the user to have a verified GitHub identity on file,
 * which is a Phase 5 account-linking feature. **Until then this endpoint is
 * documented as trusted-client and must not ship to production without that
 * check.**
 *
 * Recorded in `docs/38` §5 rather than silently accepted, because "we store
 * whatever the client says" is exactly the kind of sentence that reads fine in
 * a demo and is indefensible in a review.
 */
export const saveGitHubInstallation = onCall(
  {
    region: "us-central1",
    secrets: [GITHUB_APP_PRIVATE_KEY, GITHUB_APP_ID],
    timeoutSeconds: 30,
  },
  async (request) => {
    if (!request.auth?.uid) {
      throw new HttpsError("unauthenticated", FETCH_PR_MESSAGES.unauthenticated);
    }
    const data = request.data as { installationId?: unknown };
    if (typeof data?.installationId !== "number" || !Number.isInteger(data.installationId)) {
      throw new HttpsError("invalid-argument", "installationId must be an integer");
    }

    /*
     * Ask GitHub what this installation actually is.
     *
     * This does not prove the caller OWNS it (see the note above), but it does
     * prove it EXISTS and gives us the real repo list, which is far better than
     * trusting a client-supplied `repos` array — a client that could name its
     * own repos could name any repo on GitHub.
     */
    const jwt = signAppJwt(GITHUB_APP_ID.value(), GITHUB_APP_PRIVATE_KEY.value());
    const response = await fetch(`${GITHUB_API}/app/installations/${data.installationId}`, {
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
      },
    });
    if (!response.ok) {
      throw new HttpsError("not-found", "That installation does not exist.");
    }
    const installation = (await response.json()) as {
      account?: { login?: string };
      repository_selection?: string;
    };

    /* Ask for the repo list the install actually covers. */
    const reposResponse = await fetch(`${GITHUB_API}/installation/repositories?per_page=100`, {
      headers: {
        Authorization: `Bearer ${
          (
            await installationTokenFor(
              GITHUB_APP_ID.value(),
              GITHUB_APP_PRIVATE_KEY.value(),
              data.installationId
            )
          )?.token ?? ""
        }`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
      },
    });
    let repos: string[] = ["*"];
    if (reposResponse.ok) {
      const body = (await reposResponse.json()) as {
        repositories?: { full_name?: string }[];
      };
      const names = (body.repositories ?? [])
        .map((r) => r.full_name?.toLowerCase())
        .filter((n): n is string => typeof n === "string" && n.length > 0);
      /*
       * `"all"` selection means every repo, including ones added later — which
       * a fixed list would miss. Recorded as the wildcard the fetch reader
       * understands.
       */
      repos = installation.repository_selection === "all" || names.length >= 100 ? ["*"] : names;
    }

    const db = getFirestore();
    const ref = db.collection("githubInstallations").doc(request.auth.uid);
    const snap = await ref.get();
    const existing: GithubInstallation[] = Array.isArray(snap.data()?.installations)
      ? (snap.data()?.installations as GithubInstallation[])
      : [];

    const next = existing.filter((i) => i.installationId !== data.installationId);
    next.push({
      installationId: data.installationId,
      installedAt: new Date().toISOString(),
      repos,
    });

    await ref.set({ installations: next, updatedAt: new Date().toISOString() }, { merge: true });

    logger.info("saveGitHubInstallation: stored", {
      uid: request.auth.uid,
      installationId: data.installationId,
      account: installation.account?.login ?? "unknown",
      repoCount: repos.length,
    });

    return { ok: true as const, repos };
  }
);
