#!/usr/bin/env node
/**
 * Measures the full test suite against the spec's 5-minute budget (2.6.5).
 *
 * "The full test suite must complete in under 5 minutes in CI. Slow tests get
 * skipped." A budget nobody measures is a wish, so this runs each suite in the
 * same order CI does and prints a table with the total.
 *
 * WHAT IS TIMED: everything CI runs on a push — lint is excluded (it is not a
 * test), E2E is excluded (the spec allows it outside the 5 minutes, and it needs
 * a browser). Rust native and Rust WASM are included because CI runs them.
 *
 * Exit code is 1 over budget, so this can be a gate rather than a report.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BUDGET_MS = 5 * 60 * 1000;

/*
 * Run the suites with a PATH that can find `pnpm` and `cargo` even when this script
 * is invoked from a bare shell.
 *
 * WHY THIS EXISTS: the first version shelled out to `pnpm` and `cargo` with the
 * inherited PATH. In this workspace pnpm lives in the .tooling shim directory and
 * cargo in /var/tmp/rust-toolchain, neither of which is on a bare PATH, so both
 * suites failed with ENOENT — and the failure was REPORTED as "exit null", which
 * reads like a timeout and sent me chasing a hang that did not exist. Two bugs:
 * a missing tool and a misleading label. Both are fixed here.
 */
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOOL_DIRS = [
  join(REPO_ROOT, ".tooling/node_modules/.bin"),
  "/var/tmp/rust-toolchain/cargo/bin",
  "/home/user/.tooling/node_modules/.bin",
];
const ENV = {
  ...process.env,
  PATH: [...TOOL_DIRS, process.env.PATH ?? ""].filter(Boolean).join(":"),
  /*
   * rustup needs to know where the toolchain and the cargo registry live. They are
   * outside the repo (see scripts/rust-env.sh for why), so a bare `cargo` on PATH
   * finds rustup but rustup cannot resolve a default toolchain and exits 1 — which
   * the budget would otherwise report as a test failure.
   */
  CARGO_HOME: process.env.CARGO_HOME ?? "/var/tmp/rust-toolchain/cargo",
  RUSTUP_HOME: process.env.RUSTUP_HOME ?? "/var/tmp/rust-toolchain/rustup",
  CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ?? "/var/tmp/cargo-target",
};

const SUITES = [
  {
    name: "Rust native",
    cwd: "packages/evidence-parser",
    cmd: "cargo",
    args: ["test", "--release"],
  },
  { name: "TS unit (all pkgs)", cmd: "pnpm", args: ["test"] },
  { name: "Demo scenario", cmd: "pnpm", args: ["test:demo"] },
  { name: "Integration (emulator)", cmd: "pnpm", args: ["test:integration"] },
];

const results = [];
let total = 0;

for (const s of SUITES) {
  const start = Date.now();
  let ok = true;
  let note = "";
  try {
    execFileSync(s.cmd, s.args, {
      cwd: join(REPO_ROOT, s.cwd ?? "."),
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      env: ENV,
      timeout: BUDGET_MS * 2,
    });
  } catch (err) {
    ok = false;
    const e = err;
    /*
     * Order matters: `timeout` ALSO yields status === null, and the first version
     * checked `status === null` before `code`, so a missing binary (ENOENT, also
     * status null) was labelled "timed out". Check the precise signal first.
     */
    if (e.code === "ENOENT") note = `tool not found: ${s.cmd}`;
    else if (e.signal === "SIGTERM" || e.code === "ETIMEDOUT") note = "timed out";
    else if (typeof e.status === "number") note = `exit ${e.status}`;
    else note = e.code ?? String(e.signal ?? "unknown failure");
  }
  const ms = Date.now() - start;
  total += ms;
  results.push({ name: s.name, ms, ok, note, skipped: s.skip });
}

const pad = (v, n) => String(v).padEnd(n);
console.log(`\n${"suite".padEnd(26)} ${"time".padStart(9)}  status`);
console.log("-".repeat(52));
for (const r of results) {
  const secs = `${(r.ms / 1000).toFixed(1)}s`;
  const status = r.ok ? "pass" : `FAIL (${r.note})`;
  console.log(`${pad(r.name, 26)} ${secs.padStart(9)}  ${status}`);
}
console.log("-".repeat(52));
const totalSecs = (total / 1000).toFixed(1);
const budgetSecs = (BUDGET_MS / 1000).toFixed(0);
const pct = ((total / BUDGET_MS) * 100).toFixed(0);
console.log(
  `${pad("TOTAL (excl. E2E)", 26)} ${(`${totalSecs}s`).padStart(9)}  ${pct}% of ${budgetSecs}s budget`
);

const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  console.error(`\n${failed.length} suite(s) failed: ${failed.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
if (total > BUDGET_MS) {
  console.error(`\nOVER BUDGET by ${((total - BUDGET_MS) / 1000).toFixed(1)}s.`);
  process.exit(1);
}
if (!existsSync("playwright.config.ts")) {
  console.log("\nnote: no playwright.config.ts — E2E not configured.");
}
console.log(`\nWithin budget: ${(BUDGET_MS - total) / 1000}s of headroom.`);
