import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The production-build verifier (Phase 2.5.1, step 6).
 *
 * The verifier is a guard, and an untested guard is the most dangerous kind of
 * code in a security suite: it reports PASS whether or not it works, and the
 * only person who finds out is whoever ships a debug token.
 *
 * Each test builds a tiny fake dist and asserts the exit code. That is the whole
 * contract — pass on a clean artifact, fail on a contaminated one — and it is
 * exactly what real deployments depend on.
 */

const script = join(process.cwd(), "..", "..", "scripts", "verify-production-build.mjs");

let dirs: string[] = [];

function makeDist(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "proofline-dist-"));
  dirs.push(root);
  const assets = join(root, "assets");
  mkdirSync(assets, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(assets, name), content);
  }
  return root;
}

function run(dist: string): { code: number; stderr: string; stdout: string } {
  try {
    const stdout = execFileSync("node", [script], {
      env: { ...process.env, PROOFLINE_DIST: dist },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const CLEAN = { "index.js": 'const k="6Lc-recAPTCHA-key";console.log("recaptcha ready");' };

describe("verify-production-build", () => {
  it("passes a clean artifact", () => {
    const { code } = run(makeDist(CLEAN));
    expect(code).toBe(0);
  });

  it("fails when the debug-token global is assigned", () => {
    /*
     * The realistic leak is not the token VALUE — it is the code path that reads
     * one. `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true` is a valid value that
     * makes the SDK print a fresh token to anyone who opens the console on the
     * hosted URL.
     */
    const { code, stderr } = run(
      makeDist({
        ...CLEAN,
        "index.js": `${CLEAN["index.js"]}\nself.FIREBASE_APPCHECK_DEBUG_TOKEN=true;`,
      })
    );
    expect(code).toBe(1);
    expect(stderr).toMatch(/FIREBASE_APPCHECK_DEBUG_TOKEN/);
  });

  it("fails when a bare UUID literal appears without reCAPTCHA context", () => {
    const { code, stderr } = run(
      makeDist({ "app.js": 'const t="11111111-2222-3333-4444-555555555555";' })
    );
    expect(code).toBe(1);
    expect(stderr).toMatch(/UUID/);
  });

  it("does not fail on a UUID in a chunk that mentions reCAPTCHA", () => {
    // Otherwise every reCAPTCHA-adjacent identifier becomes a false positive and
    // the check gets disabled.
    const { code } = run(
      makeDist({
        "app.js":
          'const site="6Lc-recaptcha";const id="11111111-2222-3333-4444-555555555555";void site;void id;',
      })
    );
    expect(code).toBe(0);
  });

  it("fails when the artifact contains no attestation path at all", () => {
    // The other way a hosted deploy breaks: no reCAPTCHA reference means every
    // App Check-protected call 401s, and the failure looks like a permissions
    // bug rather than a build problem.
    const { code, stderr } = run(makeDist({ "index.js": "console.log('hello');" }));
    expect(code).toBe(1);
    expect(stderr).toMatch(/reCAPTCHA/);
  });

  it("fails when the env accessor survived into the bundle", () => {
    const { code, stderr } = run(
      makeDist({
        ...CLEAN,
        "index.js": `${CLEAN["index.js"]}\nimport.meta.env.VITE_APPCHECK_DEBUG_TOKEN;`,
      })
    );
    expect(code).toBe(1);
    expect(stderr).toMatch(/VITE_APPCHECK_DEBUG_TOKEN/);
  });

  it("exits 1 rather than crashing when the dist directory is missing", () => {
    // A crash and a failure both exit non-zero, but a crash prints a stack trace
    // that reads as tooling breakage. CI should say what is wrong.
    const { code, stderr } = run(join(tmpdir(), "proofline-does-not-exist"));
    expect(code).toBe(1);
    expect(stderr).toMatch(/does not exist/);
  });
});
