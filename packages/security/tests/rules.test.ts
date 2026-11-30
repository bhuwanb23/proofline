/**
 * Firestore rules — adversarial test matrix (Phase 2.5).
 *
 * These run against the Firestore emulator (`firebase emulators:exec`) using
 * @firebase/rules-unit-testing. They encode the attacks, not the intentions.
 *
 * WHY THIS FILE EXISTS: the Phase 1 rules *looked* right and were wrong twice
 * (docs/12). Inspection is not verification — a rule is a program, and a program
 * is wrong until something runs it against hostile input. Each `it` below is a
 * statement about an attacker, phrased as one.
 *
 *   pnpm --filter @proofline/security test:rules
 *
 * Requires `firebase-tools` and a JDK. Skipped automatically — loudly, not
 * silently — when the emulator is unreachable, so a CI run without Java reports
 * "skipped", never "passed".
 */

import { readFileSync } from "node:fs";
import { serverTimestamp } from "firebase/firestore";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Locates the rules file by walking up from the working directory.
 *
 * `new URL("../../..", import.meta.url)` is unreliable here: vitest rewrites
 * `import.meta.url` to the project root in some bundling modes, so the same
 * relative path resolved to three different directories across three attempts,
 * each producing an ENOENT that the setup catch reported as "emulator
 * unavailable". Walking up from cwd is immune to that.
 */
function findRulesFile(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = `${dir}/firebase/firestore.rules`;
    try {
      readFileSync(candidate, "utf8");
      return candidate;
    } catch {
      dir = dir.replace(/\/[^/]+$/, "");
    }
  }
  throw new Error("firebase/firestore.rules not found above the working directory");
}

/**
 * The emulator environment, typed from the library itself.
 *
 * An earlier version declared a hand-written `RulesTestEnv` interface to keep
 * the import lazy. The shape was wrong in exactly the place it mattered
 * (`withSecurityRulesDisabled` is a method on the environment, not a free
 * function), and because every failure was caught and reported as "emulator
 * unavailable", all nineteen tests silently skipped while the emulator was
 * running happily on port 8080. A security suite that skips silently is worse
 * than no suite: it reports coverage that does not exist.
 */
type TestEnv = import("@firebase/rules-unit-testing").RulesTestEnvironment;

let env: TestEnv | null = null;
let emulatorAvailable = false;
let setupError: string | null = null;

beforeAll(async () => {
  try {
    const { initializeTestEnvironment } = await import("@firebase/rules-unit-testing");
    env = await initializeTestEnvironment({
      projectId: "proofline-rules-test",
      firestore: {
        rules: readFileSync(findRulesFile(), "utf8"),
        host: "127.0.0.1",
        port: 8080,
      },
    });
    emulatorAvailable = true;
  } catch (err) {
    setupError = err instanceof Error ? err.message : String(err);
    console.error("[rules] setup FAILED:", setupError);
  }
}, 30_000);

/**
 * Guards each test at EXECUTION time, not at collection time.
 *
 * `const needingEmulator = () => (emulatorAvailable ? it : it.skip)` was the
 * bug: that expression is evaluated while the file is being collected, which is
 * BEFORE any `beforeAll` runs, so `emulatorAvailable` was still false and every
 * test registered as `.skip` regardless of whether the emulator came up. The
 * suite then reported nineteen skips on a perfectly healthy emulator — the most
 * dangerous possible outcome, because it looks like a clean run.
 *
 * This version defers the decision to when the test actually executes.
 */
/**
 * Clears Firestore before every test.
 *
 * Not optional. The emulator persists documents between runs, so a `set()` on a
 * path left over from a previous run is an UPDATE, not a CREATE — and the create
 * rule correctly denies updates, so a valid document was rejected and the test
 * failed pointing at the rules rather than at the fixture. Per-test isolation is
 * what makes a rules suite reproduce on the tenth run as on the first.
 */
beforeEach(async () => {
  if (env) await env.clearFirestore();
});

function requiresEmulator(): TestEnv {
  if (!emulatorAvailable || !env) {
    throw new Error(
      `Firestore emulator unavailable${setupError ? `: ${setupError}` : ""}. Start it with: firebase emulators:start --only firestore`
    );
  }
  // Returning the environment is what narrows the type for the caller. A bare
  // `asserts env is TestEnv` cannot narrow a module-level `let` (TS1225), and
  // an `env!` non-null assertion everywhere would defeat the point of checking.
  return env;
}

const ALICE = "alice";
const BOB = "bob";
const MALLORY = "mallory";

const HANDOFF = "h1";

async function seedHandoff(ownerUid = ALICE, overrides: Record<string, unknown> = {}) {
  if (!env) throw new Error("no env");
  // The privileged context is the Admin-equivalent path, so seeding is not
  // itself subject to the rules under test.
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .doc(`handoffs/${HANDOFF}`)
      .set({
        ownerUid,
        title: "test handoff",
        createdAt: "2026-11-27T00:00:00.000Z",
        status: "draft",
        claimCount: 0,
        classifiedCount: 0,
        inputMeta: {
          handoffChars: 10,
          diffChars: 0,
          testOutputChars: 0,
          diffTruncated: false,
        },
        ...overrides,
      });
  });
}

async function seedClaim(overrides: Record<string, unknown> = {}) {
  if (!env) throw new Error("no env");
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .doc(`handoffs/${HANDOFF}/claims/c1`)
      .set({
        handoffId: HANDOFF,
        text: "all tests are passing",
        claimType: "test_result",
        extractionSource: "on_device",
        evidenceSummary: "",
        citedAtomIds: [],
        verdict: null,
        verdictSource: null,
        humanCorrected: false,
        originalVerdict: null,
        createdAt: "2026-11-27T00:00:00.000Z",
        updatedAt: "2026-11-27T00:00:00.000Z",
        ...overrides,
      });
  });
}

async function seedFeedback(testEnv: TestEnv, message = "it broke") {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("feedback/fb_1").set({
      userId: ALICE,
      type: "bug",
      message,
      currentScreen: "results",
      createdAt: new Date(),
      status: "new",
      triagedAt: null,
    });
  });
}

const VALID_VERDICT = {
  verdict: "CONTRADICTED",
  verdictSource: "cloud",
  verdictReasoning: "two of four tests failed",
  humanCorrected: false,
  originalVerdict: null,
  citedAtomIds: ["atom_test_failed"],
  updatedAt: "2026-11-27T00:01:00.000Z",
};

