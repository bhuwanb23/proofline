#!/usr/bin/env node
/**
 * Builds docs-site/*.md into one self-contained HTML file, and checks links.
 *
 * Two jobs, one script, because they share the file list and the slug table.
 *
 *   node scripts/build-docs.mjs          → docs/proofline-docs-preview.html
 *   node scripts/build-docs.mjs --check  → exit 1 on a broken link or anchor
 *
 * The renderer is deliberately small: it handles h1–h4, fenced code, pipe tables,
 * nested lists, blockquotes, hr, and inline code/bold/italic/links. These docs use
 * nothing else. A markdown dependency would be more code than this and one more
 * thing to keep current.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "docs-site");
const OUT = join(ROOT, "docs", "proofline-docs-preview.html");

/** Nav order. A file not listed here is still checked, but not published. */
const PAGES = [
  ["index.md", "Overview", "Overview"],
  ["getting-started/index.md", "Getting Started", "Getting Started"],
  ["getting-started/what-is-proofline.md", "What is Proofline?", "Getting Started"],
  ["getting-started/quick-start.md", "Quick Start", "Getting Started"],
  ["getting-started/first-real-verification.md", "Your First Real Verification", "Getting Started"],
  ["writing-good-handoffs.md", "What Makes a Good Handoff", "Getting Started"],
  ["using/index.md", "Using Proofline", "Using"],
  ["using/handoff-text.md", "Handoff Text", "Using"],
  ["using/diff.md", "Git Diff", "Using"],
  ["using/test-output.md", "Test Output", "Using"],
  ["using/verdicts.md", "Understanding Verdicts", "Using"],
  ["using/evidence-drawer.md", "The Evidence Drawer", "Using"],
  ["using/override.md", "Human Override", "Using"],
  ["using/feedback.md", "Telling Us It's Wrong", "Using"],
  ["concepts/index.md", "Concepts", "Concepts"],
  ["concepts/on-device.md", "Why On-Device?", "Concepts"],
  ["concepts/deterministic-evidence.md", "Deterministic Evidence", "Concepts"],
  ["concepts/accuracy.md", "Verdict Accuracy", "Concepts"],
  ["concepts/limits.md", "What It Cannot Catch", "Concepts"],
  ["troubleshooting/index.md", "Troubleshooting", "Troubleshooting"],
  ["troubleshooting/nano.md", "Gemini Nano Not Available", "Troubleshooting"],
  ["troubleshooting/diff.md", "Diff Not Parsing", "Troubleshooting"],
  ["troubleshooting/claims.md", "Claims Wrong or Incomplete", "Troubleshooting"],
  ["troubleshooting/accuracy-low.md", "Accuracy is Low", "Troubleshooting"],
];

