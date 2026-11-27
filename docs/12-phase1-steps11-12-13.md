# Phase 1 — Steps 11, 12, 13

**Status:** complete, verified green.
**Scope:** processing & results, evidence drawer & human override, export screen.

| Step | Deliverable | State |
|---|---|---|
| 11 | `ProcessingStatus` stepper, `ClaimCard`, one route transitioning to results | done |
| 12 | `EvidenceDrawer` with the three-section split, override form | done |
| 13 | `ExportScreen` | done |

Gates: **lint 82 files** clean · **typecheck 6/6** · **158 tests** passing ·
build 51.5 kB app shell + 33.6 kB CSS (gzip 6.4 kB).

---

## The bug that mattered most: there was no CSS

The build produced a **0.43 kB stylesheet**. Every `className` in the entire UI
— roughly a thousand Tailwind utilities across fourteen components — resolved to
nothing. The app rendered as unstyled HTML: no colours, no layout, no contrast
on a dark background. Text was effectively unreadable.

Tailwind had never been installed. `styles.css` was a hand-written 29-line
stylesheet from Phase 0, and nothing in the gate list caught it, because a
missing stylesheet is not a type error, not a lint error, and not a test
failure. It was only visible by looking at the output size.

Fixed with Tailwind 4's CSS-first configuration (`@tailwindcss/vite` +
`@theme` + `@source`), since v4 has no `tailwind.config.js`. The stylesheet is
now 33.6 kB and contains the utilities it claims to.

Worth recording as a process lesson: **file size is a test**. A 500-byte CSS
bundle for a styled application is a failing assertion that nobody wrote.

---

## Step 11 — processing and results

### One route, not two

The spec describes `ProcessingScreen` and `ResultsScreen` as separate components
on one route. Implemented as one screen with two *states*, because a route
transition would fire at the most interesting moment in the product — the
instant the first verdict lands.

Claims render as soon as Stage 1 completes, all in the classifying state. Each
badge animates from spinner to verdict as its own promise resolves.

### The stepper

Five canonical steps are **declared** in the component rather than derived from
the run log. If a step is skipped it shows as skipped with a reason; a step that
silently vanishes from the UI is indistinguishable from a bug.

The progress bar appears **only** during model initialization, per spec. That
restraint is right: Chrome reports real download progress for the ~1.5 GB Nano
model, so the bar means something. Faking progress for the other four steps
would make the one honest bar look like decoration too.

### Deviations from the colour table

The spec names `green-100`/`green-800` pairs, which assume a white page. On a
dark surface those invert into unreadable chips. The same semantic mapping is
kept with tinted backgrounds and light text.

Colour is also never the only signal — every badge carries an icon and a word.
Around 1 in 12 men has a colour vision deficiency, and a report where
"supported" and "contradicted" differ only by hue is one some readers cannot use.

### One source badge per card

The spec resolves its own ambiguity: cards show the **extraction** source, not a
second cloud chip for the verdict. Stage 2 is always cloud, so a second
identical chip on every row is noise that trains the eye to ignore the badge
that actually varies.

---

## Step 12 — evidence drawer

The three-section split is the most important decision in this component. Each
panel answers a different question, with its own provenance badge:

| Panel | Question it answers | Badge |
|---|---|---|
| **Verdict** | What did the cloud model conclude, and why? | ☁️ Cloud / ✏️ Override |
| **Abstracted** | Exactly what payload did the cloud tier receive? | 🟢 On-Device |
| **Deterministic** | What was counted from the raw input? | ⚙️ Rust/WASM |

Three panels, three badges, one glance. A judge can check the privacy claim by
reading the middle panel and the "evidence is never invented" claim by reading
the bottom one — instead of taking either on faith.

### Persisting the abstraction

The middle panel needs Stage 1's output, which was previously computed and
discarded. `HandoffSchema` now carries `abstractionNotes`, `abstractionSummary`
and `abstractionConfidence`.

