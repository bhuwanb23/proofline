import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Regression tests for the docs-site builder.
 *
 * These exist because of one specific bug: the renderer escaped markdown AFTER
 * substituting HTML, so every `<a>` and `<strong>` it produced was escaped into
 * visible tag text. 80 cross-page links and 204 bold spans rendered as literal
 * `&lt;a href=...&gt;` on the published site, and nothing failed — the pages
 * just looked careless.
 *
 * A test that reads the built HTML is the only kind that would have caught it.
 * Unit-testing the render function would not have, because the escaper ran
 * outside it, in the caller.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "docs", "proofline-docs-preview.html");

describe("docs-site builder", () => {
  execFileSync("node", [join(ROOT, "scripts/build-docs.mjs")], { encoding: "utf8" });
  const html = readFileSync(OUT, "utf8");

  it("never emits escaped HTML tags as visible text", () => {
    // The exact failure mode, asserted directly.
    expect(html).not.toContain("&lt;a href");
    expect(html).not.toContain("&lt;strong&gt;");
    expect(html).not.toContain("&lt;img");
  });

  it("emits working anchors and bold spans", () => {
    expect(html.match(/<a href="#/g)?.length ?? 0).toBeGreaterThan(50);
    expect(html.match(/<strong>/g)?.length ?? 0).toBeGreaterThan(100);
  });

  it("inlines images rather than linking to paths that only work from one origin", () => {
    // The preview HTML is opened over file:// and inside a sandbox with no
    // network. A relative src works in one of those; a data URI works in both.
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toMatch(/<img src="(?!data:)/);
  });

  it("does not double-escape entities", () => {
    expect(html).not.toContain("&amp;amp;");
  });

  it("passes its own link and emoji check", () => {
    // --check exits non-zero on a broken link, a bad anchor, or an emoji.
    expect(() =>
      execFileSync("node", [join(ROOT, "scripts/build-docs.mjs"), "--check"], {
        encoding: "utf8",
        stdio: "pipe",
      })
    ).not.toThrow();
  });
});
