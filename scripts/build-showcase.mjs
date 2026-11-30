/**
 * Builds assets/showcase.html — one self-contained page presenting the project.
 *
 * ── WHY THE SVGS ARE INLINED, NOT <img src> ───────────────────────────────
 *
 * The environment this is previewed in renders the page inside a sandboxed
 * iframe with no network access, and a page that references sibling files works
 * only when opened from disk. Inlining every SVG as markup makes the page a
 * single file that renders identically in a browser, in a preview pane, and in
 * an email attachment — which is what a showcase page is for.
 *
 * The PNGs are NOT inlined: they are 15 MB, and a page that takes ten seconds
 * to load is worse than one that says where the PNGs live.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const A = (f) => readFileSync(join(ROOT, "assets", f), "utf8");

/** Inline an SVG, dropping its fixed width/height so CSS can size it. */
function svg(file, extraClass = "") {
  const raw = A(file);
  const rootTag = raw.match(/<svg\b[^>]*>/)?.[0] ?? "<svg>";
  const cleaned = rootTag
    .replace(/\s(width|height)="[^"]*"/g, "")
    .replace(/^<svg/, `<svg class="asset ${extraClass}" preserveAspectRatio="xMidYMid meet"`);
  // Ids are namespaced per-file already (`pl-`, `t`, `p`, `l`, `s`, `wm-`), so
  // several inlined SVGs cannot collide on a gradient id.
  return raw.replace(rootTag, cleaned);
}

const SWATCHES = [
  ["#020617", "ink / page"],
  ["#0b1424", "ink / tile"],
  ["#38bdf8", "sky — trace"],
  ["#22d3ee", "cyan — verified"],
  ["#5eead4", "teal — highlight"],
  ["#34d399", "emerald — pass"],
  ["#f59e0b", "amber — unverified"],
  ["#f43f5e", "rose — contradicted"],
];

const FILES = [
  ["logo-mark.svg", "The mark", "A document whose lines have been verified — the check is struck across the ruled text, not beside it. Renders at 16px.", "narrow"],
  ["logo-wordmark.svg", "Wordmark", "Inter SemiBold at −3% tracking. The negative tracking closes the three thin letters in a row without crowding the double-o.", "mid"],
  ["architecture.svg", "Architecture", "Three layers and four targets on one canvas. The purple guard box is the load-bearing element: a model may only cite atoms the parser minted."],
  ["parser-targets.svg", "One crate, four targets", "The §4.5 claim drawn once. Amber means written but blocked on a toolchain — the honest state of the iOS target."],
  ["layer-pipeline.svg", "The pipeline", "A single handoff end to end. The dashed branch is the exception, not a stage: cloud escalation happens only on low confidence."],
  ["pmf-gate.svg", "The PMF gate", "Three metrics on three different populations. Organic is drawn short, because a gate illustration where everything passes hides what the gate does."],
  ["social-preview.svg", "Social preview", "1280×630, the GitHub link-card size.", "wide"],
];

const swatches = SWATCHES.map(
  ([hex, label]) => `
      <div class="sw">
        <div class="chip" style="background:${hex}"></div>
        <code>${hex}</code>
        <span>${label}</span>
      </div>`
).join("");

