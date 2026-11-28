# 34 — Multi-format evidence: coverage shipped, two importers did not

> 3.5. Three parts. One is a real capability and shipped. Two need a credential
> that cannot live in a browser, and the difference between them and 3.4's
> GitHub/GitLab import is the whole story.

---

## 1. What shipped, and what did not

| Part | Status | Why |
|---|---|---|
| 3.5.3 Coverage (Istanbul/NYC) | **shipped** | needs no token, no network |
| 3.5.1 GitHub Actions logs | **not built** | logs are `403` unauthenticated — verified |
| 3.5.2 CircleCI artifacts | **not built** | user token; same wall as Linear |

The order matters. Coverage is the one that adds a third evidence layer, and it
is also the one that needs nothing from anybody — the report is a file the user
already has. The two importers are conveniences over data the user can paste
today.

---

## 2. The spec was right about Actions, and wrong about what it costs

3.4 taught me to check the spec's auth claims. 3.4's GitLab claim was false. This
one is true:

```
GET /repos/{o}/{r}/actions/runs/{id}        → 200   (listing is public)
GET /repos/{o}/{r}/actions/runs/{id}/logs   → 403   (logs are not)
GET /repos/{o}/{r}/actions/jobs/{id}/logs   → 403
…/logs with a bogus Bearer token            → 401
```

So logs genuinely require a credential. The spec's answer is a Cloud Function
holding a token, and I did not build it. The reasons are specific:

### 2.1 The secret infrastructure exists; the credential story does not

An earlier version of docs/33 claimed there was no `defineSecret` wiring. **That
was wrong** — `functions/src/index.ts:40` declares
`defineSecret("DISCORD_WEBHOOK_URL")` and line 346 attaches it to
`onFeedbackCreated`. The mechanism is proven.

What differs is the blast radius. `DISCORD_WEBHOOK_URL` is a capability scoped to
one channel we own. A GitHub token with `actions:read` on an App installation
reads every repository the installation covers. Same mechanism, entirely
different consequence, and the second needs a review that has not happened.

### 2.2 The ZIP is not the hard part

The spec frames the ZIP as *the* complication and proposes a Cloud Function to
avoid a "large client-side ZIP library". That is backwards in emphasis: a ZIP
reader is a solved problem (fflate is ~8 kB) and `register-actions-routes` is
not. The archive is the easy half of a design whose hard half is the credential.

### 2.3 "5,000/hour per installation, not the user's personal token" is the wrong sell

The spec presents the shared quota as the safe choice. It is the opposite for
availability: **one token serves every user**, so one user in a retry loop
exhausts the ceiling for everybody, and the failure is invisible to everyone
except the people it breaks. That is the same class of problem as 3.4's per-IP
cache, but strictly worse — there is one bucket and no natural partitioning.

A correct design partitions per user, which means a user credential, which is the
thing §2.1 says needs review.

### 2.4 What is shipped instead

`parseActionsRunUrl`, `actionsLogUrlFor`, and — most importantly — an honest flag:

```ts
export const canFetchActionsLogs = false;
```

The UI reads the reason from one place (`ACTIONS_LOG_UNAVAILABLE_REASON`) rather
than hard-coding either a mystery or a lie. `looksLikeActionsLog()` recognises
pasted Actions output, so a user who pastes their log gets confirmation that they
have already done the thing the disabled button would have done.

---

## 3. CircleCI: the same wall, with a worse profile

The spec stores the user's CircleCI token in `users/{uid}/integrations/circleci`
and transmits it "only via authenticated HTTPS callable function, never in
browser storage."

That is already a contradiction. **If the client transmits the token to the
function, the token is in the client.** Firestore storage does not change that —
the browser reads it, holds it in memory, and sends it. The spec's own security
sentence describes a property it does not have.

Making it true requires the token to never reach the client at all, which means
the OAuth exchange happens server-side and the client holds only a reference —
i.e. the Linear problem from docs/33 §4, again.

Not built. `IMPORT_METHODS` has no `circleci` value for the same reason `linear`
emits nothing: the vocabulary is the contract, the emitter is the implementation,
and shipping a value nothing can produce would be a lie in a type.

---

## 4. Coverage (3.5.3) — what it does, and the one line it will not cross

`packages/evidence-parser/src/coverage.rs`, ~300 lines with tests.

### 4.1 The intersection is the feature

A repository at 94% overall says nothing about the file this handoff is about.
So the parser takes the report **and the diff's file list** and reports:

- overall line coverage (the headline);
- coverage for files the diff touched — the intersection;
- touched files below 80%, worst first;
- branch coverage per touched file.

Path matching is suffix-based in both directions with a `/` boundary check,
because a monorepo's report says `packages/web/src/a.ts` while the diff, run from
inside that package, says `src/a.ts` — and the reverse happens just as often.
Requiring equal strings would empty the intersection for a reason that has
nothing to do with coverage, and an empty intersection looks exactly like a real
finding. The boundary check is what stops `src/auth.ts` matching
`src/not-auth.ts`, which a bare `ends_with` accepts happily.

### 4.2 Branch coverage, because lines lie about the thing people claim

`refresh.ts` at 56% lines and 25% branches. A handoff claiming "refresh token
rotation is implemented **and tested**" is about the untaken branch as often as
the unexecuted line: `if (token.expired) { rotate() }` counts as covered the
moment the line runs, whether `expired` was ever true. The expiry path is
frequently the exact claim.

