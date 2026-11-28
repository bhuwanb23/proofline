# docs-site/

Source for the Proofline documentation site (deviation from spec 3.2.4: **Markdown
in-repo instead of Notion**).

## Why not Notion

The spec offers a subdomain `docs.proofline.dev` or Notion ("faster to build in
Phase 3, migrate in Phase 5"). Markdown in the repo is a third option and the right
one here, for one reason: **every factual claim in these docs is checkable against
the code in the same commit.**

The docs state specific behaviours — seven test formats, 500,000-character diff
cap, 7/30-day staleness thresholds, which claims return UNSUPPORTED, the measured
accuracy numbers. In Notion they would drift from the code with nothing to detect
it. In the repo, a change to `MAX_DIFF_CHARS` and a change to
`using/diff.md` land in the same diff, and a reviewer sees one without the other.

The second reason is smaller but real: the spec's own most-important page — [What
Makes a Good Handoff](writing-good-handoffs.md) — is user-facing argument, and it
is the kind of page that gets edited by whoever changed the extraction prompt.

## Structure

```
index.md                      the tree, and the honest status
writing-good-handoffs.md      the centrepiece (§3.2.4 "most important")
getting-started/              what / quick-start / first-real-verification
using/                        handoff text, diff, test output, verdicts, drawer, override
concepts/                     on-device, deterministic evidence, accuracy, limits
troubleshooting/              nano, diff, claims, accuracy-low
```

## Preview

```bash
node scripts/build-docs.mjs        # → docs/proofline-docs-preview.html
```

One self-contained HTML file: inline CSS, no external requests, navigation by hash
so it works in a sandboxed iframe with no network. It is the review surface, not
the production site.

## Publishing later

Any static host will render these files; no build step is required for that. The
preview script is for reviewers, not deployers.

## Link checking

```bash
node scripts/build-docs.mjs --check
```

Fails on a broken relative link or an unresolved `#anchor`. Docs rot fastest at
their links, and a dead link in a troubleshooting page is worse than no page.
