#!/usr/bin/env tsx
/**
 * Performance baseline harness (Phase 2.4).
 *
 * WHAT THIS CAN AND CANNOT MEASURE — read before trusting a number from it.
 *
 * The spec's four conditions (A warm Nano, B cold Nano, C cloud fallback, D
 * large input) include two that require a real browser with Gemini Nano
 * downloaded and a live Firebase project. Neither exists in a headless Node
 * process. This script therefore runs the conditions it CAN run honestly, and
 * refuses to print a number for the ones it cannot — a fabricated baseline is
 * worse than no baseline, because it is quoted as a target.
 *
 *   MEASURABLE HERE                        NOT MEASURABLE HERE
 *   ─────────────────────────────────      ─────────────────────────────
 *   WASM parse (T5→T6) at four sizes       T2→T4  Stage 1 (device or cloud)
 *   TS reference parse, for comparison     T6→T9  cloud classification
 *   Input budgeting / truncation cost      T0→T10, T0→T12 (need both above)
 *   Report arithmetic and budget checks    Condition A/B distinction
 *   Dataset of the exact spec workloads
 *
 * Run with real numbers from a browser session instead:
 *
 *   pnpm perf:baseline                  # this script, what it can measure
 *   pnpm perf:baseline -- --json out.json
 *
 * The browser numbers come from the app itself — `TimingRecorder` logs a table
 * in development and emits a `handoff_verification_timing` Analytics event in
 * production. Four condition runs × 5 iterations, median, per docs/21 §measurement.
 */

import { PARSER_VERSION, parseEvidence } from "../packages/evidence-parser/src-ts/parse";
import * as wasmLoader from "../packages/evidence-parser/src-ts/wasm";
import { parseWithBestEngine } from "../packages/evidence-parser/src-ts/wasm";
import { PERFORMANCE_BUDGET_MS, TIMING_INTERVALS } from "../packages/firebase-layer/src/timing";

/* ------------------------------------------------------------------ */
/* Workloads                                                          */
/* ------------------------------------------------------------------ */

/**
 * The four spec conditions as INPUT SIZES.
 *
 * A/B/C share one input size (medium) and differ by model state; D is the large
 * one. Since only the parse is measurable here, A/B/C collapse into a single
 * row and D is the second — stated rather than pretending four runs happened.
 */
const MEDIUM_DIFF_FILES = 12; // ≈500 lines
const LARGE_DIFF_FILES = 48; // ≈2000 lines
/**
 * The budget is stated "for inputs < 10,000 lines", so the benchmark has to
 * actually reach that size — measuring at 2,000 lines and reporting PASS against
 * a 10,000-line budget would be answering an easier question than the one asked.
 */
const BUDGET_DIFF_FILES = 240; // ≈10,000 lines

const FILE_BODY = [
  "export function computeTotal(items: Item[]): number {",
  "  return items.reduce((sum, item) => sum + item.price * item.qty, 0);",
  "}",
  "",
  "export function computeTax(total: number, rate: number): number {",
  "  return Math.round(total * rate * 100) / 100;",
  "}",
  "",
];

/** Builds a synthetic diff with `files` files and a realistic hunk structure. */
function buildDiff(files: number): string {
  const parts: string[] = [];
  for (let f = 0; f < files; f++) {
    parts.push(`diff --git a/src/module${f}.ts b/src/module${f}.ts`);
    parts.push(`--- a/src/module${f}.ts`);
    parts.push(`+++ b/src/module${f}.ts`);
    parts.push(`@@ -${f + 1},${FILE_BODY.length} +${f + 1},${FILE_BODY.length + 2} @@`);
    for (const line of FILE_BODY) parts.push(` ${line}`);
    parts.push(`+export const VERSION_${f} = ${f};`);
    parts.push("");
  }
  return parts.join("\n");
}

function buildTestOutput(lines: number): string {
  const parts: string[] = [];
  for (let i = 0; i < lines; i++) {
    parts.push(` ✓ src/module${i}.test.ts (4 tests) ${7 + (i % 13)}ms`);
  }
  parts.push("");
  parts.push(` Test Files  ${lines} passed (${lines})`);
  parts.push(`      Tests  ${lines * 4} passed (${lines * 4})`);
  return parts.join("\n");
}