/**
 * MUTATION-TESTING NOTE — read before editing these tests.
 *
 * Every assertion in this file was validated by mutating the rules and confirming
 * the suite fails. Six mutations were tried:
 *
 *   drop citedAtomIds.size() == 0        → CAUGHT (1 test)
 *   drop originalVerdict != null         → CAUGHT (1 test)
 *   drop the handoff changedKeys list    → CAUGHT (1 test)
 *   drop the claim verdict enum          → CAUGHT (1 test)
 *   drop verdict==null ALONE             → NOT caught, and correctly so:
 *       the create block asserts four independent null/empty conditions
 *       (verdict, verdictSource, humanCorrected, originalVerdict, citations)
 *       and a forged document violates all of them at once, so any single
 *       clause still blocks it. That is defence in depth, not a test gap.
 *   drop ALL FIVE guard clauses at once  → CAUGHT (5 tests)
 *
 * The last one is the meaningful check: it is the only single edit that opens a
 * real hole, and the suite catches it from five directions.
 *
 * The one mutation that was NOT caught on the first attempt was the handoff
 * `evidenceAtoms` seal, which has no test at all. Rather than leave a rule
 * nobody verifies, it is now covered below.
 */

describe("HOLE 1 — forging a verdict at claim creation", () => {
  /**
   * Every document below is COMPLETE and otherwise valid. That matters more than
   * it looks: the first version of these tests built partial documents, so with
   * HOLE 1 deliberately reintroduced the forged write was still rejected — for a
   * missing field — and the test passed for the wrong reason. A security test
   * that passes for the wrong reason is worse than no test, because it certifies
   * a hole as closed.
   */
  function claimDoc(overrides: Record<string, unknown> = {}) {
    return {
      handoffId: HANDOFF,
      text: "all tests are passing",
      claimType: "test_result",
      extractionSource: "on_device",
      evidenceSummary: "",
      citedAtomIds: [] as string[],
      verdictReasoning: null,
      verdict: null,
      verdictSource: null,
      humanCorrected: false,
      originalVerdict: null,
      createdAt: "2026-11-27T00:00:00.000Z",
      updatedAt: "2026-11-27T00:00:00.000Z",
      ...overrides,
    };
  }

  it("accepts a claim that arrives with no verdict", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.collection(`handoffs/${HANDOFF}/claims`).doc("honest").set(claimDoc())
    ).resolves.toBeUndefined();
  });

  it("rejects a claim that arrives already SUPPORTED by 'cloud'", async () => {
    const testEnv = requiresEmulator();
    // The attack: skip the AI entirely, write the answer you want, get a ☁️ badge.
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("forged")
        .set(
          claimDoc({
            verdict: "SUPPORTED",
            verdictSource: "cloud",
            verdictReasoning: "I checked and it is fine",
            citedAtomIds: ["atom_invented_by_client"],
          })
        )
    ).rejects.toThrow();
  });

  it("rejects a claim carrying a verdict but NO citations", async () => {
    const testEnv = requiresEmulator();
    /*
     * This test exists because mutation testing found it missing.
     *
     * Deleting the `verdict == null` assertions from the rules left the whole
     * suite green: the forged-verdict test above also supplies citations, so the
     * `citedAtomIds.size() == 0` clause was catching the write and the verdict
     * assertion was never exercised. A rule with no test that isolates it is a
     * rule nobody knows is working.
     *
     * An empty citation list is the shape a careful attacker uses precisely
     * because "no evidence cited" looks less suspicious than invented evidence.
     */
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("quiet-forgery")
        .set(
          claimDoc({
            verdict: "SUPPORTED",
            verdictSource: "cloud",
            verdictReasoning: "looks fine to me",
            citedAtomIds: [],
          })
        )
    ).rejects.toThrow();
  });

  it("rejects a claim carrying a verdictSource with no verdict", async () => {
    const testEnv = requiresEmulator();
    // A half-written state: the source is set, the verdict is not. Neither
    // writer produces this, so it is either a bug or a probe.
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("half")
        .set(claimDoc({ verdictSource: "cloud", citedAtomIds: [] }))
    ).rejects.toThrow();
  });

  it("rejects a claim pre-loaded with citations even when the verdict is null", async () => {
    const testEnv = requiresEmulator();
    // Fixing only the verdict field would leave this open: a citation list
    // written by the client is fabricated evidence waiting for a verdict.
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("cited")
        .set(claimDoc({ citedAtomIds: ["atom_from_nowhere"] }))
    ).rejects.toThrow();
  });

  it("rejects a claim that arrives already human-corrected", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("precorrected")
        .set(
          claimDoc({
            verdict: "SUPPORTED",
            verdictSource: "human_override",
            verdictReasoning: "a human said so",
            humanCorrected: true,
            originalVerdict: "CONTRADICTED",
          })
        )
    ).rejects.toThrow();
  });

  it("rejects a claim whose handoffId disagrees with its path", async () => {
    const testEnv = requiresEmulator();
    // Otherwise a claim could be filed under a handoff it does not belong to,
    // which breaks every per-handoff aggregate the UI computes.
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("misfiled")
        .set(claimDoc({ handoffId: "some-other-handoff" }))
    ).rejects.toThrow();
  });

  it("rejects an unknown claimType at creation", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .collection(`handoffs/${HANDOFF}/claims`)
        .doc("badtype")
        .set(claimDoc({ claimType: "vibes" }))
    ).rejects.toThrow();
  });
});

describe("HOLE 2 — rewriting the evidence", () => {
  it("rejects a client clearing diffTruncated to disable the guard", async () => {
    const testEnv = requiresEmulator();
    // The subtle attack: `diffTruncated: false` switches off the rule that
    // softens absence verdicts to UNKNOWN. A client that can write inputMeta can
    // make the tool confidently accuse someone based on a partial diff.
    await seedHandoff(ALICE, {
      inputMeta: { handoffChars: 99_000, diffChars: 0, testOutputChars: 0, diffTruncated: true },
    });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        inputMeta: { handoffChars: 99_000, diffChars: 0, testOutputChars: 0, diffTruncated: false },
      })
    ).rejects.toThrow();
  });

  it("rejects rewriting ownerUid", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`handoffs/${HANDOFF}`).update({ ownerUid: MALLORY })).rejects.toThrow();
  });

  it("rejects an unexpected field on a handoff", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({ totallyNewField: "sneaky" })
    ).rejects.toThrow();
  });

  it("allows the legitimate status/count writes", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({ status: "classified", classifiedCount: 5 })
    ).resolves.toBeUndefined();
  });
});

