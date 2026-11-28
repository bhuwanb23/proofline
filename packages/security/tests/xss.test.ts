import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * XSS surface audit (Phase 2.5.4).
 *
 * The spec claims: "All user-provided text that appears in the UI is rendered
 * through React's JSX (auto-escaped). No use of dangerouslySetInnerHTML. The
 * Markdown export is generated server-side and downloaded as a .md file."
 *
 * That claim is only true while it stays true. This is a source audit rather
 * than a rendering test because the failure mode is a CODE CHANGE, not a data
 * value — someone adds a markdown renderer for a nicer report preview, and the
 * property quietly stops holding. A test that renders one malicious string
 * would pass forever after that change, because it would test the one string.
 *
 * WHY NOT jsdom RENDER ASSERTIONS: they would prove what React already
 * guarantees and would not catch `dangerouslySetInnerHTML`, which is precisely
 * where someone would go to bypass the guarantee.
 */

const ROOTS = ["apps/web/src", "packages/ui/src"];

function walk(dir: string): string[] {
  let out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out = out.concat(walk(full));
    else if (/\.(tsx?|jsx?)$/.test(entry)) out.push(full);
  }
  return out;
}

const files = ROOTS.flatMap((r) => walk(join(process.cwd(), "..", "..", r)));

describe("XSS surface", () => {
  it("finds source files to audit", () => {
    // A silent zero-file audit is worse than no audit: it reports success for a
    // codebase it never read. The path is resolved from the package directory,
    // which is where vitest runs.
    //
    // The floor is deliberately BELOW the current count (34) rather than equal
    // to it: a refactor that merges two small components should not fail this
    // test, but a broken path — which resolves to zero files — must.
    expect(files.length).toBeGreaterThan(20);
  });

  it("uses no dangerouslySetInnerHTML anywhere in the web or UI source", () => {
    /*
     * The single React escape hatch for raw HTML. Nothing needs it: the only
     * place raw text is displayed is the export preview, as a text child of
     * <pre>, which React escapes.
     */
    const offenders = files.filter((f) =>
      readFileSync(f, "utf8").includes("dangerouslySetInnerHTML")
    );
    expect(offenders).toEqual([]);
  });

  it("imports no markdown renderer on the client", () => {
    /*
     * A markdown library would turn the export preview from escaped text into
     * parsed HTML, and every markdown renderer is an XSS surface unless paired
     * with a sanitizer. The product does not need one: the export is shown
     * verbatim and downloaded as a file.
     *
     * If a rendered preview is ever wanted, this test is the place the decision
     * has to be recorded — with a sanitizer and a reason.
     */
    const FORBIDDEN = [
      "react-markdown",
      "markdown-it",
      "marked",
      "remark",
      "rehype-raw",
      "showdown",
    ];
    const offenders: string[] = [];

    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const lib of FORBIDDEN) {
        if (new RegExp(`from ["'\`]${lib}`, "i").test(text)) offenders.push(`${f}: ${lib}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("renders the export preview as a text child of <pre>, not as HTML", () => {
    const screen = readFileSync(
      join(process.cwd(), "..", "..", "apps/web/src/screens/ExportScreen.tsx"),
      "utf8"
    );
    // `{markdown || "Loading…"}` inside <pre> — a React text child, escaped.
    expect(screen).toMatch(/<pre[^>]*>\s*\{markdown/);
  });

  it("has no client-side eval of user content", () => {
    // `eval` and `new Function` would let a crafted handoff execute, and neither
    // has any business in this app.
    const offenders = files.filter((f) => {
      const text = readFileSync(f, "utf8");
      return /\beval\s*\(/.test(text) || /new Function\s*\(/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("has no inline event handler strings built from variables", () => {
    // `onClick={...}` is fine; `element.setAttribute("onclick", userText)` is
    // not, and it is the shape a "quick fix" takes when JSX is inconvenient.
    const offenders = files.filter((f) => {
      const text = readFileSync(f, "utf8");
      return /setAttribute\s*\(\s*["']on/i.test(text) || /innerHTML\s*=/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
