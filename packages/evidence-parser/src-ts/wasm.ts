import type { ParsedEvidence } from "./parse";

/** Vite injects `import.meta.env`; it is absent under plain Node (tests). */
declare global {
  interface ImportMeta {
    env?: { DEV?: boolean };
  }
}
import { parseEvidence } from "./parse";

/**
 * WASM loader with mandatory graceful degradation (Phase 2.1, category D).
 *
 * The rule from the spec: if the WASM parser fails for any reason, continue with
 * the TypeScript parser and say so in the drawer. It never blocks the run,
 * because the TS implementation is the *reference* — the Rust port exists only
 * to be faster, and its output is asserted byte-identical against the TS one by
 * `tests/parity.test.ts`. A failure to load it therefore costs nothing but a
 * few milliseconds, which is exactly why the degradation is honest rather than
 * apologetic.
 *
 * Load states are explicit so the diagnostics screen can report the truth:
 *
 *   idle        nothing attempted
 *   loading     dynamic import in flight
 *   ready       WASM initialised and answering
 *   unavailable any failure — the TS parser is standing in
 */

export type WasmStatus = "idle" | "loading" | "ready" | "unavailable";

export interface ParseOutcome {
  result: ParsedEvidence;
  /** Which implementation produced it. Surfaced in the evidence drawer. */
  engine: "wasm" | "typescript";
  /** ms spent in the parser, for the performance baseline (Phase 2.4). */
  durationMs: number;
  /** Why WASM was skipped, when it was. */
  fallbackReason: string | null;
}

interface WasmModule {
  default: (opts?: { module_or_path: string | URL | Uint8Array }) => Promise<unknown>;
  parse_evidence: (diff: string, test: string) => ParsedEvidence;
  version: () => string;
}

let status: WasmStatus = "idle";
let module: WasmModule | null = null;
let fallbackReason: string | null = null;

/**
 * A module that fails once will fail every time in the same page load, so the
 * negative result is cached. Retrying a 404 on every keystroke-priced parse
 * would add a network round-trip to a function that must be fast.
 */
let initPromise: Promise<boolean> | null = null;

export function getWasmStatus(): WasmStatus {
  return status;
}

export function getWasmFallbackReason(): string | null {
  return fallbackReason;
}

/**
 * Timeout for the dynamic import.
 *
 * Separate from the model-init timeout: a WASM fetch from the same origin is
 * either fast or broken. Three seconds is long enough for a cold cache on a
 * slow connection and short enough that a user does not watch a frozen form.
 */
const WASM_INIT_TIMEOUT_MS = 3_000;

/**
 * Initialises the WASM parser. Safe to call many times; the work happens once.
 *
 * Returns whether WASM is usable, never rejects. Callers that want the reason
 * should read `getWasmFallbackReason()`.
 */
export function initWasmParser(): Promise<boolean> {
  if (initPromise) return initPromise;

  status = "loading";
  initPromise = (async () => {
    try {
      // The port is resolvable at runtime only — a Vite `?url` import would make
      // the build fail on a checkout that has not run `build:wasm`, and the
      // whole point of this file is to survive that.
      /*
       * The specifier is assembled at runtime and marked `@vite-ignore` so
       * Rollup leaves it alone.
       *
       * A literal `import("../pkg/...js")` makes the bundler pull the entire
       * generated `pkg/` directory into the module graph, including the 108 kB
       * base64-inlined wasm glue, and the production build died with exit 137
       * (out of memory) on a 2 GB machine. The module must not be part of the
       * static graph: it is optional by design, and a checkout that never ran
       * `build:wasm` has to build fine.
       */
      /*
       * The URL differs between dev and production, and getting it wrong fails
       * in the most misleading way possible.
       *
       * Production: Vite emits the module and the .wasm as hashed assets and
       * rewrites both `new URL(...)` calls. The relative URL below is correct.
       * Verified in the build output as
       *   assets/proofline_evidence_parser-*.js (9.72 kB)
       *   assets/proofline_evidence_parser_bg-*.wasm (107.84 kB)
       *
       * Dev: there is no build step, so `new URL("../pkg/...", import.meta.url)`
       * resolves to this package's real path on disk. The dev server only serves
       * files under the project root, so the request fell through to the SPA
       * fallback and returned `index.html` with 200 OK — the module then failed
       * to parse as JavaScript and the app silently used the TypeScript parser
       * forever. `/@fs/` is Vite's escape hatch for exactly this case, and it
       * serves the .wasm with the correct `application/wasm` content type.
       */
      const isDev = import.meta.env?.DEV === true;
      const wasmGlueUrl = isDev
        ? new URL("../pkg/proofline_evidence_parser.js", import.meta.url).href.replace(
            /^file:\/\//,
            "/@fs/"
          )
        : new URL("../pkg/proofline_evidence_parser.js", import.meta.url).href;
      const mod = (await withTimeout(
        import(/* @vite-ignore */ /* @vite-warn-ignore */ wasmGlueUrl),
        WASM_INIT_TIMEOUT_MS,
        "WASM module import timed out"
      )) as WasmModule;

      // In dev the glue module derives its own .wasm URL from its own
      // `import.meta.url`, which is already `/@fs/...` at that point, so passing
      // a path explicitly would fight it. In production the explicit hashed URL
      // is what lets Rollup emit the asset.
      const wasmPath = isDev
        ? undefined
        : new URL("../pkg/proofline_evidence_parser_bg.wasm", import.meta.url).href;

      await withTimeout(
        mod.default(wasmPath ? { module_or_path: wasmPath } : undefined),
        WASM_INIT_TIMEOUT_MS,
        "WASM instantiation timed out"
      );

      module = mod;
      status = "ready";
      fallbackReason = null;
      return true;
    } catch (err) {
      status = "unavailable";
      fallbackReason = err instanceof Error ? err.message : String(err);
      // info, not error: the app is fully functional. A console error here
      // would violate the "no console errors" success condition for a
      // condition that is not an error.
      console.info(
        `[proofline] WASM parser unavailable, using TypeScript parser: ${fallbackReason}`
      );
      return false;
    }
  })();

  return initPromise;
}