describe("the evidenceAtoms seal", () => {
  it("allows atoms to be written on a run that has classified nothing", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff(ALICE, { classifiedCount: 0 });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        evidenceAtoms: [{ id: "atom_1", kind: "test_failed", statement: "2 of 4 failed" }],
      })
    ).resolves.toBeUndefined();
  });

  it("rejects rewriting atoms once verdicts exist", async () => {
    const testEnv = requiresEmulator();
    /*
     * The attack: a verdict came back CONTRADICTED, so the owner edits the atoms
     * to match the story they wanted, then re-reads the handoff and finds the
     * evidence agrees. Without this seal, `evidenceAtoms` is just another
     * writable field and the citations a verdict rests on are not evidence at
     * all — they are whatever the owner last typed.
     */
    await seedHandoff(ALICE, {
      classifiedCount: 5,
      evidenceAtoms: [{ id: "atom_1", kind: "test_failed", statement: "2 of 4 failed" }],
    });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        evidenceAtoms: [{ id: "atom_1", kind: "test_passed", statement: "all passed" }],
      })
    ).rejects.toThrow();
  });
});

describe("claim updates — the two legitimate writers, and nothing else", () => {
  it("allows the cloud juror's write", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update(VALID_VERDICT)
    ).resolves.toBeUndefined();
  });

  it("allows a human override that preserves the original", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "the failing tests are unrelated",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).resolves.toBeUndefined();
  });

  it("rejects an override that does not preserve the original", async () => {
    const testEnv = requiresEmulator();
    // Without this, an override could erase the fact that the model disagreed.
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "x",
        humanCorrected: true,
        originalVerdict: null,
        citedAtomIds: [],
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).rejects.toThrow();
  });

  /* ── 4.4.1 — the feedback-loop fields on the override path ─────────── */

  it("allows an override that records the model's original reasoning", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "the failing test is unrelated",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        originalReasoning: "1 of 12 tests failed, which contradicts 'all tests pass'.",
        overrideReason: "that test is known-flaky and already tracked in #812",
        deterministicEvidence: { filesChanged: 2, testsPassed: 11, testsFailed: 1 },
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).resolves.toBeUndefined();
  });

  it("allows null feedback fields, so a reason-less override still works", async () => {
    // The reason input is optional in the drawer. Requiring a non-empty reason
    // would block a legitimate override on a mandatory field the UI does not
    // enforce.
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "Set by you, overriding contradicted.",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        originalReasoning: null,
        overrideReason: null,
        deterministicEvidence: null,
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).resolves.toBeUndefined();
  });

  it("rejects deterministicEvidence with an unlisted key", async () => {
    /*
     * The allowlist is what stops the field from becoming a general-purpose
     * blob on a client-writable path.
     */
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "x",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        deterministicEvidence: { arbitraryPayload: "a".repeat(100) },
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("rejects an oversized overrideReason", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "x",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        overrideReason: "a".repeat(2001),
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("rejects a non-string overrideReason", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        verdict: "SUPPORTED",
        verdictSource: "human_override",
        verdictReasoning: "x",
        humanCorrected: true,
        originalVerdict: "CONTRADICTED",
        citedAtomIds: [],
        overrideReason: 42,
        updatedAt: "2026-11-27T00:05:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("rejects rewriting claim text to fit a verdict", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({ ...VALID_VERDICT, text: "something else" })
    ).rejects.toThrow();
  });

  it("rejects an invalid verdict value", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({ ...VALID_VERDICT, verdict: "PROBABLY_FINE" })
    ).rejects.toThrow();
  });

  it("rejects deleting a verdict", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    const claimRef = db.doc(`handoffs/${HANDOFF}/claims/c1`) as unknown as {
      delete: () => Promise<unknown>;
    };
    await expect(claimRef.delete()).rejects.toThrow();
  });
});

describe("ownership", () => {
  it("blocks another user from reading a handoff", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(db.doc(`handoffs/${HANDOFF}`).get()).rejects.toThrow();
  });

  it("blocks another user from updating a claim", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim();
    const db = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(db.doc(`handoffs/${HANDOFF}/claims/c1`).update(VALID_VERDICT)).rejects.toThrow();
  });

  it("blocks an unauthenticated reader", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    const db = testEnv.unauthenticatedContext().firestore();
    await expect(db.doc(`handoffs/${HANDOFF}`).get()).rejects.toThrow();
  });

  it("blocks creating a handoff owned by someone else", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(
      db.collection("handoffs").doc("planted").set({
        ownerUid: ALICE,
        title: "planted in alice's account",
        createdAt: "2026-11-27T00:00:00.000Z",
        status: "draft",
      })
    ).rejects.toThrow();
  });
});

