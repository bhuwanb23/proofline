# Assets

Brand and architecture assets for the Proofline submission.

```
assets/
  logo-mark.svg          the mark — 128×128, renders to 16px
  logo-wordmark.svg      mark + "Proofline"
  architecture.svg       three layers, four targets, one canvas
  parser-targets.svg     §4.5: one Rust crate → four compiled targets
  layer-pipeline.svg     one handoff end to end through the three layers
  pmf-gate.svg           §4.6: three metrics, three populations
  social-preview.svg     1280×630 link card
  showcase.html          one self-contained page presenting all of the above
  png/                   a render of each SVG at the sizes it is needed
```

## The SVG is the master

Every PNG is a screenshot of the SVG beside it, produced by
`node scripts/render-assets.mjs`. There is no second drawing to drift out of
sync — if a diagram changes, the SVG changes and everything else is re-rendered.

## Why Chromium rendered these, not ImageMagick

ImageMagick's built-in SVG renderer was the obvious choice and it is not usable
for this work. Tested directly:

| Feature | ImageMagick | Chromium |
|---|---|---|
| `linearGradient` | renders **black** | correct |
| `<filter>` (glow) | dropped silently | correct |
| `stroke` on `<path>` | **vanishes** | correct |
| `stroke-dasharray` | vanishes | correct |
| `<text>` | correct | correct |

A checkmark and a dashed connector both rendered as nothing while rectangles and
circles survived — which produces an asset that looks almost right in a
thumbnail and is wrong. Chromium is also the renderer a reviewer's browser uses,
so what is committed is what the SVG actually looks like.

## Sizes, and why they are not arbitrary

| Asset | Sizes | Reason |
|---|---|---|
| `logo-mark` | 16, 32, 64, 128, 192, 512 | favicon → app icon; 512 is the store size |
| `logo-wordmark` | 400, 800, 1600 | README → slide → print |
| diagrams | 1600, 2400 | README inline → slide |

The mark is checked at 16px first. A mark that only works large is a illustration,
not a logo.

## PNG weight

`assets/png/` was 15 MB on the first run and is 1.7 MB now, from two changes in
the renderer, both recorded there: the device-pixel multiplier falls as the
target size grows (a 2400px diagram at 2× is 4800px of nothing anyone displays),
and the diagrams are quantised to a 190-colour adaptive palette. These are flat
colour renders; the palette is invisible and halves the bytes.

## Adding an asset

1. Write the `.svg` here, with a `viewBox` and no hard-coded `width`/`height`
   that fights it.
2. Add it to `RENDERS` in `scripts/render-assets.mjs` with its sizes.
3. `node scripts/render-assets.mjs && node scripts/build-showcase.mjs`

Id prefixes are namespaced per file (`pl-`, `wm-`, `t`, `p`, `l`, `s`) because
`showcase.html` inlines all of them into one document, where duplicate gradient
ids collide.
