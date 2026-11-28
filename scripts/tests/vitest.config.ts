import { defineConfig } from "vitest/config";

/**
 * The repo's root vitest config belongs to the demo suite (`demo/**`), so a test
 * for a build script needs its own. Kept in this directory rather than at the
 * root to avoid widening the demo suite's include glob and silently pulling
 * these into `pnpm test`.
 */
export default defineConfig({
  test: { include: ["scripts/tests/**/*.test.mjs"], env: {} },
});