The first draft parsed `branches` and never used it — the compiler's dead-code
warning caught it. Surfacing it was the right response, not silencing the warning.

### 4.3 The rule: coverage can never be decisive

Every atom this module mints is `decisive: false`, and a Rust test asserts it over
a report that produces **every** atom kind the module can make, so a future atom
cannot skip the rule by being new.

The reason is asymmetric and worth stating precisely:

- **100% coverage does not confirm anything.** `it("rotates", () => { rotate() })`
  is fully covered and asserts nothing. Coverage counts execution, not assertions.
- **Low coverage refutes a coverage claim** ("94% coverage" vs a report saying
  56% on the file in question) — but it does not refute a *behaviour* claim,
  because the untested 44% might be error branches the handoff never mentioned.

So coverage atoms are never decisive in either direction. A `coverage_gap` gives
the juror something concrete to reason with when a handoff claims a module is
tested; it never settles the claim alone. `decisive: true` is not reachable by any
code path in the module.

The schema cannot enforce this (it is a plain boolean depending on `kind`), so the
guard lives at the mint site plus a contract test in
`packages/firebase-layer/tests/coverage-contract.test.ts` that documents why the
schema is silent.

### 4.4 A gap is not a failing test

`coverage_gap` is its own kind, deliberately not folded into `test_failed`. The
tests passed; 44% of a file never ran. Collapsing the two would inflate failure
counts and make the "all tests pass" check disagree with the user's own CI —
the one thing this product cannot afford to get wrong. There is a Rust test named
`a_gap_is_not_a_failing_test` for exactly that.

### 4.5 Unmeasurable is not zero

A file of pure type declarations has 0 countable lines. Reporting 0% would flag
every `types.ts` in every repository as a gap, and a flag that fires on everything
is a flag nobody trusts. `linePct` is `null` in that case, and null is excluded
from the gap list.

### 4.6 Pasting the wrong file gets an explanation

`coverage-summary.json` (what we parse) and `coverage-final.json` (a different
Istanbul format: statement maps rather than summaries) are both called "the
coverage report" by their tooling. A user who pastes the second gets
`coverage_file_unreadable: <path>` rather than an empty panel — because an empty
panel looks exactly like "0% coverage", which would be a false accusation against
the user's project.

### 4.7 The panel says what it cannot do

The coverage panel in the evidence drawer carries a sentence, in the panel, not
in a tooltip:

> Coverage counts lines that *executed*. It does not show that anything was
> asserted about them, so a high number is not proof a behaviour works — and a
> low one is not proof it is broken.

A user who learns "80% means this file needs tests" without learning "100% does
not mean it has them" will over-trust the number. This product's whole claim is
that it does not overstate what evidence settles; a number in the UI that invites
over-trust is a product bug even when the parsing is perfect.

### 4.8 The docs conflict this resolved

Before 3.5 the repo told users, in `docs-site/using/handoff-text.md`:

> A coverage number in your handoff is **not checkable by Proofline today**…
> a claim like "94% coverage" will come back UNSUPPORTED even if it is perfectly true.

That is now false when a report is provided, and still true when it is not. Both
halves are stated on the page. `docs/27`'s demo table gained a row: the same claim,
with a report, contradicts.

---

## 5. One more thing that was wrong, and I am recording it

Writing `CoveragePanel`, I passed `data-testid="coverage-panel"` to the file's
internal `Section` component. It compiled. It rendered. **The attribute never
reached the DOM**, because React drops props a component does not destructure.

A test selecting `[data-testid="coverage-panel"]` would have found nothing and
failed with a confusing "element not found"; worse, a test written to assert
absence would have passed for the wrong reason. `Section` now takes an explicit
`testId` prop, and the comment on it says why the prop must be declared rather
than spread.

This is the second time in two features that a plausible-looking line did nothing
(the first was a `python3 str.replace` against a non-existent anchor in 3.3.5).
The lesson is the same both times: verify the effect, not the edit.

---

## 6. Tests

| Package | Before 3.5 | After |
|---|---|---|
| evidence-parser (Rust) | 39 | **56** (+17) |
| firebase-layer | 311 | 327 (+16) |
| others | 451 | 451 |
| **JS/TS total** | **857** | **873** |

Plus 17 Rust tests covering: the intersection, path matching in both directions,
the boundary check, unmeasurable-not-zero, garbage numbers, the wrong-format
report, branch survival, atom uniqueness, and `no_coverage_atom_is_ever_decisive`.

Gate: biome 210 files, typecheck 0, build 0, `docs:check` 24 pages 0 broken,
`test:docs` 5.

---

## 7. What a reviewer should check first

1. **`no_coverage_atom_is_ever_decisive`** in `coverage.rs` — the single most
   important test in 3.5. Read the comment above it.
2. **`paths_match`** — the boundary check is the difference between a finding and
   a false positive.
3. **`a_gap_is_not_a_failing_test`** — the taxonomy decision that keeps the
   product's central distinction intact.
4. **`ACTIONS_LOG_UNAVAILABLE_REASON`** — the shipped alternative to a feature I
   did not build, and the reason it is a string rather than a disabled button.