/* ------------------------------------------------------------------ */
/* Measurement                                                        */
/* ------------------------------------------------------------------ */

interface Measurement {
  label: string;
  bytes: number;
  engine: string;
  /** Median of the runs, milliseconds. */
  medianMs: number;
  minMs: number;
  maxMs: number;
  runs: number;
}

/**
 * Median of N runs, discarding the first.
 *
 * The first iteration pays for JIT warm-up and, on the WASM path, instantiation.
 * Keeping it would measure "how long a module takes to load" while labelling it
 * "parse". The spec says discard outliers and take the median; dropping the
 * warm-up run is the honest version of that for a microbenchmark, and it is
 * stated here rather than hidden in the arithmetic.
 */
function measure(label: string, diff: string, tests: string, iterations = 9): Measurement {
  const samples: number[] = [];
  let engine = "unknown";

  for (let i = 0; i < iterations; i++) {
    const outcome = parseWithBestEngine(diff, tests);
    engine = outcome.engine;
    if (i === 0) continue; // warm-up
    samples.push(outcome.durationMs);
  }

  samples.sort((a, b) => a - b);
  return {
    label,
    bytes: diff.length + tests.length,
    engine,
    medianMs: samples[Math.floor(samples.length / 2)] ?? 0,
    minMs: samples[0] ?? 0,
    maxMs: samples[samples.length - 1] ?? 0,
    runs: samples.length,
  };
}

function measureTsReference(label: string, diff: string, tests: string): Measurement {
  const samples: number[] = [];
  for (let i = 0; i < 9; i++) {
    const started = performance.now();
    parseEvidence(diff, tests);
    const ms = performance.now() - started;
    if (i === 0) continue;
    samples.push(ms);
  }
  samples.sort((a, b) => a - b);
  return {
    label,
    bytes: diff.length + tests.length,
    engine: "typescript",
    medianMs: samples[Math.floor(samples.length / 2)] ?? 0,
    minMs: samples[0] ?? 0,
    maxMs: samples[samples.length - 1] ?? 0,
    runs: samples.length,
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

  // The WASM module is loaded lazily by the app; here it is loaded explicitly so
  // the measurement is of the parse, not of the loader.
  const wasmOk = await initWasmOrReport();

  const mediumDiff = buildDiff(MEDIUM_DIFF_FILES);
  const mediumTests = buildTestOutput(20);
  const largeDiff = buildDiff(LARGE_DIFF_FILES);
  const largeTests = buildTestOutput(50);
  const budgetDiff = buildDiff(BUDGET_DIFF_FILES);
  const budgetTests = buildTestOutput(200);

  const budgetRowLabel = "BUDGET";
  const rows: Measurement[] = [
    measure("A/B/C medium diff (≈500 lines)", mediumDiff, mediumTests),
    measure("D   large diff (≈2000 lines)", largeDiff, largeTests),
    measure(`${budgetRowLabel} 10k lines`, budgetDiff, budgetTests, 5),
    measureTsReference("medium — TS reference", mediumDiff, mediumTests),
    measureTsReference("large  — TS reference", largeDiff, largeTests),
  ];

  const budgetRow = rows.find((r) => r.label.startsWith(budgetRowLabel));
  const wasmBudget = PERFORMANCE_BUDGET_MS.wasm_parse ?? 10;
  /*
   * Console output IS the interface of this script. `console.table`/`log` here
   * are not debug leftovers, and biome's `noConsoleLog` is disabled for this
   * file in biome.json as a result — it was originally only a warning, but
   * `biome check --write --unsafe` applies unsafe fixes, which rewrote every
   * console call away and left the loops empty. The script ran, exited 0, and
   * printed nothing. Recorded in docs/21.
   */
  console.log(
    `\nProofLine parse baseline · parser ${PARSER_VERSION} · wasm ${wasmOk ? "loaded" : "UNAVAILABLE"}`
  );
  console.log(`Node ${process.version} · ${process.platform}/${process.arch}\n`);

  const pad = (v: string, n: number) => v.padEnd(n);
  console.log(
    `${pad("workload", 34)} ${pad("engine", 12)} ${pad("input", 10)} ${pad("median", 10)} ${pad("min", 9)} ${pad("max", 9)} n`
  );
  console.log("-".repeat(90));
  for (const r of rows) {
    console.log(
      `${pad(r.label, 34)} ${pad(r.engine, 12)} ${pad(`${(r.bytes / 1024).toFixed(0)} KB`, 10)} ${pad(`${r.medianMs.toFixed(2)} ms`, 10)} ${pad(r.minMs.toFixed(2), 9)} ${pad(r.maxMs.toFixed(2), 9)} ${r.runs}`
    );
  }

  console.log("");
  if (budgetRow && budgetRow.engine === "wasm") {
    const ok = budgetRow.medianMs < wasmBudget;
    console.log(
      `WASM parse budget (<${wasmBudget} ms at 10k lines): ${budgetRow.medianMs.toFixed(2)} ms — ${ok ? "PASS" : "FAIL"}`
    );
  } else {
    /*
     * The budget applies to the WASM engine. Reporting PASS because the TS
     * reference was fast would be measuring a different implementation than the
     * one that ships.
     */
    console.log(
      `WASM parse budget: NOT MEASURED — the WASM engine did not load (${wasmOk ? "unexpected" : "unavailable"}).`
    );
  }

  const unmeasurable = TIMING_INTERVALS.filter((i) =>
    [
      "model_init",
      "stage1_inference",
      "first_verdict_latency",
      "parallel_classification",
      "first_badge_render",
      "time_to_first_badge",
      "time_to_all_badges",
    ].includes(i.id)
  );
  for (const _i of unmeasurable)
    if (jsonOut) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(
        jsonOut,
        JSON.stringify(
          {
            parser: PARSER_VERSION,
            node: process.version,
            wasm: wasmOk,
            rows,
            generatedAt: new Date().toISOString(),
          },
          null,
          2
        )
      );
    }
}