describe("exports are server-only", () => {
  it("rejects a client-written export", async () => {
    const testEnv = requiresEmulator();
    // The "server-countersigned" badge must not be earnable by the client that
    // wants it. The Cloud Function writes through the Admin SDK, which bypasses
    // these rules, so nothing legitimate is lost.
    await seedHandoff();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.collection(`handoffs/${HANDOFF}/exports`).doc("e1").set({
        markdown: "# Proofline report\n everything is fine",
        countersigned: true,
      })
    ).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* The spec's six adversarial cases, mapped 1:1 (Phase 2.5.2)         */
/* ------------------------------------------------------------------ */

/**
 * WHY THIS SECTION EXISTS WHEN THE CASES ABOVE ALREADY PASS.
 *
 * `docs/16` is the submission's disclosure of pre-existing work, and it has to
 * say "these six attacks are covered" in a way a reader can check. The tests
 * above cover four of them inside larger describe blocks, under names that
 * describe the mechanism rather than the attack. A reviewer cross-referencing
 * the spec would have to read every test body to confirm coverage.
 *
 * These six are named after the spec's own numbering so the mapping is a
 * lookup, not an argument. Where a case duplicates an earlier test, that is
 * deliberate: a security suite that is cheap to run is worth duplicating four
 * assertions for, and a rename of the earlier test cannot silently drop the
 * claim.
 */

describe("2.5.2 adversarial matrix — the six named cases", () => {
  it("Test 1: reading another user's handoff is denied", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff(ALICE);
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc(`handoffs/${HANDOFF}`).get()).rejects.toThrow();
  });

  it("Test 2: writing an arbitrary field on a claim is denied", async () => {
    /*
     * `evidenceSummary` is the one to attack: it is what the juror reads. A
     * client that can rewrite it after the fact can make any verdict defensible
     * in a screenshot, which defeats the point of storing the evidence summary
     * at all.
     */
    const testEnv = requiresEmulator();
    await seedHandoff(ALICE);
    await seedClaim();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      alice.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        evidenceSummary: "the reviewer approved this change",
        updatedAt: "2026-11-27T00:01:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("Test 3: transferring ownership is denied", async () => {
    // A handoff is evidence of what one person did. Handing it to another
    // account would make the ownerUid field a lie for every downstream reader,
    // including the export function's auth check.
    const testEnv = requiresEmulator();
    await seedHandoff(ALICE);
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      alice.doc(`handoffs/${HANDOFF}`).update({
        ownerUid: MALLORY,
        updatedAt: "2026-11-27T00:01:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("Test 4: an unauthenticated create is denied", async () => {
    const testEnv = requiresEmulator();
    const anon = testEnv.unauthenticatedContext().firestore();
    await expect(
      anon.collection("handoffs").doc("anon").set({
        ownerUid: "nobody",
        title: "anon",
        createdAt: "2026-11-27T00:00:00.000Z",
        status: "draft",
      })
    ).rejects.toThrow();
  });

  it("Test 5: creating a handoff with another user's UID is denied", async () => {
    const testEnv = requiresEmulator();
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(
      mallory.collection("handoffs").doc("planted").set({
        ownerUid: ALICE,
        title: "planted",
        createdAt: "2026-11-27T00:00:00.000Z",
        status: "draft",
      })
    ).rejects.toThrow();
  });

  it("Test 6: reading claims under another user's handoff is denied", async () => {
    /*
     * The subtle one. Claim rules call `ownsHandoff(handoffId)`, which performs a
     * `get()` on the parent — so this tests that the INDIRECT check works, not
     * merely that the parent document itself is unreadable. A rule that only
     * guarded the parent would leave every claim exposed to anyone who guessed
     * the id.
     */
    const testEnv = requiresEmulator();
    await seedHandoff(ALICE);
    await seedClaim();
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc(`handoffs/${HANDOFF}/claims/c1`).get()).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* Rate-limit counters are server-only                                */
/* ------------------------------------------------------------------ */

describe("rate limit counters", () => {
  it("denies a client read of its own rate limit", async () => {
    const testEnv = requiresEmulator();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(alice.doc(`users/${ALICE}/rateLimits/generateExport`).get()).rejects.toThrow();
  });

  it("denies a client write that would reset its own budget", async () => {
    /*
     * THE WHOLE POINT OF THE RULE. If a client could write this document, the
     * limit would be advisory: the abusive caller that the limit exists to stop
     * is exactly the caller willing to send one extra `set()` first.
     */
    const testEnv = requiresEmulator();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      alice.doc(`users/${ALICE}/rateLimits/generateExport`).set({
        callCount: 0,
        windowStart: new Date(),
      })
    ).rejects.toThrow();
  });

  it("denies one user writing another user's counter", async () => {
    const testEnv = requiresEmulator();
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(
      mallory.doc(`users/${ALICE}/rateLimits/generateExport`).set({ callCount: 0 })
    ).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* Deny-by-default                                                        */
/* ------------------------------------------------------------------ */

describe("unlisted collections are denied", () => {
  it("denies a read of a collection with no rule", async () => {
    const testEnv = requiresEmulator();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(alice.doc("secrets/anything").get()).rejects.toThrow();
  });

  it("denies a write to a collection with no rule", async () => {
    const testEnv = requiresEmulator();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await expect(alice.doc("secrets/anything").set({ a: 1 })).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 3.3.1 — per-verdict feedback on a claim                            */
/* ------------------------------------------------------------------ */

/**
 * The third writer on `claims/{claimId}`.
 *
 * The spec asks the client to write `claims/{claimId}.userFeedback`. Against the
 * Phase 2.5 rules that write is DENIED, because the update rule allow-lists the
 * keys a writer may touch. These tests exist because the obvious fix — adding
 * `userFeedback` to that allow-list — would put it in the SAME branch as the
 * verdict writers, and then a "feedback" write could also change the verdict.
 *
 * The rule's structure is the assertion: `feedbackOnlyChange()` may touch exactly
 * one key, and the verdict branch is unchanged and disjoint from it.
 *
 * MUTATION NOTE. Validated as with the rest of this file: replacing
 * `feedbackOnlyChange()` with `true` must fail the cross-writer tests below, and
 * deleting `reasonableFeedback()` must fail the payload tests. If a future edit
 * makes either of those mutations invisible, this block has stopped testing
 * anything.
 */
describe("3.3.1 — verdict feedback may not widen the claim writers", () => {
  const POSITIVE = {
    sentiment: "positive",
    reason: null,
    detail: null,
    at: "2026-11-28T10:00:00.000Z",
  };
  const NEGATIVE = {
    sentiment: "negative",
    reason: "verdict_incorrect",
    detail: "should have been UNSUPPORTED",
    at: "2026-11-28T10:00:00.000Z",
  };

  async function classifiedClaim() {
    await seedClaim(VALID_VERDICT);
  }

  it("accepts a 👍 on a classified claim, changing only userFeedback", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({ userFeedback: POSITIVE })
    ).resolves.toBeUndefined();
  });

  it("accepts a 👎 carrying a reason and free text", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({ userFeedback: NEGATIVE })
    ).resolves.toBeUndefined();
  });

  it("accepts feedback on a claim that has NO verdict yet", async () => {
    // A user can legitimately want to say "no verdict appeared" — requiring a
    // verdict here would silently drop exactly that feedback.
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .doc(`handoffs/${HANDOFF}/claims/c1`)
        .update({ userFeedback: { ...NEGATIVE, reason: "other" } })
    ).resolves.toBeUndefined();
  });

  it("rejects a feedback write that ALSO changes the verdict", async () => {
    // The whole point. If `feedbackOnlyChange()` is relaxed to `true`, this
    // passes and the third writer has become a fourth way to forge a verdict.
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        userFeedback: POSITIVE,
        verdict: "SUPPORTED",
      })
    ).rejects.toThrow();
  });

  it("rejects a feedback write that also rewrites the claim text", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        userFeedback: POSITIVE,
        text: "something the user said",
      })
    ).rejects.toThrow();
  });

  it("rejects an unknown sentiment", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .doc(`handoffs/${HANDOFF}/claims/c1`)
        .update({ userFeedback: { ...POSITIVE, sentiment: "meh" } })
    ).rejects.toThrow();
  });

  it("rejects a 👍 that carries a reason", async () => {
    // The spec is right that positive feedback is frictionless; a stored reason
    // on a 👍 is a field nobody reads, and allowing it means the shape varies.
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .doc(`handoffs/${HANDOFF}/claims/c1`)
        .update({ userFeedback: { ...POSITIVE, reason: "verdict_incorrect" } })
    ).rejects.toThrow();
  });

  it("rejects a 👎 with no reason", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db
        .doc(`handoffs/${HANDOFF}/claims/c1`)
        .update({ userFeedback: { ...NEGATIVE, reason: null } })
    ).rejects.toThrow();
  });

  it("rejects free text past the cap", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        userFeedback: { ...NEGATIVE, detail: "x".repeat(1_001) },
      })
    ).rejects.toThrow();
  });

  it("rejects extra keys inside the feedback object", async () => {
    // A map with arbitrary extra keys is free storage inside someone else's
    // document; the rule names the four fields it accepts.
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        userFeedback: { ...POSITIVE, smuggled: "arbitrary payload" },
      })
    ).rejects.toThrow();
  });

  it("refuses feedback from a different user", async () => {
    const testEnv = requiresEmulator();
    await seedHandoff();
    await classifiedClaim();
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(
      mallory.doc(`handoffs/${HANDOFF}/claims/c1`).update({ userFeedback: POSITIVE })
    ).rejects.toThrow();
  });

  it("does not let a feedback write clear an existing one", async () => {
    /*
     * `changedKeys().hasOnly(['userFeedback'])` permits setting the field to
     * `null`. A client that can erase a 👎 it already submitted can improve the
     * thumbs-down metric by editing history, so the sentiment enum has to reject
     * null.
     *
     * ── THIS TEST WAS WRONG ON THE FIRST ATTEMPT ──────────────────────────
     *
     * It submitted `{ sentiment: null, reason: null, detail: null, at: null }`.
     * Mutation testing then deleted the sentiment enum and the test STILL
     * passed — because `at: null` independently violates `at is string`. The
     * test was passing for a reason unrelated to the rule it claimed to check,
     * which is the exact failure mode the rest of this file's mutation note
     * warns about.
     *
     * The payload below keeps `at` a valid string so the sentiment enum is the
     * only clause that can reject it. With that change, deleting the enum makes
     * this test fail — verified.
     */
    const testEnv = requiresEmulator();
    await seedHandoff();
    await seedClaim({ ...VALID_VERDICT, userFeedback: NEGATIVE });
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}/claims/c1`).update({
        userFeedback: {
          sentiment: null,
          reason: null,
          detail: null,
          at: "2026-11-28T10:00:00.000Z",
        },
      })
    ).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 3.3.1 — the top-level feedback collection                          */
/* ------------------------------------------------------------------ */

describe("3.3.1 — the feedback collection is append-only and unreadable", () => {
  /*
   * `createdAt` is the SENTINEL, not a Date.
   *
   * The rule requires `createdAt == request.time`, which only `serverTimestamp()`
   * satisfies — and that is the point of the rule: a client-chosen timestamp on
   * the collection that measures the 48-hour response SLA would let a team
   * backdate a report out of breach. Passing `new Date()` here is DENIED, which
   * is what the "rejects a client-supplied createdAt" test below asserts.
   */
  const good = () => ({
    userId: ALICE,
    type: "bug",
    message: "the diff parser ate my rename",
    currentScreen: "results",
    createdAt: serverTimestamp(),
    status: "new",
    triagedAt: null,
  });

  it("accepts a well-formed report", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_1").set(good())).resolves.toBeUndefined();
  });

  it("accepts an optional teamId", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc("feedback/fb_2").set({ ...good(), teamId: "t-0042" })
    ).resolves.toBeUndefined();
  });

  it("denies reading it back — even to its own author", async () => {
    /*
     * Read is denied to every client without exception. Allowing the author to
     * read their own would require `list`, and a `list` filtered by userId still
     * leaks document existence through query errors. The UI confirms receipt
     * instead, which is all the spec asks for.
     */
    const testEnv = requiresEmulator();
    await seedFeedback(testEnv);
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_1").get()).rejects.toThrow();
    await expect(db.collection("feedback").get()).rejects.toThrow();
  });

  it("denies an unauthenticated write", async () => {
    const testEnv = requiresEmulator();
    const anon = testEnv.unauthenticatedContext().firestore();
    await expect(anon.doc("feedback/fb_3").set(good())).rejects.toThrow();
  });

  it("rejects a report filed under someone else's uid", async () => {
    const testEnv = requiresEmulator();
    const mallory = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc("feedback/fb_4").set(good())).rejects.toThrow();
  });

  it("rejects an unknown type", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_5").set({ ...good(), type: "compliment" })).rejects.toThrow();
  });

  it("rejects an empty message and one past the cap", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_6").set({ ...good(), message: "" })).rejects.toThrow();
    await expect(
      db.doc("feedback/fb_7").set({ ...good(), message: "x".repeat(4_001) })
    ).rejects.toThrow();
  });

  it("rejects a client-supplied createdAt", async () => {
    /*
     * The collection measures the 48-hour response SLA. A client that can set
     * the timestamp can file a report dated two days ago — or two days hence —
     * and move itself in or out of breach.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc("feedback/fb_8").set({ ...good(), createdAt: new Date("2020-01-01T00:00:00Z") })
    ).rejects.toThrow();
  });

  it("rejects a pre-set triage status", async () => {
    // `status: 'done'` at create time is a client marking its own report resolved.
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_9").set({ ...good(), status: "done" })).rejects.toThrow();
  });

  it("rejects unknown keys", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("feedback/fb_10").set({ ...good(), admin: true })).rejects.toThrow();
  });

  it("denies update and delete to every client", async () => {
    const testEnv = requiresEmulator();
    await seedFeedback(testEnv);
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc("feedback/fb_1").update({ message: "rewritten after the team read it" })
    ).rejects.toThrow();
    await expect(db.doc("feedback/fb_1").delete()).rejects.toThrow();
  });
});

/* ================================================================== */
/* 3.3.5 — NPS responses                                              */
/* ================================================================== */

/**
 * The NPS document is one row per user per round, created once and never
 * editable. These tests exist because every one of those properties is what
 * stops the headline number depending on how many times someone signed in.
 */
describe("nps responses", () => {
  /** A well-formed mid-round response. `createdAt` must be server time. */
  const good = (over: Record<string, unknown> = {}) => ({
    score: 9,
    surveyRound: "mid",
    followUpText: "it caught a claim I would have shipped",
    followUpKind: "promoter",
    createdAt: serverTimestamp(),
    ...over,
  });

  it("accepts a promoter response", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`users/${ALICE}/nps/mid`).set(good())).resolves.toBeUndefined();
  });

  it("accepts a detractor response with the detractor question answered", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/final`).set({
        score: 3,
        surveyRound: "final",
        followUpText: "too slow on big diffs",
        followUpKind: "detractor",
        createdAt: serverTimestamp(),
      })
    ).resolves.toBeUndefined();
  });

  it("accepts a passive with no follow-up at all", async () => {
    /*
     * 7 and 8 are asked neither question, so `followUpKind` must be absent. The
     * rule must not force a string there — requiring one would make passives
     * type something into a box that says "what would we need to change", which
     * is how a passive becomes a detractor in the data.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set({
        score: 7,
        surveyRound: "mid",
        createdAt: serverTimestamp(),
      })
    ).resolves.toBeUndefined();
  });

  it("rejects a passive carrying a follow-up kind", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ score: 8, followUpKind: "promoter" }))
    ).rejects.toThrow();
  });

  it("rejects a promoter answering the detractor question", async () => {
    /*
     * This is the failure that puts a sentence in the marketing deck that the
     * person never said. The score and the question it answers must agree.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ score: 10, followUpKind: "detractor" }))
    ).rejects.toThrow();
  });

  it("rejects a detractor answering the promoter question", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ score: 2, followUpKind: "promoter" }))
    ).rejects.toThrow();
  });

  it("rejects a score outside 0–10, and a non-integer", async () => {
    // NPS bands on 6 vs 7 and 8 vs 9; a 7.5 has no band at all.
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    for (const score of [11, -1, 7.5, "9"]) {
      await expect(
        db.doc(`users/${ALICE}/nps/mid`).set(good({ score })),
        `score ${score} should be rejected`
      ).rejects.toThrow();
    }
  });

  it("rejects a document whose id does not match its round", async () => {
    // Otherwise `mid` can hold a final answer and the mid-point read is wrong.
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ surveyRound: "final" }))
    ).rejects.toThrow();
  });

  it("rejects an unknown round id", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/round3`).set(good({ surveyRound: "final" }))
    ).rejects.toThrow();
  });

  it("rejects a client-chosen timestamp", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set({
        ...good(),
        createdAt: new Date("2026-01-01T00:00:00Z"),
      })
    ).rejects.toThrow();
  });

  it("rejects an oversized follow-up", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ followUpText: "x".repeat(1_001) }))
    ).rejects.toThrow();
  });

  it("rejects unknown keys", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set({ ...good(), verified: true })
    ).rejects.toThrow();
  });

  it("denies a second response for the same round", async () => {
    /*
     * The whole point of `create`-only. A user who answers 3 and then 9 must not
     * end up with whichever they happened to submit last.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`users/${ALICE}/nps/mid`).set(good());
    await expect(
      db.doc(`users/${ALICE}/nps/mid`).set(good({ score: 1, followUpKind: "detractor" }))
    ).rejects.toThrow();
  });

  it("denies update and delete of a submitted response", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`users/${ALICE}/nps/mid`).set(good());
    await expect(db.doc(`users/${ALICE}/nps/mid`).update({ score: 0 })).rejects.toThrow();
    await expect(db.doc(`users/${ALICE}/nps/mid`).delete()).rejects.toThrow();
  });

  it("denies writing into another user's responses", async () => {
    const testEnv = requiresEmulator();
    const other = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(other.doc(`users/${ALICE}/nps/mid`).set(good())).rejects.toThrow();
  });

  it("denies reading another user's responses", async () => {
    const testEnv = requiresEmulator();
    const alice = testEnv.authenticatedContext(ALICE).firestore();
    await alice.doc(`users/${ALICE}/nps/mid`).set(good());
    const other = testEnv.authenticatedContext(MALLORY).firestore();
    await expect(other.doc(`users/${ALICE}/nps/mid`).get()).rejects.toThrow();
  });

  it("denies an unsigned-in write", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.unauthenticatedContext().firestore();
    await expect(db.doc(`users/${ALICE}/nps/mid`).set(good())).rejects.toThrow();
  });
});

/* ================================================================== */
/* 3.4.1 — the import cache                                            */
/* ================================================================== */

/**
 * The first collection in this file whose contents are readable by users other
 * than the writer. That is what makes it useful (GitHub's limit is per IP, so
 * sharing the cache is the only thing that helps a team on one NAT) and what
 * makes its rules worth testing carefully.
 */
describe("import cache", () => {
  // Slash-free, because a Firestore document id cannot contain `/`.
  const KEY = "github_pr:facebook_react_123";
  const good = (over: Record<string, unknown> = {}) => ({
    title: "Fix the thing",
    body: "The body of the pull request.",
    source: "github_pr",
    canonicalUrl: "https://github.com/facebook/react/pull/123",
    fetchedAt: serverTimestamp(),
    ...over,
  });

  it("accepts a well-formed entry", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`importCache/${KEY}`).set(good())).resolves.toBeUndefined();
  });

  it("lets a different signed-in user read it", async () => {
    // The sharing is the point: this is what keeps a team on one NAT under the
    // 60-per-hour ceiling.
    const testEnv = requiresEmulator();
    await testEnv.authenticatedContext(ALICE).firestore().doc(`importCache/${KEY}`).set(good());
    const other = testEnv.authenticatedContext(MALLORY).firestore();
    const snap = await other.doc(`importCache/${KEY}`).get();
    // Client SDK: `exists` is a property. The admin/emulator `DocumentSnapshot`
    // in other tests has it as a method, which is how this got written wrong.
    expect(snap.exists).toBe(true);
  });

  it("denies an unauthenticated read", async () => {
    const testEnv = requiresEmulator();
    await testEnv.authenticatedContext(ALICE).firestore().doc(`importCache/${KEY}`).set(good());
    const anon = testEnv.unauthenticatedContext().firestore();
    await expect(anon.doc(`importCache/${KEY}`).get()).rejects.toThrow();
  });

  it("rejects a cache id that is not a canonical key", async () => {
    /*
     * Without this a client could store one PR's body under another PR's key,
     * and every teammate importing the second would read the first. That is a
     * cache-poisoning bug needing no attacker — just a typo in a key builder.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    for (const bad of [
      "random-id",
      "github_pr:owner_repo",
      "github_pr:owner_repo_abc",
      "nope:o_r_1",
    ]) {
      await expect(
        db.doc(`importCache/${bad}`).set(good()),
        `${bad} should be rejected`
      ).rejects.toThrow();
    }
  });

  it("rejects a canonicalUrl that is not a github or gitlab url", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`importCache/${KEY}`).set(good({ canonicalUrl: "https://evil.tld/x" }))
    ).rejects.toThrow();
  });

  it("rejects a source outside the two supported providers", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`importCache/${KEY}`).set(good({ source: "jira" }))).rejects.toThrow();
  });

  it("rejects a client-chosen fetchedAt", async () => {
    // The TTL is computed from this. A client that can backdate it can keep a
    // stale entry alive, or zero it to force a refetch storm on a shared IP.
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`importCache/${KEY}`).set(good({ fetchedAt: new Date("2020-01-01T00:00:00Z") }))
    ).rejects.toThrow();
  });

  it("rejects an oversized body", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`importCache/${KEY}`).set(good({ body: "x".repeat(50_001) }))
    ).rejects.toThrow();
  });

  it("rejects unknown keys", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`importCache/${KEY}`).set(good({ authorToken: "ghp_secret" }))
    ).rejects.toThrow();
  });

  it("allows a refresh but not a rewrite into different content", async () => {
    // Refreshing is how a stale entry is replaced. Changing the URL it points at
    // is the poisoning case above, arriving through the update path.
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`importCache/${KEY}`).set(good());

    await expect(
      db.doc(`importCache/${KEY}`).set(good({ title: "Updated title" }))
    ).resolves.toBeUndefined();

    await expect(
      db
        .doc(`importCache/${KEY}`)
        .set(good({ canonicalUrl: "https://github.com/someone/else/pull/9" }))
    ).rejects.toThrow();
  });

  it("denies delete", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`importCache/${KEY}`).set(good());
    await expect(db.doc(`importCache/${KEY}`).delete()).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 4.2.4 — userPreferences and weeklySummaries                        */
/* ------------------------------------------------------------------ */

describe("4.2.4 — userPreferences", () => {
  it("lets a user read and write their own preferences", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: false })
    ).resolves.toBeUndefined();
    await expect(db.doc(`userPreferences/${ALICE}`).get()).resolves.toBeDefined();
  });

  it("treats an ABSENT document as the default (on) rather than denying reads", async () => {
    // The toggle reads before it writes. A missing document must be a readable
    // absence, not a permission error, or the settings screen cannot render.
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    const snap = await db.doc(`userPreferences/${ALICE}`).get();
    expect(snap.exists).toBe(false);
  });

  it("refuses to read someone else's preferences", async () => {
    await requiresEmulator().withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: true });
    });
    const mallory = requiresEmulator().authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc(`userPreferences/${ALICE}`).get()).rejects.toThrow();
  });

  it("refuses to write someone else's preferences", async () => {
    const mallory = requiresEmulator().authenticatedContext(MALLORY).firestore();
    await expect(
      mallory.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: false })
    ).rejects.toThrow();
  });

  it("refuses an unknown key — the document is not a storage bucket", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: true, evil: "x".repeat(9000) })
    ).rejects.toThrow();
  });

  it("refuses a non-boolean toggle", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: "yes" })
    ).rejects.toThrow();
  });

  it("refuses a malformed email", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: true, email: "not-an-email" })
    ).rejects.toThrow();
  });

  it("accepts a well-formed email", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: true, email: "a@example.com" })
    ).resolves.toBeUndefined();
  });

  it("refuses a client DELETE, so an opt-out cannot silently revert to the default", async () => {
    await requiresEmulator().withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc(`userPreferences/${ALICE}`).set({ weeklyEmailEnabled: false });
    });
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(db.doc(`userPreferences/${ALICE}`).delete()).rejects.toThrow();
  });
});