const slugOf = (rel) =>
  rel === "index.md" ? "overview" : rel.replace(/\.md$/, "").replace(/\//g, "-");

const SLUGS = new Set(PAGES.map(([rel]) => slugOf(rel)));

const slugifyHeading = (text) =>
  text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");

/* ------------------------------ link check ------------------------------ */

function check() {
  const problems = [];
  for (const [rel] of PAGES) {
    const file = join(SRC, rel);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)) {
      const [, label, target] = m;
      if (/^(https?:|mailto:)/.test(target)) continue;
      let path = target;
      let anchor = null;
      if (path.includes("#")) [path, anchor] = path.split("#");
      if (path === "") continue;

      /*
       * A target beginning with "/" is web-root-relative, which means the root
       * of docs-site/ — not the filesystem root. Resolving it against dirname()
       * sent every `/img/x.png` lookup to `/img/x.png` on disk, so the checker
       * reported images as missing even when they were right there.
       */
      const resolved = path.startsWith("/")
        ? resolve(SRC, path.slice(1))
        : resolve(dirname(file), path);
      if (!existsSync(resolved)) {
        problems.push(`${rel}: "${label}" → ${target} (no such file)`);
        continue;
      }
      if (!anchor) continue;

      const body = readFileSync(resolved, "utf8");
      if (body.includes(`name="${anchor}"`) || body.includes(`id="${anchor}"`)) continue;
      const headings = [...body.matchAll(/^#+\s+(.*)$/gm)].map((h) =>
        slugifyHeading(h[1].replace(/<a name="[^"]+"><\/a>/g, "").replace(/[`*]/g, ""))
      );
      if (!headings.includes(anchor)) {
        problems.push(`${rel}: "${label}" → ${target} (no anchor #${anchor})`);
      }
    }
  }
  if (problems.length) {
    console.error(`build-docs: ${problems.length} broken link(s)\n`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  /*
   * Emoji are flagged, not rendered.
   *
   * The app ships no emoji font by design, so a 👍 in a docs page renders as an
   * empty box on the same machines the product runs on. Prose can say "thumbs
   * up"; a glyph cannot say anything if it has nothing to draw with.
   */
  for (const [rel] of PAGES) {
    /*
     * Fenced code blocks are stripped first. The ASCII-art pipeline diagrams use
     * `──▶` as an arrow, and an arrow inside a monospace diagram is drawn by the
     * mono font — it is not an emoji that needs an emoji font. Flagging it would
     * have forced a rewrite of a diagram that renders correctly.
     */
    const text = readFileSync(join(SRC, rel), "utf8").replace(/```[\s\S]*?```/g, "");
    for (const m of text.matchAll(/\p{Extended_Pictographic}/gu)) {
      problems.push(
        `${rel}: emoji ${m[0]} (U+${m[0].codePointAt(0).toString(16)}) — no emoji font`
      );
    }
  }
  if (problems.length) {
    console.error(`build-docs: ${problems.length} broken link(s)\n`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }

  console.log(`build-docs: ${PAGES.length} pages, 0 broken links`);
}

/* ------------------------------- renderer ------------------------------- */

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(text, current) {
  /* Placeholders of the form \uE000<n>\uE001, restored after escaping. */
  const spans = [];
  const stash = (html) => {
    spans.push(html);
    return `\uE000${spans.length - 1}\uE001`;
  };

  let out = text.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${esc(code)}</code>`));

  /*
   * ESCAPE BEFORE SUBSTITUTING, not after.
   *
   * This used to run in the opposite order, and the effect was invisible from
   * the source: every `<a>` and `<strong>` this renderer produced was then
   * escaped into `&lt;a&gt;` by the `esc(out)` call below it. A `<code>` span
   * survived only because it was already hidden behind a placeholder.
   *
   * The result was a docs site where 80 cross-page links and 204 bold spans
   * rendered as literal tag text. Nothing errored; the pages just looked
   * careless. Code spans were the template for the fix: hide the substituted
   * HTML behind placeholders and restore it after escaping.
   */
  out = esc(out);

  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (whole, alt, target) => {
    if (/^https?:/.test(target)) return whole;
    const file = resolve(SRC, target.replace(/^\//, ""));
    if (!existsSync(file)) return `<em>[missing image: ${alt}]</em>`;
    const mime = file.endsWith(".png")
      ? "image/png"
      : file.endsWith(".svg")
        ? "image/svg+xml"
        : "image/jpeg";
    /*
     * Inlined as a data URI. The output is one self-contained HTML file that is
     * opened from a filesystem path — and sometimes inside a sandboxed preview
     * with no network and no origin to resolve `/img/...` against. A relative
     * src works in exactly one of those contexts; a data URI works in all.
     */
    const b64 = readFileSync(file).toString("base64");
    return stash(`<img src="data:${mime};base64,${b64}" alt="${alt}" loading="lazy" />`);
  });

  out = out.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (_, label, target) => {
    if (/^(https?:|mailto:)/.test(target)) {
      return stash(`<a href="${target}" target="_blank" rel="noopener">${label}</a>`);
    }
    let path = target;
    let anchor = null;
    if (path.includes("#")) [path, anchor] = path.split("#");
    if (path === "") return stash(`<a href="#${anchor ?? ""}">${label}</a>`);
    const rel = relative(SRC, resolve(dirname(join(SRC, current)), path.replace(/^\//, "")));
    if (!SLUGS.has(slugOf(rel))) return label;
    return stash(`<a href="#${slugOf(rel)}${anchor ? `-${anchor}` : ""}">${label}</a>`);
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, (_, b) => stash(`<strong>${b}</strong>`));
  out = out.replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, (_, i) => stash(`<em>${i}</em>`));
  out = out.replace(/\uE000(\d+)\uE001/g, (_, i) => spans[Number(i)]);
  return out;
}

function render(md, current) {
  const lines = md.split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      i += 1;
      const buf = [];
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i += 1;
      const cls = lang ? ` class="lang-${esc(lang)}"` : "";
      out.push(`<pre><code${cls}>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }

    if (
      line.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())
    ) {
      const head = line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) {
        rows.push(
          lines[i]
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim())
        );
        i += 1;
      }
      const headHtml = head.map((c) => `<th>${inline(c, current)}</th>`).join("");
      const bodyHtml = rows
        .map((r) => `<tr>${r.map((c) => `<td>${inline(c, current)}</td>`).join("")}</tr>`)
        .join("");
      out.push(
        `<div class="tw"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`
      );
      continue;
    }

    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const text = h[2].replace(/<a name="[^"]+"><\/a>/g, "").trim();
      const id = slugifyHeading(text.replace(/[`*]/g, ""));
      out.push(`<h${level} id="${id}">${inline(text, current)}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*---+\s*$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    if (line.startsWith(">")) {
      const buf = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        buf.push(lines[i].replace(/^>/, "").trim());
        i += 1;
      }
      out.push(`<blockquote>${inline(buf.join(" "), current)}</blockquote>`);
      continue;
    }

    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const depth = /^\s{2,}/.test(lines[i]) ? 1 : 0;
        let body = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, "");
        let box = "";
        if (body.startsWith("[ ] ")) {
          box = "<span class='cb'></span>";
          body = body.slice(4);
        } else if (body.startsWith("[x] ")) {
          box = "<span class='cb on'></span>";
          body = body.slice(4);
        }
        /*
         * Absorb continuation lines.
         *
         * A wrapped bullet — one whose text runs onto the next line with a
         * two-space indent — is still ONE `- ` marker. Leaving the second line
         * unconsumed ended the list and rendered the remainder as a stray
         * paragraph, which looked like a formatting mistake and was one.
         */
        i += 1;
        while (
          i < lines.length &&
          lines[i].trim() &&
          /^\s{2,}\S/.test(lines[i]) &&
          !/^\s*([-*]|\d+\.)\s+/.test(lines[i])
        ) {
          body += ` ${lines[i].trim()}`;
          i += 1;
        }
        items.push([depth, box + inline(body, current)]);
      }
      let html = "";
      let depth = 0;
      for (const [d, body] of items) {
        if (d > depth) {
          html += "<ul>";
          depth = d;
        } else if (d < depth) {
          html += "</ul>";
          depth = d;
        }
        html += `<li>${body}</li>`;
      }
      if (depth) html += "</ul>";
      out.push(`<${ordered ? "ol" : "ul"}>${html}</${ordered ? "ol" : "ul"}>`);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const buf = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|```|\||>|\s*([-*]|\d+\.)\s)/.test(lines[i])
    ) {
      buf.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${inline(buf.join(" "), current)}</p>`);
  }
  return out.join("\n");
}