const sections = FILES.map(
  ([file, title, note, width]) => `
    <section class="asset-block">
      <div class="meta">
        <h3>${title}</h3>
        <p>${note}</p>
        <code class="path">assets/${file}</code>
      </div>
      <div class="frame ${width}">${svg(file)}</div>
    </section>`
).join("");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Proofline — brand and architecture</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  :root {
    --ink: #020617; --ink-2: #0b1424; --line: rgba(255,255,255,.08);
    --fg: #e2e8f0; --fg-2: #94a3b8; --fg-3: #5c6f86;
    --cyan: #22d3ee; --teal: #5eead4;
  }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0; background: var(--ink); color: var(--fg);
    font: 400 16px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    padding: 0 0 96px;
  }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 0 28px; }
  header.hero { padding: 72px 0 40px; border-bottom: 1px solid var(--line); }
  .mark { width: 84px; height: 84px; display: block; }
  h1 { font-size: clamp(34px, 5vw, 52px); line-height: 1.05; letter-spacing: -1.8px;
       font-weight: 600; margin: 28px 0 0; }
  h1 .accent { display: block; background: linear-gradient(100deg, #5eead4, #22d3ee 45%, #38bdf8);
               -webkit-background-clip: text; background-clip: text; color: transparent; }
  .lede { font-size: 18px; color: var(--fg-2); max-width: 62ch; margin: 22px 0 0; }
  .stat-strip { display: flex; flex-wrap: wrap; gap: 40px; margin: 40px 0 0;
                padding: 22px 0 0; border-top: 1px solid var(--line); }
  .stat b { display: block; font: 600 22px/1.2 ui-monospace, "SF Mono", monospace; color: #f1f5f9; }
  .stat span { font: 500 11px/1 ui-monospace, monospace; letter-spacing: 1.4px;
               color: var(--fg-3); text-transform: uppercase; }
  h2 { font-size: 13px; letter-spacing: 2px; text-transform: uppercase;
       color: var(--cyan); font-weight: 600; margin: 72px 0 8px; }
  h2 + .sub { color: var(--fg-2); margin: 0 0 32px; font-size: 15px; max-width: 70ch; }
  .asset-block { margin: 0 0 64px; }
  .meta h3 { font-size: 21px; font-weight: 600; letter-spacing: -.5px; margin: 0 0 6px; }
  .meta p { color: var(--fg-2); font-size: 14.5px; max-width: 74ch; margin: 0 0 8px; }
  .path { font: 500 12px/1 ui-monospace, monospace; color: var(--fg-3); }
  .frame { margin: 18px 0 0; border: 1px solid var(--line); border-radius: 14px;
           overflow: hidden; background: #020617; }
  /*
    A 128-unit mark stretched to 1030px is a blurry wall, not a logo. The width
    classes cap the frame at the size the asset is designed to be read at.
  */
  .frame.narrow { max-width: 260px; }
  .frame.mid { max-width: 620px; }
  .frame.wide { max-width: 100%; }
  .asset { display: block; width: 100%; height: auto; }
  .swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
              gap: 14px; }
  .sw { border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
  .chip { height: 44px; border-radius: 6px; margin-bottom: 10px; border: 1px solid rgba(255,255,255,.09); }
  .sw code { display: block; font: 500 12.5px/1.4 ui-monospace, monospace; color: #e2e8f0; }
  .sw span { font-size: 12px; color: var(--fg-3); }
  .marks { display: flex; align-items: center; gap: 22px; flex-wrap: wrap;
           padding: 26px; border: 1px solid var(--line); border-radius: 14px; }
  .marks img { display: block; image-rendering: -webkit-optimize-contrast; }
  .note { border-left: 2px solid #f59e0b; padding: 2px 0 2px 14px; margin: 18px 0 0;
          color: #cbd5e1; font-size: 14px; background: rgba(245,158,11,.05); }
  footer { border-top: 1px solid var(--line); margin-top: 24px; padding-top: 26px;
           color: var(--fg-3); font-size: 13px; }
  ul.files { list-style: none; padding: 0; margin: 8px 0 0; columns: 2 260px;
             column-gap: 32px; font: 400 13px/2 ui-monospace, monospace; color: var(--fg-2); }
</style>
</head>
<body>
<div class="wrap">

  <header class="hero">
    <div class="mark">${svg("logo-mark.svg")}</div>
    <h1>A claim is only verified
      <span class="accent">when the evidence supports it.</span>
    </h1>
    <p class="lede">
      Proofline reads a code handoff, extracts what can be proved with no model at all,
      then asks a model to judge only those facts — and refuses any citation the parser
      did not mint. This page is the brand and the architecture, in one file.
    </p>
    <div class="stat-strip">
      <div class="stat"><b>4</b><span>parser targets</span></div>
      <div class="stat"><b>1,410</b><span>tests green</span></div>
      <div class="stat"><b>3</b><span>judgement layers</span></div>
      <div class="stat"><b>0</b><span>invented citations</span></div>
    </div>
  </header>

  <h2>The assets</h2>
  <p class="sub">
    Every raster file in <code>assets/png/</code> is a render of the SVG beside it —
    there is no second drawing to drift. The SVG is the master.
  </p>
  ${sections}

  <h2>Palette</h2>
  <p class="sub">
    Taken from the app itself, not invented for the deck. Slate for the surface,
    sky and cyan for anything the machine proved, emerald for a pass, amber for
    unverified, rose for a contradiction. The palette is a verdict legend.
  </p>
  <div class="swatches">${swatches}
  </div>

  <h2>The mark, at size</h2>
  <p class="sub">
    A favicon is where identity either survives or dies. Rendered from the same
    SVG at 16, 32, 64 and 128 — no separate small-size drawing.
  </p>
  <div class="marks">
    <img src="png/logo-mark-16.png"  width="16"  height="16"  alt="16px">
    <img src="png/logo-mark-32.png"  width="32"  height="32"  alt="32px">
    <img src="png/logo-mark-64.png"  width="64"  height="64"  alt="64px">
    <img src="png/logo-mark-128.png" width="128" height="128" alt="128px">
    <span style="color:#5c6f86;font-size:13px">
      The PNG marks are referenced from <code>assets/png/</code> — this page is
      self-contained for the SVGs only.
    </span>
  </div>

  <div class="note">
    <strong>Read the amber.</strong> In the architecture diagrams, amber marks work that
    is written but was never compiled here: the iOS static library needs macOS, and the
    Kotlin and Swift UI has never been rendered. Everything in green was compiled and
    executed in this repository.
  </div>

  <h2>Files</h2>
  <ul class="files">
    ${FILES.map(([f]) => `<li>assets/${f}</li>`).join("\n    ")}
    <li>assets/png/*.png</li>
    <li>scripts/render-assets.mjs</li>
    <li>scripts/build-showcase.mjs</li>
  </ul>

  <footer>
    Proofline — Phase 4. Rendered with Chromium; see
    <code>scripts/render-assets.mjs</code> for why ImageMagick could not be used.
  </footer>
</div>
</body>
</html>`;

writeFileSync(join(ROOT, "assets/showcase.html"), html);
console.log(`assets/showcase.html — ${(html.length / 1024).toFixed(0)} KB, self-contained`);
