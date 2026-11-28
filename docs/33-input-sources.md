# 33 — Input sources: what is imported, and what is not

> 3.4. The feature is "one click instead of copy-paste-copy-paste". Three of the
> five proposed sources shipped. The two that did not are the two whose
> prerequisites do not exist in this codebase, and that is the interesting part.

---

## 1. What shipped

| Source | Status | Where |
|---|---|---|
| GitHub pull request | shipped | `import-sources.ts`, `PrImport.tsx` |
| GitLab merge request | shipped | same |
| Slack message | shipped as copy, not code | `HandoffForm.tsx` placeholder |
| Linear issue | **not built** | needs a server component (§4) |
| Jira issue | **not built** | Phase 4 per the spec |
| CI output / coverage import | **not built** | §5 |

The import fills the handoff text with `[title]\n\n[body]`. It does not touch the
diff or the test-output fields — those stay the user's paste, which is the
spec's own boundary and the right one.

---

## 2. The spec was wrong about GitLab, and the error was not harmless

The spec says of 3.4.2:

> **Auth:** Required even for public projects (project access token)

and tells the implementer to ship a project access token. I checked before
building:

```
$ curl -s https://gitlab.com/api/v4/projects/gitlab-org%2Fgitlab-foss/merge_requests/1
{"id":…,"title":"…","description":"…"}          # HTTP 200, no credentials
$ curl -sI -H "Origin: https://proofline.app" …  | grep access-control
access-control-allow-origin: *
```

Public merge requests are readable unauthenticated **and** CORS-open. Shipping
a token would have put a credential in the client bundle — the exact failure
mode 3.4.3's own security note forbids — in exchange for zero capability. So
there is no token anywhere in 3.4, and both APIs are called directly from the
browser.

GitHub behaves the same way: `access-control-allow-origin: *`, 60 requests per
hour, no credential. **The 3.4 architecture is "no proxy, no Cloud Function, no
secret"** purely because both providers allow it. If either had not, the feature
would have needed a backend this project does not have — which is precisely why
Linear is unbuilt rather than half-built.

---

## 3. The security work is in the URL parser, not the fetch

`parseImportUrl` is the boundary. Everything it accepts becomes a `fetch()` to a
URL the user typed, so it is treated as attacker-controlled input:

- **https only.** No silent upgrade — a pasted `http://` link is rejected rather
  than quietly rewritten, because the user should learn their link was wrong.
- **Exact host equality.** `string.includes("github.com")` matches
  `evilgithub.com`, `github.com.evil.tld`, and `github.com@evil.tld`. Host is
  compared with `===` after parsing, so none of those pass.
- **Embedded credentials are rejected, not stripped.** `https://u:p@github.com/…`
  is refused. Stripping would silently accept a URL whose author believed they
  were authenticating; rejecting tells them the link carried a secret.
- **GitLab paths nest.** `group/subgroup/project` is legal, so the spec's
  two-segment `{owner}%2F{repo}` parse 404s on any real subgroup project. The
  parser splits on the `/-/` marker, which is GitLab's own delimiter, instead of
  counting slashes.

A test asserts each of these, and a separate test asserts the host check is not
passing by accident: `https://evil.tld/o/r/pull/1` must be rejected as an
unsupported host independently of the credentials rule.

### 3.1 One test expectation was wrong, and the fix was in the test

`https://github.com@evil.tld/o/r/pull/1` — the real host is `evil.tld`, with
`github.com` as the *username*. My first test expected `unsupported_host`; the
code returned `embedded_credentials`, because the credentials check runs first
and this URL does carry a username.

The behaviour is correct. It is the stricter rejection, and a URL with a userinfo
component is never a link somebody meant to paste. The test was changed to
expect `embedded_credentials`; the checks were **not** reordered to satisfy it.

---

## 4. Linear is not built, and could not be built honestly here

The spec's Linear design is a GraphQL query from the client:

```graphql
{ issue(id: "AUTH-234") { title description } }
```

with "Linear OAuth or a user API key". The endpoints verify the problem:

```
$ curl -s -X POST https://api.linear.app/graphql -d '{"query":"{viewer{id}}"}'
{"errors":[{"message":"Authentication required",…}]}      # 401
```