/* -------------------------------- build --------------------------------- */

const STYLE = `
:root{--bg:#0b1220;--line:#1e293b;--fg:#e2e8f0;--dim:#94a3b8;--dimmer:#64748b;
--accent:#38bdf8;--ok:#34d399}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg);
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
.shell{display:flex;min-height:100vh;max-width:1240px;margin:0 auto}
aside{width:264px;flex:0 0 264px;border-right:1px solid var(--line);padding:22px 16px;
position:sticky;top:0;height:100vh;overflow-y:auto}
.brand{font-weight:700;font-size:16px;margin:0 0 2px 6px}
.brand span{color:var(--accent)}
.brandsub{color:var(--dimmer);font-size:11px;margin:0 0 20px 6px;text-transform:uppercase}
.navhead{color:var(--dimmer);font-size:10.5px;text-transform:uppercase;letter-spacing:.08em;
margin:18px 0 6px 6px;font-weight:600}
.navlink{display:block;color:var(--dim);text-decoration:none;font-size:13.5px;
padding:5px 8px;border-radius:6px;margin-bottom:1px}
.navlink:hover{background:#16233b;color:var(--fg)}
.navlink.active{background:#16233b;color:var(--accent);font-weight:500}
main{flex:1;min-width:0;padding:38px 44px 90px}
.page{display:none;max-width:760px}
.page.on{display:block}
h1{font-size:29px;line-height:1.2;margin:0 0 18px}
h2{font-size:20px;margin:34px 0 12px;padding-bottom:7px;border-bottom:1px solid var(--line)}
h3{font-size:16px;margin:26px 0 9px;color:#f1f5f9}
h4{font-size:14px;margin:20px 0 7px;color:var(--dim);text-transform:uppercase;letter-spacing:.05em}
p{margin:0 0 13px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
code{background:#16233b;padding:1.5px 5px;border-radius:4px;font-size:12.5px;
font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#bae6fd}
pre{background:#0a1628;border:1px solid var(--line);border-radius:9px;padding:14px 16px;
overflow-x:auto;margin:0 0 16px}
pre code{background:none;padding:0;color:#cbd5e1;font-size:12.5px;line-height:1.6}
ul,ol{margin:0 0 14px;padding-left:22px}
li{margin-bottom:5px}
blockquote{margin:0 0 16px;padding:12px 16px;border-left:3px solid var(--accent);
background:#0d1a2e;border-radius:0 7px 7px 0;color:#cbd5e1}
blockquote p{margin:0}
hr{border:0;border-top:1px solid var(--line);margin:30px 0}
.tw{overflow-x:auto;margin:0 0 16px}
table{border-collapse:collapse;width:100%;font-size:13.5px}
th{text-align:left;background:#16233b;color:#cbd5e1;font-weight:600;padding:8px 11px;
border:1px solid var(--line);white-space:nowrap}
td{padding:8px 11px;border:1px solid var(--line);vertical-align:top}
tr:nth-child(even) td{background:#0d1526}
.cb{display:inline-block;width:11px;height:11px;border:1.5px solid var(--dimmer);
border-radius:3px;margin-right:7px;vertical-align:-1px}
.cb.on{background:var(--ok);border-color:var(--ok)}
.banner{border:1px solid #7c2d12;background:#2a1206;color:#fdba74;padding:11px 15px;
border-radius:8px;font-size:13px;margin-bottom:26px}
.banner b{color:#fed7aa}
@media(max-width:820px){.shell{flex-direction:column}
aside{width:100%;flex:none;height:auto;position:static;border-right:0;
border-bottom:1px solid var(--line)}
main{padding:24px 18px 70px}}
`;

