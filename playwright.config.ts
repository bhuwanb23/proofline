import { defineConfig, devices } from "@playwright/test";

/**
 * Phase 2.6.4 — Playwright configuration.
 *
 * BASE URL is the Vite dev server, not Firebase Hosting: hosting needs a deploy,
 * a deploy needs a project, and a project needs credentials a CI run does not
 * have. A dev server is the same code and starts in ~2 s.
 *
 * BROWSER is Chromium only. Gemini Nano requires Chrome; the E2E tests exercise
 * the CLOUD path (Nano is never available in a headless runner), so testing
 * three engines would triple the runtime to prove that React renders the same
 * way three times.
 *
 * WORKERS = 1 and fullyParallel = false. The tests share a dev server and, in
 * the tests that reach Firebase, a single emulator-backed user. Parallel workers
 * would interleave their document writes and make a failure depend on the
 * schedule — the definition of a flaky suite.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  /*
   * One retry on CI only. A retry on a developer machine hides a real race; on
   * CI it absorbs the dev server's first-request compile, which is a genuine
   * environmental delay rather than a product bug.
   */
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: 60_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: "http://127.0.0.1:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },

  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],

  webServer: {
    command: "pnpm --filter @proofline/web dev --host 127.0.0.1 --port 5173",
    url: "http://127.0.0.1:5173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      /*
       * A deliberately ABSENT Firebase config.
       *
       * The app must survive this: `App.tsx` catches the failure and drops to
       * the auth screen with an error, and the auth screen offers demo mode.
       * That is the real behaviour a visitor with a misconfigured project sees,
       * and it is the only configuration a credential-free CI can run. What this
       * does NOT exercise is any path that writes to Firestore — see the note in
       * `e2e/README.md`.
       */
      VITE_FIREBASE_API_KEY: "",
      VITE_FIREBASE_PROJECT_ID: "",
    },
  },
});
