import { defineConfig } from "vitest/config";

/**
 * The security package needs its own config, and its absence caused a genuinely
 * dangerous failure.
 *
 * Without this file, vitest walked up and used the repo-root config, which sets
 * `include: ["demo/**\/*.test.ts"]`. `tests/rules.test.ts` was therefore never
 * collected: `vitest run` reported "1 file, 19 skipped" and exited 0. That reads
 * in CI as a passing security suite. It was an empty suite.
 *
 * Worse, the same misconfiguration silently discarded every ad-hoc probe written
 * to diagnose it, so the diagnosis kept coming back "no output" and the root
 * cause stayed hidden behind a green check mark. A test runner that reports
 * success for tests it never ran is the single most expensive kind of tooling
 * bug in a security context.
 */
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The emulator is stateful and network-bound; parallel files would interleave
    // documents and produce failures that vanish on rerun.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