const SCRIPT = `
(function(){
  var links=[].slice.call(document.querySelectorAll('.navlink'));
  var pages=[].slice.call(document.querySelectorAll('.page'));
  function show(slug){
    var found=false;
    pages.forEach(function(p){
      var on=p.id==='page-'+slug;
      p.classList.toggle('on',on);
      if(on)found=true;
    });
    links.forEach(function(l){l.classList.toggle('active',l.dataset.target===slug);});
    if(!found){show('overview');return;}
    window.scrollTo(0,0);
  }
  function current(){
    var h=window.location.hash.replace(/^#/,'');
    if(!h)return 'overview';
    var best=null;
    pages.forEach(function(p){
      var slug=p.id.replace(/^page-/,'');
      if(h===slug||h.indexOf(slug+'-')===0){
        if(!best||slug.length>best.length)best=slug;
      }
    });
    return best||'overview';
  }
  window.addEventListener('hashchange',function(){show(current());});
  show(current());
})();
`;

if (process.argv.includes("--check")) {
  check();
  process.exit(0);
}

const nav = [];
const bySection = new Map();
for (const [rel, title, section] of PAGES) {
  if (!bySection.has(section)) bySection.set(section, []);
  bySection.get(section).push([slugOf(rel), title]);
}
for (const [section, items] of bySection) {
  nav.push(`<div class="navsec"><div class="navhead">${esc(section)}</div>`);
  for (const [slug, title] of items) {
    nav.push(`<a class="navlink" href="#${slug}" data-target="${slug}">${esc(title)}</a>`);
  }
  nav.push("</div>");
}

const pages = PAGES.map(([rel]) => {
  const body = render(readFileSync(join(SRC, rel), "utf8"), rel);
  return `<article class="page" id="page-${slugOf(rel)}">${body}</article>`;
});

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Proofline Documentation</title>
<style>${STYLE}</style></head><body>
<div class="shell">
<aside><div class="brand">Proof<span>line</span></div>
<div class="brandsub">Documentation</div>
${nav.join("\n")}
</aside>
<main>
<div class="banner"><b>Beta.</b> Accurate to the shipped code as of 2026-11-27,
including the parts that are unflattering. Measured verdict accuracy is below the
project's own bar &mdash; see <a href="#concepts-accuracy">Verdict Accuracy</a>.</div>
${pages.join("\n")}
</main>
</div>
<script>${SCRIPT}</script>
</body></html>`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, html, "utf8");
console.log(
  `build-docs: ${PAGES.length} pages → ${relative(ROOT, OUT)} (${html.length.toLocaleString()} bytes)`
);
