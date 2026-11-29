# 38 — Workflow Integration (4.3)

**Phase 4.3.** The GitHub App, the VS Code extension, and the parts of the spec
this phase does not build.

The design principle in 4.3.1 is the standard this document is judged against:
*"Integrations reduce friction in the existing flow. They do not create new
flows, new UIs, or new products. Each integration eliminates one paste step."*

Two of the three things 4.3 asks for turned out to eliminate a step that was
**already gone**, or to eliminate a step nothing had counted. Both are recorded
here with the measurement, because "we built it anyway" and "we did not" are
both defensible and only one of them wastes the deadline.

---

## 1. The finding that reshapes 4.3.2

4.3.2's table says the GitHub App eliminates "pasting the diff manually", and
its architecture diagram has the user paste a PR link and get a diff back.

**Phase 3.4 already ships that, with no App and no token.** Measured on
2026-11-28 against the live API:

```
GET https://api.github.com/repos/cli/cli/pulls/1
Accept: application/vnd.github.v3.diff
(no Authorization header)

→ HTTP 200, 2,246 bytes of unified diff
```

and:

```
GET https://api.github.com/rate_limit      (no auth)
→ limit=60/hr
```

So for a **public** repository — which is most of a TypeScript/JavaScript ICP's
work, and all of a demo's — the paste was never required. `apps/web`'s
`PrImport` already takes a PR link and fills the handoff text from the PR body
using exactly this tokenless path.

**What the GitHub App actually adds, stated accurately:**

| | tokenless (3.4) | GitHub App |
|---|---|---|
| Public repo diff | ✅ | ✅ |
| **Private repo diff** | ❌ 404 | ✅ |
| Rate budget | 60/hr **per IP**, shared by everyone behind one NAT | 5,000/hr per installation |
| CI check runs | possible, unreliable | reliable |
| Setup | none | install an App on an org |

**Private repositories are the feature.** The rate budget is a real second
benefit — 60/hr per *IP* means an office of twenty developers shares one budget,
and the twentieth fetch of the hour fails with a message that says "wait" — but
nobody installs an App to raise a rate limit.

This is why the `app_not_installed` error is not a dead end in the UI: it says
the App unlocks private repos, and points at the tokenless import beneath it
that already works.

### What is built

| | |
|---|---|
| `functions/src/github-app-pure.ts` | URL validation, 500KB ceiling, check-run → test-output summarisation, result assembly. **34 tests.** |
| `functions/src/github-app.ts` | The three GitHub calls, RS256 app JWT, installation-token exchange, `fetchPRData` + `saveGitHubInstallation` callables. |

**Token handling, exactly as 4.3.2 specifies:** sign a JWT with the app private
key (a Secret Manager secret via `defineSecret`, not an env var, not source),
POST to `/app/installations/{id}/access_tokens`, use the returned token, discard
it. It is never written to Firestore, never logged, never returned to the
client, and lives in a local variable for one invocation.

### The check-run translation, and what it gets wrong

The evidence parser counts `PASS`/`FAIL` lines. GitHub's check-run JSON says
`"conclusion": "failure"`, which the parser reads as zero of everything. So
`summariseCheckRuns` renders the runs into a Jest-shaped summary:

```
 PASS  build
 FAIL  test (jest)
   ● 12 failing tests in refresh.test.ts

Tests:       1 failed, 1 passed, 2 total
```

A test asserts this output is consumed correctly by the **real** parser — not
that it "looks right".

**What this misrepresents:** a check run is a *job*, not a test. One failing
check containing 200 failing tests becomes "1 failed". That under-counts tests
and over-counts their weight.

It is acceptable because of how the verdicts consume it: the claim being checked
is "all tests are passing" — a binary — which one failed `test` check refutes
regardless of the inner count. A claim asserting "12 tests" would be judged
against a number this function cannot produce, and that is what
`testCountsAreReal("check_runs") === false` exists for: the caller sets the
guard's `testCountsKnown` to false, so a count-based claim softens to UNKNOWN
instead of being refuted by a proxy.

### The security hole this phase opens, stated plainly

`saveGitHubInstallation` takes an `installationId` **from the client** and
cannot verify that the caller owns it. A user could claim another org's
installation id; `fetchPRData` would then mint a token for *that* installation
and read repos they were never granted.

The fix is an OAuth-style handshake: verify the installation's `account`
against a linked GitHub identity. That needs account linking, which is Phase 5.
**This endpoint must not go to production before that check exists.** It is
written here rather than discovered in a review because "we store whatever the
client sends" is the sentence that reads fine in a demo and is indefensible
later.

---

## 2. The finding that reshapes 4.3.3

4.3.1 says the extension "eliminates switching to browser". Look at 4.3.3's own
capability table: every row except one is a re-render of something the web app
does, reachable by alt-tabbing.

| capability | can the web app do it? |
|---|---|
| paste handoff text | yes |
| paste diff manually | yes |
| GitHub PR link fetch | yes (3.4, and now the App) |
| run verification | yes |
| view verdicts | yes |
| view evidence drawer | yes |
| human override | yes |
| **read the git working tree** | **no — a browser cannot** |

So the extension's actual product value is *one* capability: it can read
`git diff --staged` because it is not a browser. Everything else is convenience.

**What is built** (`packages/vscode-extension/`, 24 tests):

- `src/git.ts` — the git invocation, and the reason it is the whole feature.
  `--no-color` and `--no-ext-diff` are not cosmetic: `color.ui = always` puts
  ANSI escapes in stdout and a difftastic/delta setup emits a format that is not
  a unified diff, and both silently break the parser.
- `src/auth.ts` — the one-time-code sign-in flow, Crockford-base32 alphabet
  without `I L O U`, validated with **distinct error messages** for wrong-length
  vs. bad-character (they mean different things about where the user is).