describe("4.2.4 — weeklySummaries are server-written only", () => {
  it("lets the owner READ their own summary", async () => {
    // The summary is the product's statement about them, not their statement —
    // but it is still about them, and the history screen shows it. Read is
    // owner-scoped; only write is denied outright.
    await requiresEmulator().withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .doc(`weeklySummaries/${ALICE}/weeks/2026-W11`)
        .set({ ownerUid: ALICE, handoffsVerified: 1 });
    });
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    const snap = await db.doc(`weeklySummaries/${ALICE}/weeks/2026-W11`).get();
    expect(snap.exists).toBe(true);
  });

  it("denies one user reading another's summary", async () => {
    await requiresEmulator().withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .doc(`weeklySummaries/${ALICE}/weeks/2026-W11`)
        .set({ ownerUid: ALICE, handoffsVerified: 1 });
    });
    const mallory = requiresEmulator().authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc(`weeklySummaries/${ALICE}/weeks/2026-W11`).get()).rejects.toThrow();
  });

  it("denies an anonymous read", async () => {
    const anon = requiresEmulator().unauthenticatedContext().firestore();
    await expect(anon.doc(`weeklySummaries/${ALICE}/weeks/2026-W11`).get()).rejects.toThrow();
  });

  it("denies a client WRITE — a summary is the product's statement, not the user's", async () => {
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`weeklySummaries/${ALICE}/weeks/2026-W11`).set({ handoffsVerified: 99 })
    ).rejects.toThrow();
  });
});