This is safe for the same reason `evidenceAtoms` was (D-40): the abstraction is
already the redacted form. It is the conclusions, never the input. Persisting it
is what makes the privacy boundary **inspectable** rather than asserted.

### Override

Writes only the verdict, its source, the reasoning, and the correction flag —
plus `originalVerdict`, so the report can show what the model said before a
human disagreed. The claim text, the abstraction, and the parser counts are
never touched. It does not re-run classification.

---

## The Firestore rules bug — found by following the write path

The shipped rules allowed a claim update to affect only
`['verdict', 'humanCorrected', 'updatedAt']`.

**Every override would have been rejected.** The override path also writes
`verdictSource`, `verdictReasoning` and `originalVerdict`. The failure is a
`permission-denied` the client cannot explain — it surfaces as "nothing
happened" on the last click of the demo.

The first fix was too narrow in the other direction: requiring
`verdictSource == 'human_override'` would have rejected **every cloud verdict**,
since the juror writes `'cloud'`.

The rules now model both writers explicitly:

```
allow update: if ownsHandoff(handoffId)
  // immutable: the things that constitute the evidence
  && request.resource.data.text == resource.data.text
  && request.resource.data.evidenceSummary == resource.data.evidenceSummary
  && request.resource.data.claimType == resource.data.claimType
  && request.resource.data.extractionSource == resource.data.extractionSource
  && request.resource.data.createdAt == resource.data.createdAt
  && affectedKeys().hasOnly([verdict, verdictSource, verdictReasoning,
                             humanCorrected, originalVerdict, citedAtomIds, updatedAt])
  && ( (verdictSource == 'cloud'        && !humanCorrected && originalVerdict == null)
    || (verdictSource == 'human_override' && humanCorrected && originalVerdict != null) );
```

Both branches are checked against the real call sites, not imagined ones. The
invariant that survives: a client can change *what it thinks*, never *what the
evidence says*.

---

## Step 13 — export

### The "Original Handoff" conflict

The spec's sample report opens with `## Original Handoff` echoing the raw text.
That requires persisting the raw handoff — which the product promises not to do
(D-24). The contradiction would sit in the one artifact a judge is most likely
to open.

The report therefore opens with the claim inventory: what was asserted, what was
found, what remains uncertain. Nothing is lost that the reader cannot reconstruct
from their own editor; a claim that the diff never leaves the browser is kept.

### Local-first, server-countersigned

The report renders immediately from the client and is replaced if
`generateExport` answers. Cloud Functions need Blaze billing, and a demo that
spins on the final click and then fails for a billing reason fails for a reason
unrelated to the product.

Both generators are asserted **byte-identical** in `lib/export.test.ts`, so the
fallback cannot drift into producing a different document depending on whether
a server happened to be reachable — a difference that would otherwise be
invisible.

---

## What is verified, and what is not

**Verified:** 158 tests, 6/6 typecheck, lint clean, production build, dev server
200, rules checked against both write paths, client/server report parity.

**Not verified here:** no live AI call, no on-device run, Rust never compiled,
no browser render — the preview pane is the only render check available. The
Tailwind regression is precisely the class of bug that only that check catches,
which is an argument for making the browser pass non-optional before recording
the video.

---

## Deviation register (this batch)

| ID | Deviation | Why |
|---|---|---|
| D-45 | Severity colours retuned for a dark surface | Spec's 100/800 pairs are unreadable on dark |
| D-46 | Report omits `## Original Handoff` | Persisting raw text breaks D-24 |
| D-47 | Abstraction persisted | Drawer must show what the cloud actually received |
| D-48 | Rules model two writers | One allowlist cannot serve cloud and human updates |

---

## Next: Day 3 (Steps 14–17)

14. End-to-end manual test in Chrome with a real Firebase project
15. Deploy to Firebase Hosting
16. Record the demo video (≤3 min)
17. Devpost submission

**Blocking, still unanswered:** the pre-existing-code disclosure for the
Nov 11 2026 cutoff.