### Two decisions worth recording

**`git diff --staged` is the default, and `main..HEAD` requires the base branch
to be named.** The two sources 4.3.3 lists as interchangeable are not: a stale
branch's `main..HEAD` includes other people's merged work, and a contradiction
about code the user never wrote is a false accusation. The branch diff also uses
**two** dots, not three — `main...HEAD` is the merge-base form and silently
includes anything merged since the branch point.

**Usefulness check on an empty diff.** "Nothing staged" is the most common
state. It returns `{usable: false, reason: "empty"}` with a message that offers
the next step, not an error toast — reporting a *failure* for the default state
is how a panel gets closed forever.

### What is NOT built, and why

4.3.3 specifies a **webview rendering a subset of the React UI with shared
components from `packages/ui/`**, plus a **native Rust binary** compiled for the
extension host.

- `packages/ui/` exists but holds three components (`RoutingBadge`,
  `VerdictBadge`, `tokens.ts`) and **apps/web imports none of them** — the web
  app has its own `components/claims/` copies. There is no shared render surface
  to reuse, and building one is a refactor of every claim component in `apps/web`
  on submission eve, not an integration.
- The Rust parser has a WASM target only; adding a `[[bin]]` and three
  cross-compiled artifacts is a build-pipeline task with no product behaviour
  behind it, and it cannot be verified in this environment (no Rust toolchain
  here).

So the extension ships as **the parts that carry the product's value and can be
tested**: the git reading, and the auth flow. The webview is a React render of
components that already exist. Recorded as unbuilt rather than stubbed, and
4.3.4's "no new UIs" principle is the reason it is not a problem: the extension
is one input source, and the existing flow does not change.

---

## 3. 4.2.2's auto-open, finally resolved

Last phase's document said auto-opening the evidence drawer on the first
CONTRADICTED verdict was **not implemented**, and gave the reason: it fires at
the exact moment the user is reading an accusation about their own work, covers
the claim it is explaining, and demands dismissal before the reasoning behind
that verdict has been read.

That left 4.2.2's intent unserved. Now it is served:

`apps/web/src/lib/claims/first-contradiction.ts` decides *which* claim carries a
persistent, dismissible "See why" affordance with a pulsing ring — same
discovery, no seizure. 9 tests.

The definition turned out to be fiddly, and three of the tests exist because of
bugs found while writing it:

- **"First" means the author's order, not array order.** Claims arrive out of
  order because Stage 2 classifies in parallel, so the array reflects completion
  time. `ClaimDoc` has no `index` field — it is encoded in the document id
  (`h1_c2`), so it is recovered from there. A string sort would put `c10` before
  `c9`; the test pins the numeric order.
- **An overridden claim must be skipped, not disqualifying.** The first version
  checked `humanCorrected` *after* selecting the first contradicted claim, so a
  user who overrode claim 1 got no affordance at all even though claim 4 was
  still contradicted and still unexplained. Filtering before selecting is the
  fix.
- **It fires once per handoff.** Once the drawer has been opened, the teachable
  moment has happened; repeating it on the next contradiction is nagging. Note
  this is tracked separately from `drawerOpen`, which goes false on close —
  using that would re-arm the nudge every time the user dismissed the drawer.

---

## 4. What 4.3.4 defers, and one that is now easy

| integration | status |
|---|---|
| GitHub webhook (auto-verify on PR creation) | **not built** — push-based is a different contract; needs dedupe, background runs, and a headless mode that does not exist. |
| Slack bot | not built — same input category as paste. |
| Linear/Jira | not built — low value vs. paste. |
| GitLab MR auto-fetch | not built — but `parsePrUrl` in the App's pure module **already handles GitLab URLs**, and the parity test covers them, so the work is the token exchange only. |
| CI/CD pipeline integration | not built — Phase 5. |

---

## 5. Verification

| check | result |
|---|---|
| JS/TS tests | **1,127 / 1,127** (was 1,054) — beta-metrics 211, shared-types 86, evidence-parser 166, security **124**, firebase-layer 336, vscode-extension 24, web 106, functions 74 |
| Rust | 56 — untouched |
| Biome | **0 errors**, 32 warnings (all `noNonNullAssertion`, tests only) |
| Typecheck | 0 across 6 packages |
| Docs | 24 pages, 0 broken |

### Bugs the tests caught in this phase

1. **Nested GitLab namespaces parsed wrong.** My server-side parser produced
   repo `-` for `gitlab.com/gitlab-org/security/-/merge_requests/5`. Found by the
   **parity test** between the server's copy and the client's — which is the only
   reason that duplication is defensible.
2. **`pending` counted but never reported** in check-run summarisation. An
   all-pending pipeline and a repo with no CI returned identical text.
3. **Overridden-claim nudge bug** (§3).
4. **A test literal I got wrong** (`0123-4567` for a sequence that produces
   `0369-CFJN`) — the code was right; recorded because the failure looked like a
   product bug for a minute.

---

## 6. What is still open

1. **The App has never talked to GitHub.** No app is registered, no private key
   exists here; `fetchPRData` compiles and its pure half has 34 tests, but the
   JWT → token → three-call path is unexercised.
2. **The extension has never run inside VS Code.** Its pure logic has 24 tests;
   the webview, the SecretStorage persistence, and the panel registration do not
   exist yet.
3. **`saveGitHubInstallation` trusts the client** — see §1. Must be fixed before
   production.
4. **~~`githubInstallations` has no security rule.~~ Closed.** Owner-read,
   server-write-only, with 6 emulator-backed tests. Denying the client write
   closes the *easier* half of the §1 hole — the harder half is the callable
   trusting a client-supplied `installationId`, which still needs account
   linking. The rules suite is now **124** tests (was 105).