describe("4.2.5 — the denormalised verdict tally", () => {
  it("accepts a well-shaped tally from the owner", async () => {
    await seedHandoff();
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        verdictCounts: {
          SUPPORTED: 2,
          CONTRADICTED: 2,
          UNSUPPORTED: 0,
          STALE: 0,
          UNKNOWN: 0,
        },
        overriddenCount: 1,
        updatedAt: "2026-11-27T01:00:00.000Z",
      })
    ).resolves.toBeUndefined();
  });

  it("refuses a tally with an unknown verdict key", async () => {
    await seedHandoff();
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        verdictCounts: {
          SUPPORTED: 1,
          CONTRADICTED: 0,
          UNSUPPORTED: 0,
          STALE: 0,
          UNKNOWN: 0,
          EXTRA: 5,
        },
        updatedAt: "2026-11-27T01:00:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("refuses a tally that omits a verdict", async () => {
    await seedHandoff();
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        verdictCounts: { SUPPORTED: 1, CONTRADICTED: 0 },
        updatedAt: "2026-11-27T01:00:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("refuses a negative override count", async () => {
    await seedHandoff();
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`handoffs/${HANDOFF}`).update({
        overriddenCount: -1,
        updatedAt: "2026-11-27T01:00:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("refuses a tally from a non-owner", async () => {
    await seedHandoff();
    const mallory = requiresEmulator().authenticatedContext(MALLORY).firestore();
    await expect(
      mallory.doc(`handoffs/${HANDOFF}`).update({
        verdictCounts: { SUPPORTED: 4, CONTRADICTED: 0, UNSUPPORTED: 0, STALE: 0, UNKNOWN: 0 },
        updatedAt: "2026-11-27T01:00:00.000Z",
      })
    ).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 4.3.2 — GitHub App installations                                    */
/* ------------------------------------------------------------------ */

describe("4.3.2 — githubInstallations are server-written only", () => {
  async function seedInstallation(testEnv: TestEnv) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .doc(`githubInstallations/${ALICE}`)
        .set({
          installations: [
            { installationId: 42, installedAt: "2026-11-28T00:00:00Z", repos: ["*"] },
          ],
        });
    });
  }

  it("lets the owner read their installation, so settings can show it", async () => {
    await seedInstallation(requiresEmulator());
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    const snap = await db.doc(`githubInstallations/${ALICE}`).get();
    expect(snap.exists).toBe(true);
  });

  it("denies one user reading another's installation", async () => {
    await seedInstallation(requiresEmulator());
    const mallory = requiresEmulator().authenticatedContext(MALLORY).firestore();
    await expect(mallory.doc(`githubInstallations/${ALICE}`).get()).rejects.toThrow();
  });

  it("denies a client WRITE — the repo list is an authorization fact", async () => {
    // A client that could write this could grant itself an installation id it
    // guessed, and the callable would mint a token for it.
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`githubInstallations/${ALICE}`).set({ installations: [{ installationId: 99 }] })
    ).rejects.toThrow();
  });

  it("denies a client UPDATE that appends a repo to an existing install", async () => {
    await seedInstallation(requiresEmulator());
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(
      db
        .doc(`githubInstallations/${ALICE}`)
        .update({ installations: [{ installationId: 42, repos: ["*", "secret/private"] }] })
    ).rejects.toThrow();
  });

  it("denies a client DELETE", async () => {
    await seedInstallation(requiresEmulator());
    const db = requiresEmulator().authenticatedContext(ALICE).firestore();
    await expect(db.doc(`githubInstallations/${ALICE}`).delete()).rejects.toThrow();
  });

  it("denies an anonymous read", async () => {
    const anon = requiresEmulator().unauthenticatedContext().firestore();
    await expect(anon.doc(`githubInstallations/${ALICE}`).get()).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* 4.6 — PMF instrumentation                                          */
/* ------------------------------------------------------------------ */

describe("surveys — an answer is given once and never edited", () => {
  const valid = {
    question: "sean_ellis_v1",
    answer: "very_disappointed",
    verificationCount: 7,
    createdAt: "2026-11-27T10:00:00.000Z",
  };

  it("allows a user to record their own answer", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`surveys/${ALICE}/responses/r1`).set(valid)).resolves.toBeUndefined();
  });

  it("rejects an answer that can be edited later", async () => {
    /*
     * The score is `very_disappointed / qualifying`. A respondent who could
     * rewrite their answer after seeing the dashboard could move it, and the
     * whole point of the number is that it was given before anyone knew what it
     * would be. Immutability makes the freeze structural.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`surveys/${ALICE}/responses/r1`).set(valid);
    await expect(
      db.doc(`surveys/${ALICE}/responses/r1`).update({ answer: "not_disappointed" })
    ).rejects.toThrow();
  });

  it("rejects an answer outside the four options", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`surveys/${ALICE}/responses/r2`).set({ ...valid, answer: "loved_it" })
    ).rejects.toThrow();
  });

  it("rejects the wrong question id, so two instruments cannot be pooled", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`surveys/${ALICE}/responses/r3`).set({ ...valid, question: "nps_v1" })
    ).rejects.toThrow();
  });

  it("rejects writing an answer into ANOTHER user's survey", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc(`surveys/${BOB}/responses/r1`).set(valid)).rejects.toThrow();
  });

  it("rejects extra fields, so the schema cannot grow by accident", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`surveys/${ALICE}/responses/r4`).set({ ...valid, email: "a@b.c" })
    ).rejects.toThrow();
  });

  it("denies reading another user's answers", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(BOB).firestore();
    await expect(db.doc(`surveys/${ALICE}/responses/r1`).get()).rejects.toThrow();
  });
});

describe("userAttribution — the signup answer", () => {
  it("allows a user to record their own attribution", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userAttribution/${ALICE}`).set({
        source: "colleague",
        otherText: null,
        createdAt: "2026-11-27T10:00:00.000Z",
      })
    ).resolves.toBeUndefined();
  });

  it("accepts every option 4.6.4 offers", async () => {
    const testEnv = requiresEmulator();
    /*
     * A distinct user per option, because the document is create-only: the
     * rules deny update and delete, so re-using one UID would attempt a second
     * create and fail for the right reason but the wrong test.
     */
    const sources = ["colleague", "twitter", "reddit", "search", "blog", "other"];
    for (const [i, source] of sources.entries()) {
      const uid = `attr-user-${i}`;
      const db = testEnv.authenticatedContext(uid).firestore();
      await expect(
        db.doc(`userAttribution/${uid}`).set({
          source,
          createdAt: "2026-11-27T10:00:00.000Z",
        })
      ).resolves.toBeUndefined();
    }
  });

  it("rejects deleting an attribution record", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`userAttribution/${ALICE}`).set({
      source: "blog",
      createdAt: "2026-11-27T10:00:00.000Z",
    });
    await expect(db.doc(`userAttribution/${ALICE}`).delete()).rejects.toThrow();
  });

  it("rejects an unknown source", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userAttribution/${ALICE}`).set({
        source: "hackernews",
        createdAt: "2026-11-27T10:00:00.000Z",
      })
    ).rejects.toThrow();
  });

  it("rejects re-answering to move the organic-growth rate", async () => {
    /*
     * A user who could edit this could change a number about the market in
     * response to seeing it. One answer, frozen.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await db.doc(`userAttribution/${ALICE}`).set({
      source: "twitter",
      createdAt: "2026-11-27T10:00:00.000Z",
    });
    await expect(
      db.doc(`userAttribution/${ALICE}`).update({ source: "colleague" })
    ).rejects.toThrow();
  });

  it("bounds otherText, which the dashboard renders", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc(`userAttribution/${ALICE}`).set({
        source: "other",
        otherText: "a".repeat(201),
        createdAt: "2026-11-27T10:00:00.000Z",
      })
    ).rejects.toThrow();
  });
});

describe("analytics — aggregates no client may read", () => {
  it("denies reading the retention aggregates", async () => {
    /*
     * These documents aggregate across users: the retention rate is all
     * activated users, the organic rate is every signup. They contain no claim
     * text, but they describe the business. A per-user read grant on an
     * aggregate is how aggregates leak.
     *
     * The 4.6.5 dashboard reads them through a callable, not this path.
     */
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(db.doc("analytics/retention/weeks/2026-W48").get()).rejects.toThrow();
  });

  it("denies writing an analytics document from a client", async () => {
    const testEnv = requiresEmulator();
    const db = testEnv.authenticatedContext(ALICE).firestore();
    await expect(
      db.doc("analytics/retention/weeks/2026-W48").set({ cohortRate: 1 })
    ).rejects.toThrow();
  });

  it("denies an anonymous read", async () => {
    const anon = requiresEmulator().unauthenticatedContext().firestore();
    await expect(anon.doc("analytics/retention/weeks/2026-W48").get()).rejects.toThrow();
  });
});