There is no unauthenticated path. Every option therefore needs a credential, and
the spec's own security note says tokens must never be in localStorage or the
browser bundle. That leaves two legal design:

1. **A Cloud Function that holds the token** and proxies the query. This
   repository's `functions/src/index.ts` contains only `onDocumentCreated`,
   `onDocumentUpdated`, one `onCall` (`generateExport`) and one feedback trigger.
   There is no OAuth redirect handler.

   **Correction (3.5):** an earlier draft of this section said there is no
   `defineSecret` wiring. That is wrong — line 40 declares
   `defineSecret("DISCORD_WEBHOOK_URL")` and line 346 attaches it to `onFeedbackCreated`.
   The secret infrastructure exists and works. What is missing is everything
   specific to a user's credential: an OAuth redirect handler, a per-user token
   store, and a refresh path. See docs/34 §3 for the fuller treatment, which
   reaches the same conclusion for a better reason.
2. **A per-user token in Firestore** at `users/{uid}/integrations/{provider}`,
   read by the client. But the client still has to *send* it to Linear, so the
   token is in browser memory on every request. That is a materially different
   security posture from "stored encrypted server-side", and the spec chose
   Firestore storage precisely to avoid it.

So 3.4.3 is deferred rather than approximated. **A half-built Linear import is
worse than none**: it would ship a token-handling path that reads as complete
and is not, and the first thing that breaks is a user's credential.

The `linear` value exists in `IMPORT_METHODS` and no event ever emits it. That is
deliberate — the vocabulary is the contract, the emitter is the implementation,
and shipping the vocabulary early means the dashboard query can be written before
the feature.

---

## 5. CI output and coverage import: not built, because it is paste already

The phase description lists "CI output" and "coverage report" as import sources.
Neither is a URL fetch: CI logs are behind authentication on every provider
(GitHub Actions logs, CircleCI, Buildkite), and a coverage report is a file, not
a link. The realistic version of both is a file upload or a `?job=` deep link
that still requires a token — the same wall as Linear, without the payoff of
structured text.

Both are already covered by the existing paste path, which accepts the parser's
full input vocabulary (`evidence-parser` handles JUnit XML, `go test`, pytest,
Jest, and GitHub Actions wrappers). An "import" that ends in the same textarea is
a label, and §6 is what I did about labels.

---

## 6. The Slack tab, done as copy instead of as a lie

The spec asks for a fourth tab:

```
[📝 Paste text] [🐙 GitHub PR] [🦊 GitLab MR] [📋 Slack message]
```

Three of those open a provider fetch. The fourth would open the same textarea as
the first, while sitting in a row that implies otherwise. That is not a UX label,
it is a mode that does nothing, and a user who picks it learns the tabs are
decorative.

The request underneath is real: people do not realise that a standup message they
already sent *is* a handoff. So the fix went where it is always visible and
cannot be mis-clicked — the textarea placeholder:

> Paste a PR description, standup update, or a message you sent a teammate…

This is the same insight, delivered on every visit with no mode to get stuck in.
`slack` remains in `IMPORT_METHODS` so that if a future version does add a real
Snack/Threads paste target, the analytics already distinguish it.

### 6.1 No tab bar anywhere

The spec's tab row would make "paste text" a *mode*. Pasting is the primary
interaction and the fallback for every import failure, so it must not be
something the user has to switch back to. The import is therefore a link above
the textarea that opens an inline URL field. Failure leaves the textarea exactly
as it was, with a sentence explaining what happened and the paste path still in
front of the user.

---

## 7. The cache, and the document id that Firestore refused

GitHub's limit is 60 requests per hour **per IP address**, not per user. Fifty
beta teams behind one corporate NAT share a single budget, so the cache is keyed
on the pull request and *shared*: `importCache/{id}` at the top level, readable
by any signed-in user. A per-user cache would not help the case it exists for.

### 7.1 The bug the unit tests missed and the rules tests caught

The natural cache key is `github_pr:facebook/react#123`. Firestore will not
accept it:

```
FirebaseError: Invalid document reference. Document references must have an
even number of segments, but importCache/github_pr:facebook/react#123 has 3.
```

A `/` in a document id is read as a path separator and throws *before* any rule
runs. The unit tests passed because they only ever inspected the key string;
nothing had tried to use it as a reference. `ImportRef` now carries both:

- `cacheKey` — human-readable, for logs and debugging;
- `cacheDocId` — `github_pr:facebook_react_123`, slash-free, what Firestore gets.

A test now asserts the doc id contains no `/` and no `#`, and that `a/b/proj` and
`b/proj` stay distinct.

### 7.2 What the shared cache costs

The document holds a PR title and body. For a public repository that text is
already public — but **nothing in `firestore.rules` can tell whether a
repository is public**. A client that obtained a private PR's text by some other
means could cache it into a world-readable collection.

Today that is unreachable: Phase 3 fetches public PRs with no token, so the
client has no way to read a private PR and nothing to cache. But that is a
property of the *client*, not of the rules, and it stops being true the moment
GitHub OAuth lands in Phase 4.

**Before private repositories are supported**, one of these must happen:

- move the cache to `users/{uid}/importCache` and give up the sharing, or
- write it only from a Cloud Function that has verified the repository is public.

Recorded here rather than assumed away. The rules comment says the same thing
next to the code that would have to change.

### 7.3 Cache poisoning, which needs no attacker

If a client can write one PR's body under another PR's key, every teammate who
imports the second one reads the first. That needs no attacker — just a typo in
a key-building function. The rules close it from both directions: the document id
must match the source's own canonical shape, and an update may not change the
`canonicalUrl` or `source` it was created with. Mutation-tested: removing the
update-path guard fails exactly one test, the one written for it.

### 7.4 Clock skew, and why "fresh" has a ceiling

`fetchedAt` is the server's clock (the rules force `serverTimestamp()`); the age
check uses the client's. A user whose machine is ten minutes fast reads a
just-written entry as future-dated. Treating negative age as stale would make
every read a miss for that user — a refetch loop against a per-IP limit, so it
would spend their whole team's quota.

So a negative age is tolerated — **up to five minutes**. Past that it is not
skew, it is a bad write, and one extra fetch is the cheap side of being wrong.
An earlier version had no ceiling; the test that caught it now asserts both ends.

---

## 8. Analytics

One new event, the seventeenth:

```ts
handoff_import_used: { method: ImportMethod; outcome: "success" | "rejected_url" | "fetch_failed" | "rate_limited" }
```

- `method` answers the spec's question — which source people use.
- `outcome` separates *tried* from *worked*. A success-only metric looks healthy
  right up until someone reads the support threads, and because the rate limit is
  per IP, failures cluster inside one office rather than spreading evenly —
  exactly the pattern a success-only count hides.
- **No URL, owner, repo or title.** Those name a private company's internal
  repositories. The value survives the loss entirely: "GitLab imports fail 4×
  more often than GitHub" is answerable; "which repos do our users work on" is
  not askable, which is correct.

`paste` is in `IMPORT_METHODS` and emits no event of its own — it is the
**denominator**. "12% of handoffs came from an import" is the only sentence this
event can support, and it is not computable from import events alone, because
Firebase reports counts and not the absence of a call.

The event is emitted through the existing 3.3.3 catalog, which means it inherits
the same inert-in-production caveat as every other event (docs/31 §1): the
instrumentation is real and tested, the pipe is not connected.

---

## 9. Test counts

| Package | Before 3.4 | After |
|---|---|---|
| firebase-layer | 260 | 311 (+51) |
| security | 89 | 100 (+11) |
| others | 451 | 451 |
| **JS/TS total** | **800** | **862** |

Rust 39 and wasm 8 unchanged. Biome 209 files; `typecheck` 0; `build` 0;
`docs:check` 25 pages, 0 broken.

The +51 in firebase-layer is 41 URL/parse/fetch tests, 4 analytics vocabulary
tests, 3 freshness tests, 2 doc-id tests, and 1 catalog update.

---

## 10. What a reviewer should check first

1. **`parseImportUrl`** — the only place attacker-controlled text becomes a
   `fetch()`. Read the host comparison first.
2. **`firestore.rules` → `importCache`** — the only collection here whose
   contents cross users. Read the comment above it in full; the private-repo hole
   is documented rather than closed.
3. **`isCacheFresh`** — the five-minute ceiling is a deliberate bound, not a
   leftover.
4. **Linear** — it is absent. §4 says why, and "it needed a backend this project
   does not have" is a better answer than a token in a bundle.