/**
 * Parses with the best available engine.
 *
 * Never throws. If the WASM module is loaded but throws mid-parse (a Rust panic,
 * a serde failure), that is caught here and the TS parser handles the input —
 * one bad input must not take down the run, and the TS parser is a complete
 * implementation rather than a degraded one.
 */
/**
 * Node-only seam for the perf harness (Phase 2.4).
 *
 * The browser path resolves the module through `fetch` + `new URL(...)`, neither
 * of which means anything in Node. Rather than fork the loader, the harness
 * instantiates the module with `WebAssembly` directly and injects it here, so
 * both paths parse through the SAME code and the measurement is of the engine
 * and not of a test double.
 *
 * Not exported from the package's public surface: it exists for
 * `scripts/perf-baseline.ts` and the loader tests.
 */
export function __installWasmModuleForTest(mod: WasmModule | null): void {
  module = mod;
  status = mod ? "ready" : "unavailable";
  fallbackReason = mod ? null : "injected as unavailable";
  initPromise = mod ? Promise.resolve(true) : null;
}

export function parseWithBestEngine(diffText: string, testOutput: string): ParseOutcome {
  const started = now();

  if (module && status === "ready") {
    try {
      const result = module.parse_evidence(diffText, testOutput);
      if (isPlausible(result)) {
        return {
          result,
          engine: "wasm",
          durationMs: now() - started,
          fallbackReason: null,
        };
      }
      // Structurally wrong output from a module we trust is worse than no
      // module: fall back and remember why.
      fallbackReason = "WASM returned an unexpected shape";
      status = "unavailable";
      module = null;
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : "WASM threw during parse";
      status = "unavailable";
      module = null;
    }
  }

  const result = parseEvidence(diffText, testOutput);
  return {
    result,
    engine: "typescript",
    durationMs: now() - started,
    fallbackReason,
  };
}

/**
 * Shape check on WASM output — Principle 3, applied to our own binary.
 *
 * Deliberately shallow: a full zod parse would double the cost of every call for
 * a module whose output is already verified against the reference by the parity
 * gate. This catches the catastrophic cases (null, missing stats, NaN counts)
 * without re-validating arithmetic the parity tests already own.
 */
function isPlausible(value: unknown): value is ParsedEvidence {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ParsedEvidence>;
  if (!candidate.diffStats || !candidate.testStats) return false;
  if (typeof candidate.diffStats.filesChanged !== "number") return false;
  if (Number.isNaN(candidate.diffStats.filesChanged)) return false;
  if (!Array.isArray(candidate.parseErrors)) return false;
  return true;
}

function now(): number {
  // `performance` exists in every browser and in Node 16+; the fallback keeps
  // this file importable from a shell that has neither.
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

/** Test seam. */
export function __resetWasmForTests(): void {
  status = "idle";
  module = null;
  fallbackReason = null;
  initPromise = null;
}

/* ------------------------------------------------------------------ */
/* 3.5.3 — coverage through the same boundary                          */
/* ------------------------------------------------------------------ */

/** The shape `coverage.rs` returns, as JavaScript receives it. */
export interface CoverageModuleResult {
  ok: boolean;
  stats?: unknown;
  atoms?: unknown[];
  error?: string;
}

/**
 * Runs the coverage parser in WASM, returning null when WASM is unavailable.
 *
 * Returns null rather than throwing, and rather than falling back to a second
 * TypeScript implementation. That asymmetry with `parseWithBestEngine` is
 * deliberate: the diff/test parser has a TS reference because it predates the
 * WASM port and the two are held equal by a parity gate. Coverage has no TS
 * reference, so a silent TS fallback would be a DIFFERENT implementation
 * producing different numbers with no parity test — the exact silent
 * disagreement the parity gate exists to prevent.
 *
 * So: WASM or nothing. Nothing means the coverage panel does not render, which
 * is honest — the user is not shown numbers that came from nowhere.
 */
export function parseCoverageWithWasm(
  coverageJson: string,
  diffFilePaths: string[]
): CoverageModuleResult | null {
  if (!module || status !== "ready") return null;

  const mod = module as WasmModule & {
    parse_coverage_report?: (json: string, paths: string) => CoverageModuleResult;
  };
  if (typeof mod.parse_coverage_report !== "function") return null;

  try {
    /*
     * Plain-object check, not just a truthiness check. serde-wasm-bindgen turns
     * a Rust map into a JS Map, and a Map is truthy with the right keys but no
     * own properties — `out.ok` is `undefined` and the panel renders empty.
     * That regression already happened once; this guard is the second line of
     * defence behind `coverage-wasm-boundary.test.ts`.
     */
    const out = mod.parse_coverage_report(coverageJson, JSON.stringify(diffFilePaths));
    if (out instanceof Map) return null;
    if (typeof out !== "object" || out === null) return null;
    if (typeof out.ok !== "boolean") return null;
    return out;
  } catch {
    // A malformed report is a user pasting the wrong file, not a crash.
    return null;
  }
}
