import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Root Vitest config for the demo-level end-to-end suite.
 *
 * It lives at the repo root because the demo scenario spans three packages at
 * once — shared-types (budget), evidence-parser (counts) and firebase-layer
 * (prompts, guards). A per-package config would have to import across package
 * boundaries by relative path and would drift from what the app actually runs.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@proofline/shared-types": fileURLToPath(
        new URL("./packages/shared-types/src/index.ts", import.meta.url)
      ),
      "@proofline/firebase-layer": fileURLToPath(
        new URL("./packages/firebase-layer/src/index.ts", import.meta.url)
      ),
      "@proofline/evidence-parser": fileURLToPath(
        new URL("./packages/evidence-parser/src-ts/parse.ts", import.meta.url)
      ),
    },
  },
  test: {
    include: ["demo/**/*.test.ts"],
    environment: "node",
  },
});
