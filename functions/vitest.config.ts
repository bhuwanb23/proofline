import { defineConfig } from "vitest/config";

/**
 * Cloud Functions test config.
 *
 * Present for the same reason `packages/security/vitest.config.ts` is: a package
 * whose `test` script runs `vitest` with no config and no test directory reports
 * "no tests" and exits 0, which a CI pipeline reads as success. Naming the
 * include path explicitly means a deleted test file fails the run instead of
 * quietly reducing coverage to nothing.
 */
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