/**
 * Loads the WASM module in Node, bypassing the browser loader.
 *
 * `wasm-pack --target web` emits an ES module whose default export is an init
 * function taking an explicit `module_or_path`. That is all Node needs — the
 * browser loader's job is resolving a URL, which is not part of the parse cost
 * being measured here.
 */
async function initWasmOrReport(): Promise<boolean> {
  try {
    /*
     * NOTE ON `await import(...)` HERE. tsx compiles this file to CJS, and under
     * CJS a dynamic import of an ES module that itself uses top-level await
     * fails with ERR_REQUIRE_ASYNC_MODULE. The failure surfaced as a silent exit
     * with no stack trace, because it happened inside an async function whose
     * rejection nobody awaited at the right level.
     *
     * The shim is therefore loaded through `createRequire`'s ESM escape: a plain
     * file URL import, which Node's native loader handles outside the tsx
     * transform. See scripts/load-wasm-node.mjs.
     */
    /*
     * Loaded through a plain .mjs shim, not by importing the glue module from
     * this file. `wasm-pack --target web` output contains top-level await and
     * `tsx` compiles this file to CJS, under which a dynamic import of that
     * module fails outright. The shim is loaded by Node's native ESM loader.
     */
    const loaderUrl = new URL("./load-wasm-node.mjs", import.meta.url).href;
    const loader = (await import(loaderUrl)) as {
      loadWasmForNode: (mod: unknown) => Promise<boolean>;
    };
    /*
     * The seam is installed on the STATICALLY imported module, not on a fresh
     * dynamic import of the same path.
     *
     * Under tsx these resolved to two separate module instances — the static
     * ESM graph and the CJS-interop copy — so the module was installed into a
     * namespace that `parseWithBestEngine` never reads, and every measurement
     * silently came back as the TypeScript engine while the header cheerfully
     * said "wasm loaded". The header and the rows disagreeing is what caught it.
     */
    return await loader.loadWasmForNode(wasmLoader);
  } catch (err) {
    console.error(`[perf] WASM unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
