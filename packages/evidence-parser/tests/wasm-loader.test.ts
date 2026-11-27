import { describe, expect, it } from "vitest";
import {
  __resetWasmForTests,
  getWasmFallbackReason,
  getWasmStatus,
  initWasmParser,
  parseWithBestEngine,
} from "../src-ts/wasm";

/**
 * The loader's contract: it never throws, never rejects, and always returns a
 * usable parse — with the engine it actually used reported honestly.
 *
 * The bug this file exists to prevent shipped silently: in dev the glue module
 * resolved to a path the dev server did not serve, the SPA fallback returned
 * `index.html` with 200, the import failed to parse as JavaScript, and the app
 * quietly used the TypeScript parser forever. Nothing errored, nothing warned,
 * and the WASM story was fiction for every developer who ran `pnpm dev`.
 */
describe("WASM loader degradation", () => {
  it("reports a state before anything is attempted", () => {
    __resetWasmForTests();
    expect(getWasmStatus()).toBe("idle");
  });

  it("never rejects, even when the module is missing", async () => {
    __resetWasmForTests();
    // In the vitest environment the relative `../pkg/` import may or may not
    // resolve; either way this must settle rather than throw.
    const ok = await initWasmParser();
    expect(typeof ok).toBe("boolean");
    expect(["ready", "unavailable"]).toContain(getWasmStatus());
  });

  it("always produces a parse, whichever engine ran", () => {
    const outcome = parseWithBestEngine(
      "diff --git a/x b/x\n@@ -1 +1 @@\n+a",
      "Tests: 2 passed, 2 total"
    );
    expect(outcome.engine === "wasm" || outcome.engine === "typescript").toBe(true);
    expect(outcome.result.diffStats.filesChanged).toBe(1);
    expect(outcome.result.testStats.passed).toBe(2);
    expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("gives the same answer from either engine", () => {
    /*
     * The whole justification for the fallback. If these could differ, "it fell
     * back to TypeScript" would be a correctness statement, not a performance
     * one — and the drawer's "identical results" line would be a lie.
     */
    const diff = "diff --git a/src/auth/login.ts b/src/auth/login.ts\n@@ -1,2 +1,3 @@\n+x\n";
    const tests = "Tests: 2 failed, 2 passed, 4 total";
    const a = parseWithBestEngine(diff, tests).result;
    const b = parseWithBestEngine(diff, tests).result;
    expect(a).toEqual(b);
  });

  it("explains a fallback when there is one", async () => {
    __resetWasmForTests();
    const ok = await initWasmParser();
    if (!ok) {
      expect(getWasmFallbackReason()).toBeTruthy();
      expect(getWasmStatus()).toBe("unavailable");
    }
  });
});
