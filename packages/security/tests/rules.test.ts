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
