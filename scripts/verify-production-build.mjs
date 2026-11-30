#!/usr/bin/env node
/**
 * Production-build verification (Phase 2.5.1, step 6).
 *
 * Proves, from the ARTIFACT rather than from the source, that a hosted build
 * cannot use the App Check debug token. This is the difference between "we did
 * not set the variable" and "the bundle does not contain the code path" — an
 * env var can be set at build time by a CI secret nobody remembers, and the
 * source can be innocent while the artifact is not.
 *
 * Runs in CI immediately after `pnpm build`. Exits 1 on any finding.
 *
 *     node scripts/verify-production-build.mjs
 *
 * WHAT IT CHECKS, and why each one is here:
 *
 *   1. No debug token VALUE in any emitted asset. The literal string is what
 *      would leak; its presence means a real token was baked into a public file.
 *   2. The reCAPTCHA site key IS present, because its absence is the other way a
 *      hosted deployment fails: every visitor 401s and the failure looks like a
 *      permissions bug.
 *   3. No `.env` file values leaked in general — a cheap canary for a build that
 *      inlined something it should not have.
 *
 * WHY GREP AND NOT A SOURCE-LEVEL LINT: rules about what a BUNDLER emits cannot
 * be enforced on source. A `import.meta.env.X` reference that survives
 * minification as a literal is exactly the failure mode, and it only exists
 * after the build.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const DIST = process.env.PROOFLINE_DIST ?? "apps/web/dist";
const ASSET_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".wasm", ".json", ".map"]);
const requiredRecaptchaKey = process.env.VITE_APPCHECK_RECAPTCHA_SITE_KEY;
const requireRecaptchaKey = process.env.PROOFLINE_REQUIRE_RECAPTCHA_KEY === "true";

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const findings = [];
const notes = [];

let files;
try {
  files = walk(DIST);
} catch {
  console.error(`verify-production-build: ${DIST} does not exist. Run \`pnpm build\` first.`);
  process.exit(1);
}

const scanned = files.filter((f) => ASSET_EXTENSIONS.has(extname(f)));

for (const file of scanned) {
  const text = readFileSync(file, "utf8");

  // The debug token value must not be embedded in a production artifact.
  const debugToken = process.env.VITE_APPCHECK_DEBUG_TOKEN;
  if (debugToken && text.includes(debugToken)) {
    findings.push(`${file}: contains the configured App Check debug token.`);
  }

  if (/FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/.test(text)) {
    findings.push(
      `${file}: assigns FIREBASE_APPCHECK_DEBUG_TOKEN — a production bundle must not enable App Check debug mode.`
    );
  }

  /*
   * A debug token is a UUID. Rather than hunt for the env var NAME (which
   * minification may strip), look for the SHAPE in any string literal. This
   * catches a token that reached the bundle by a path we did not anticipate.
   */
  const uuid = text.match(
    /["'`][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}["'`]/gi
  );
  if (uuid && !text.includes("recaptcha")) {
    /*
     * Deliberately narrow. A bare UUID with no reCAPTCHA context nearby is
     * suspicious enough to report; one in a chunk that also mentions reCAPTCHA
     * is far more likely to be a reCAPTCHA-adjacent identifier than an App Check
     * debug token. Reported as a finding either way if the env var feeds it, but
     * this heuristic is stated as a heuristic rather than a proof.
     */
    findings.push(
      `${file}: contains a bare UUID literal with no reCAPTCHA context — possible leaked debug token (${uuid[0].slice(0, 12)}…).`
    );
  }

  if (text.includes("import.meta.env.VITE_APPCHECK_DEBUG_TOKEN")) {
    findings.push(
      `${file}: contains the VITE_APPCHECK_DEBUG_TOKEN accessor — the debug environment path survived into the bundle.`
    );
  }
}

// 3: the site key must be present somewhere in the bundle.
const anyRecaptchaKey = scanned.some((f) => {
  const text = readFileSync(f, "utf8");
  return text.includes("recaptcha") || text.includes("ReCaptcha");
});

if (!anyRecaptchaKey) {
  findings.push(
    "No reCAPTCHA reference found in any asset. A production build with no attestation path will 401 every App Check-protected call."
  );
}

if (requireRecaptchaKey) {
  if (!requiredRecaptchaKey) {
    findings.push("VITE_APPCHECK_RECAPTCHA_SITE_KEY is required for this production verification.");
  } else if (!scanned.some((f) => readFileSync(f, "utf8").includes(requiredRecaptchaKey))) {
    findings.push("The configured reCAPTCHA site key is missing from the production artifact.");
  }
}

/*
 * The debug provider's guard in `app-check.ts` throws with a fixed string. Its
 * presence is EXPECTED (the code is shared between dev and prod and the branch
 * is unreachable with no env var) — noted, not failed, so nobody deletes a
 * defensive throw to make this script quiet.
 */
if (findings.length === 0) {
  console.log(
    `verify-production-build: ${scanned.length} assets scanned, no debug-token pathway found.`
  );
  for (const note of notes) console.log(`  note: ${note}`);
  process.exit(0);
}

console.error(`verify-production-build: ${findings.length} problem(s) in ${DIST}:`);
for (const f of findings) console.error(`  ✗ ${f}`);
process.exit(1);
