import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * ### Why this test exists, and why it is not in Rust
 *
 * `cargo test` exercises the parsing logic natively and never crosses the
 * JS/WASM boundary. That is the right default — the boundary is untestable in
 * Rust — but it means a whole class of bug is invisible to 56 passing tests.
 *
 * `parse_coverage_report` returned `serde_json::Value` at first, which
 * serialises through serde-wasm-bindgen as a JS **Map**, not a plain object:
 * `serde_json::Value` without `preserve_order` is a BTreeMap, and a Rust map
 * maps to `Map`. Every `out.ok` in JavaScript was `undefined`, and the failure
 * looked like a broken parser rather than a broken boundary. `cargo test` was
 * green throughout.
 *
 * This file is the boundary check. It loads the real built .wasm and asserts
 * the shape JavaScript actually receives.
 */

type CoverageOut = {
  ok: boolean;
  stats?: {
    overallCoverage: number | null;
    totalFiles: number;
    touchedFiles: { path: string; linePct: number | null; branchPct: number | null }[];
    touchedFilesWithLowCoverage: { path: string }[];
  };
  atoms?: { id: string; kind: string; decisive: boolean }[];
  error?: string;
};

let parseCoverage: (json: string, pathsJson: string) => CoverageOut;

const REPORT = JSON.stringify({
  total: { lines: { total: 428, covered: 403, pct: 94.16 } },
  "src/auth/login.ts": {
    lines: { total: 45, covered: 45, pct: 100 },
    branches: { total: 10, covered: 10, pct: 100 },
  },
  "src/auth/refresh.ts": {
    lines: { total: 32, covered: 18, pct: 56.25 },
    branches: { total: 8, covered: 2, pct: 25 },
  },
  "src/unrelated.ts": { lines: { total: 100, covered: 100, pct: 100 } },
});

beforeAll(async () => {
  /*
   * The bytes, handed over directly.
   *
   * Loading by URL does not work here: vitest gives the WASM loader a `fetch`
   * that cannot read a `file://` URL, so `initWasmParser()` fails with
   * "fetch failed" and degrades to the TypeScript parser — which is correct
   * behaviour for the app and useless for testing the WASM path. (That
   * degradation is why the other 161 tests pass without ever touching WASM.)
   *
   * `node:fs` works at runtime; this package's tsconfig simply has
   * `"types": []`, so the inline directive below supplies the module's types
   * without adding @types/node to a package that deliberately has none.
   */
  const mod = await import("../pkg/proofline_evidence_parser.js");
  const wasm = readFileSync(new URL("../pkg/proofline_evidence_parser_bg.wasm", import.meta.url));
  await (mod.default as (o: { module_or_path: Uint8Array }) => Promise<unknown>)({
    module_or_path: new Uint8Array(wasm),
  });
  parseCoverage = mod.parse_coverage_report as typeof parseCoverage;
});

describe("the coverage wasm boundary", () => {
  it("returns a plain object, not a Map", () => {
    /*
     * The regression this file exists for. A Map is truthy and has the right
     * keys, so `Object.keys(out)` is `[]` and `out.ok` is `undefined` — a
     * failure that reads as "the parser returned nothing".
     */
    const out = parseCoverage(REPORT, JSON.stringify(["src/auth/refresh.ts"]));
    expect(out).not.toBeInstanceOf(Map);
    expect(Object.keys(out).length).toBeGreaterThan(0);
    expect(out.ok).toBe(true);
  });

  it("survives with camelCase field names the TS schemas expect", () => {
    // serde renames are the second silent failure mode: `overall_coverage`
    // would be present and `overallCoverage` undefined.
    const out = parseCoverage(REPORT, JSON.stringify(["src/auth/refresh.ts"]));
    expect(out.stats?.overallCoverage).toBeCloseTo(94.16, 2);
    expect(out.stats?.totalFiles).toBe(3);
    const first = out.stats?.touchedFiles[0];
    expect(first?.linePct).toBeCloseTo(56.25, 2);
    expect(first?.branchPct).toBeCloseTo(25, 2);
  });

  it("reports the gap through the boundary", () => {
    const out = parseCoverage(REPORT, JSON.stringify(["src/auth/refresh.ts"]));
    expect(out.stats?.touchedFilesWithLowCoverage.map((f) => f.path)).toEqual([
      "src/auth/refresh.ts",
    ]);
  });

  it("ships atoms with decisive false, on the far side of the boundary", () => {
    /*
     * The Rust test proves the MINT sets `decisive: false`. This proves the
     * flag survives serialisation — a `true` here would let a coverage atom be
     * cited as sole support for SUPPORTED, which the whole module forbids.
     */
    const out = parseCoverage(REPORT, JSON.stringify(["src/auth/login.ts", "src/auth/refresh.ts"]));
    expect(out.atoms?.length).toBeGreaterThan(0);
    expect(out.atoms?.every((a) => a.decisive === false)).toBe(true);
    expect(out.atoms?.some((a) => a.kind === "coverage_gap")).toBe(true);
  });

  it("returns a usable error object for unparseable input", () => {
    // `ok: false` must be a real boolean here too, or the UI's `if (!out.ok)`
    // branch never runs and a bad paste silently renders an empty panel.
    const out = parseCoverage("not json", "[]");
    expect(out.ok).toBe(false);
    expect(typeof out.error).toBe("string");
    expect(out.error).toContain("coverage_not_json");
  });
});
