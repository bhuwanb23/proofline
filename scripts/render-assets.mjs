/**
 * Asset renderer for the Proofline submission.
 *
 * ── WHY PLAYWRIGHT AND NOT IMAGEMAGICK ────────────────────────────────────
 *
 * ImageMagick's built-in SVG renderer was tried first and is not usable for
 * this work: linear gradients render as BLACK, filter primitives are dropped
 * silently, and path strokes disappear entirely (a checkmark and a dashed line
 * both rendered as nothing while rectangles and circles survived). Every asset
 * here depends on at least one of those three features, so the renderer is
 * Chromium — which is also what a reviewer's browser will use, so what is
 * rendered is what the SVG actually looks like.
 *
 * ── WHY PNG IS A RENDER OF THE SVG, NOT A SEPARATE DRAWING ────────────────
 *
 * Every raster asset is a screenshot of its SVG source at a chosen scale.
 * There is no second implementation to drift. The SVG is the master; the PNGs
 * exist because a conference badge printer and a README both want pixels.
 *
 * Usage: node scripts/render-assets.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium } from "@playwright/test";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT_SVG = join(ROOT, "assets");
const OUT_PNG = join(ROOT, "assets/png");

mkdirSync(OUT_PNG, { recursive: true });

/**
 * Each asset declares the sizes it must exist at.
 *
 * The sizes are not decorative: `logo-mark-512` is the Steam/Play Store icon
 * size, `social-preview` is GitHub's 1280×640, `favicon` starts at 16px where
 * every stroke under 1.5px disappears. Rendering the same SVG at 16 and at 512
 * is how you find out whether a mark survives.
 */
const RENDERS = {
  "logo-mark.svg": [512, 192, 128, 64, 32, 16],
  "logo-wordmark.svg": [1600, 800, 400],
  "logo-lockup.svg": [2400, 1200, 600],
  "social-preview.svg": [1280],
  "architecture.svg": [2400, 1600],
  "parser-targets.svg": [2400, 1600],
  "pmf-gate.svg": [2400, 1400],
  "layer-pipeline.svg": [2400, 1600],
};

const browser = await chromium.launch();
let total = 0;

for (const [file, sizes] of Object.entries(RENDERS)) {
  const svgPath = join(OUT_SVG, file);
  let svg;
  try {
    svg = readFileSync(svgPath, "utf8");
  } catch {
    console.log(`skip   ${file} (not written yet)`);
    continue;
  }

  // Any viewBox, not just one anchored at the origin: the wordmark is cropped
  // with a non-zero origin so its PNG carries no dead margin.
  const m = svg.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/);
  if (!m) {
    console.log(`ERROR  ${file} has no viewBox`);
    process.exitCode = 1;
    continue;
  }
  const [w, h] = [Number(m[3]), Number(m[4])];

  for (const size of sizes) {
    const scale = size / Math.max(w, h);
    const vw = Math.round(w * scale);
    const vh = Math.round(h * scale);

    /*
     * The SVG is inlined and forced to the viewport, rather than navigated to
     * directly.
     *
     * `page.goto(svg)` renders at the file's natural CSS size — a 128-unit
     * viewBox lands as 128 CSS pixels in the corner of whatever viewport you
     * set, so a "512px" render is a small mark on a large empty canvas. Forcing
     * width/height to the viewport makes the screenshot the asset.
     */
    /*
     * Strip BOTH width and height from the root <svg> tag, then set them.
     *
     * Done as two passes because they are two separate attributes and a single
     * global replace leaves the survivor behind — which is exactly the bug that
     * produced a 128px mark in the corner of a 1024px canvas: the leftover
     * height="128" won over the width/height that was prepended.
     */
    const rootTag = svg.match(/<svg\b[^>]*>/)?.[0] ?? "<svg>";
    const cleanedRoot = rootTag
      .replace(/\s(width|height)="[^"]*"/g, "")
      .replace(/^<svg/, `<svg width="${vw}" height="${vh}"`);
    const scaled = svg.replace(rootTag, cleanedRoot);

    const page = await browser.newPage({
      viewport: { width: vw, height: vh },
      /*
       * Device pixels on top of the viewport scale.
       *
       * ── WHY THIS IS TIERED ───────────────────────────────────────────────
       * A flat 2× on a 2400px-wide diagram produces a 4800×4520 PNG: 2.5 MB for
       * a file that is already more pixels than any screen it will be viewed
       * on, and six of those is 15 MB of repository for assets that are exported
       * once. The multiplier therefore falls as the target grows — small assets
       * need the extra samples to survive inspection, large ones are already
       * oversampled.
       */
      deviceScaleFactor: size <= 64 ? 4 : size <= 320 ? 2 : 1,
    });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${scaled}</body></html>`
    );
    await page.screenshot({
      path: join(OUT_PNG, `${basename(file, ".svg")}-${size}.png`),
      omitBackground: true,
    });
    await page.close();
    total += 1;
  }
  console.log(`render ${file} → ${sizes.length} sizes`);
}

await browser.close();

/*
 * Quantise the diagrams.
 *
 * These are flat-colour vector renders: a few hundred distinct colours at most,
 * plus the anti-aliased edges between them. An adaptive 190-colour palette is
 * visually indistinguishable on all seven assets and roughly halves the bytes,
 * which matters because the PNGs are committed. The marks are already tiny and
 * are left alone — quantising a 16px icon to 190 colours is where banding
 * actually shows.
 */
const optimisable = Object.keys(RENDERS)
  .filter((f) => !f.startsWith("logo-"))
  .flatMap((f) => RENDERS[f].map((size) => `${basename(f, ".svg")}-${size}.png`));

for (const name of optimisable) {
  const file = join(OUT_PNG, name);
  try {
    execFileSync("convert", [file, "-strip", "+dither", "-colors", "190", "-depth", "8", file]);
  } catch {
    /* ImageMagick missing: keep the unoptimised PNG rather than failing the run. */
  }
}

console.log(`\n${total} PNG(s) in assets/png/`);
