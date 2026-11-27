/**
 * The demo scenario.
 *
 * Kept in the repo, not in a slide, for one reason: the video must be
 * reproducible. If a judge asks "can you run that again?", the inputs that
 * produced the recording are versioned alongside the code that consumed them.
 *
 * This is also the fixture the end-to-end harness asserts against, so a parser
 * change that alters the demo's numbers fails CI before it fails a recording.
 */

export const DEMO_HANDOFF_TEXT =
  "Auth module is complete and production-ready. All unit tests are passing with 94% coverage. The refresh token rotation has been implemented and tested. Deployed to staging environment. Code reviewed and approved by the team lead.";

export const DEMO_DIFF_TEXT = `diff --git a/src/auth/login.ts b/src/auth/login.ts
index abc123..def456 100644
--- a/src/auth/login.ts
+++ b/src/auth/login.ts
@@ -1,8 +1,12 @@
+import { validateUser } from './validation';
+
 export async function login(credentials: Credentials): Promise<Session> {
+  validateUser(credentials);
   const user = await db.users.findByEmail(credentials.email);
   if (!user) throw new AuthError('User not found');
   return createSession(user);
 }

diff --git a/src/auth/session.ts b/src/auth/session.ts
index 111111..222222 100644
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -1,5 +1,8 @@
 export function createSession(user: User): Session {
   return {
     userId: user.id,
+    createdAt: Date.now(),
     expiresAt: Date.now() + SESSION_DURATION,
   };
 }`;

export const DEMO_TEST_OUTPUT = ` PASS  src/auth/login.test.ts
 FAIL  src/auth/refresh.test.ts
   ● refresh token rotation › should rotate token on each request
     Expected: new token to be different from old token
     Received: same token returned

 FAIL  src/auth/session.test.ts
   ● session timeout › should expire after SESSION_DURATION
     Timeout: test exceeded 5000ms

 PASS  src/auth/validation.test.ts

Tests:       2 failed, 2 passed, 4 total
Test Suites: 2 failed, 2 passed, 4 total`;

/** What the demo must demonstrate. Asserted by the harness. */
export const DEMO_EXPECTATIONS = {
  diff: { filesChanged: 2, insertions: 4, deletions: 0, modules: ["auth"] },
  tests: { passed: 2, failed: 2, total: 4 },
  failedNamesContain: ["refresh token rotation", "session timeout"],
} as const;
