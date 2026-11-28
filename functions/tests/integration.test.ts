import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Phase 2.6.3 — Cloud Functions integration tests against a REAL Firestore.
 *
 * WHAT IS AND IS NOT REAL HERE, stated first.
 *
 *   REAL:    Firestore — a live emulator (127.0.0.1:8080). Every read, write,
 *            transaction and server timestamp in these tests executes against
 *            an actual database with actual semantics, including the
 *            optimistic-concurrency behaviour the rate limiter depends on.
 *   REAL:    the handler bodies — `handleHandoffCreated`,
 *            `handleAllClaimsClassified`, `handleGenerateExport` are the exact
 *            functions the deployed triggers call, not reimplementations.
 *   NOT:     the v2 trigger wiring. `onDocumentCreated` is not fired by a
 *            document write here; the tests call the body directly.
 *
 * The alternative is the Functions emulator plus published-topic plumbing, which
 * needs the Blaze plan, a JVM, 2–3 minutes of boot, and still would not let a
 * test observe the intervening document state deterministically. The trade is
 * stated rather than hidden: a bug in the trigger DECLARATION (wrong path, wrong
 * event type) is not caught by this file. Everything downstream of it is.
 *
 * Skipped, not failed, when no emulator is reachable — the same contract as
 * `packages/security`. A CI without an emulator should report "not run", not
 * "broken".
 */

let emulatorAvailable = false;
let db: import("firebase-admin/firestore").Firestore | null = null;

beforeAll(async () => {
  /*
   * These must be set BEFORE the SDK is imported. The admin SDK reads them at
   * module init: with no  it tries the GCP metadata server,
   * gets a 401, and the failure surfaces as an opaque write error rather than
   * "you did not configure the emulator".
   *
   *  is the variable the Node SDK v13 actually consults;
   *  alone is not enough.
   */
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  process.env.GCLOUD_PROJECT = "proofline-integration-test";
  process.env.GOOGLE_CLOUD_PROJECT = "proofline-integration-test";
  process.env.GCP_PROJECT = "proofline-integration-test";
  try {
    const res = await fetch("http://127.0.0.1:8080/", {
      signal: AbortSignal.timeout(1_500),
    });
    if (!res.ok) return;

    /*
     * `firebase-admin` v13 is ESM-first: the ROOT entry point (`firebase-admin`)
     * resolves to a CJS interop shell whose only useful key is `default`, and
     * even that nests. The subpath entries (`firebase-admin/app`,
     * `firebase-admin/firestore`) are proper ESM modules with named exports, so
     * they are what tests should import.
     *
     * The production code uses the root entry because Cloud Functions' Node
     * runtime handles the interop; a test file should not have to.
     */
    const { getApps, initializeApp } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    if (getApps().length === 0) initializeApp({ projectId: "proofline-integration-test" });
    db = getFirestore();
    // Prove it is actually reachable, not merely constructed.
    await db.collection("__ping").doc("x").set({ at: Date.now() });
    await db.collection("__ping").doc("x").delete();
    emulatorAvailable = true;
  } catch (err) {
    // Surface WHY, not just that. Swallowing this made a module-shape error look
    // like a missing emulator, and cost a debugging round.
    console.error("[integration] setup failed:", err instanceof Error ? err.message : err);
    emulatorAvailable = false;
  }
}, 20_000);

afterAll(async () => {
  if (db) {
    // Leave nothing behind: a later run that starts from a non-empty database
    // is a run whose failures are someone else's.
    await db?.recursiveDelete(db.collection("handoffs"));
    await db?.recursiveDelete(db.collection("users"));
  }
});

beforeEach(async () => {
  if (!emulatorAvailable || !db) return;
  await db?.recursiveDelete(db.collection("handoffs"));
  await db?.recursiveDelete(db.collection("users"));
});

/*
 * WHY THIS IS NOT `it.skipIf`.
 *
 * Both `it.skipIf(cond)` and a helper that returns `it` or `it.skip` evaluate
 * their condition while the DESCRIBE BODIES RUN — that is, at collection time,
 * before a single `beforeAll` hook has executed. `emulatorAvailable` is set by
 * `beforeAll`, so any collection-time check sees `false` and skips everything.
 *
 * The symptom is memorable: a green suite reporting "16 tests | 15 skipped"
 * while the one test that does run throws "INTEGRATION TESTS DID NOT RUN". Two
 * mechanisms disagreeing about the same fact, one of them wrong.
 *
 * So the skip decision moves INTO the test body, where `emulatorAvailable` is
 * known. `requireEmulator()` throws a message that names the fix when the
 * emulator is absent — a loud, actionable skip rather than a silent one.
 */
function requireEmulator(): Firestore {
  if (!emulatorAvailable || db === null) {
    throw new Error(
      "SKIPPED: no Firestore emulator on 127.0.0.1:8080. " +
        "Start it with `npx --yes firebase-tools@13 emulators:start --only firestore`, " +
        "then re-run. This test did NOT pass."
    );
  }
  /*
   * Returns the handle so call sites get a NON-NULL Firestore without `!`.
   *
   * `db!` was the obvious way to write this and lint is right to reject it: a
   * non-null assertion is a claim the compiler cannot check, and the whole point
   * of `requireEmulator` is that it DID check. Returning the value turns the
   * runtime check into the type.
   */
  return db;
}

/** A handoff document shaped as the client writes it. */
function handoffDoc(overrides: Record<string, unknown> = {}) {
  return {
    ownerUid: "user-a",
    title: "Auth module",
    status: "draft",
    claimCount: 0,
    classifiedCount: 0,
    inputMeta: { handoffChars: 120, diffChars: 400, testOutputChars: 200, diffTruncated: false },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("onHandoffCreated", () => {
  it("marks a valid handoff as draft and leaves it valid", async () => {
    requireEmulator();
    const { handleHandoffCreated } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-valid");
    await ref.set(handoffDoc());

    await handleHandoffCreated(await ref.get(), "h-valid");

    const after = (await ref.get()).data() ?? {};
    /*
     * "draft" rather than "error" is the whole assertion: the function exists to
     * REJECT unusable documents, so the interesting case is that a usable one
     * passes through untouched.
     */
    expect(after.status).toBe("draft");
    expect(after.errorMessage).toBeUndefined();
  });

  it("marks a handoff with empty input text as error", async () => {
    requireEmulator();
    const { handleHandoffCreated } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-empty");
    await ref.set(
      handoffDoc({
        inputMeta: { handoffChars: 0, diffChars: 0, testOutputChars: 0, diffTruncated: false },
      })
    );

    await handleHandoffCreated(await ref.get(), "h-empty");

    const after = (await ref.get()).data() ?? {};
    expect(after.status).toBe("error");
    /*
     * The message must be non-empty and user-facing. A status of "error" with
     * no explanation is a dead end for the user, and the spec requires every
     * error to carry a recovery path.
     */
    expect(typeof after.errorMessage).toBe("string");
    expect((after.errorMessage as string).length).toBeGreaterThan(0);
  });

  it("marks a handoff with a missing ownerUid as error", async () => {
    requireEmulator();
    const { handleHandoffCreated } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-noowner");
    await ref.set(handoffDoc({ ownerUid: "" }));

    await handleHandoffCreated(await ref.get(), "h-noowner");
    expect((await ref.get()).data()?.status).toBe("error");
  });

  it("does nothing when the snapshot is missing", async () => {
    // A deleted-between-fetch-and-handler document. The function must not throw:
    // an exception in a Firestore trigger is retried for up to 24 hours.
    const { handleHandoffCreated } = await import("../src/index.js");
    await expect(handleHandoffCreated(undefined, "h-gone")).resolves.toBeUndefined();
  });
});

describe("onAllClaimsClassified", () => {
  it("promotes to classified when every claim has a verdict", async () => {
    requireEmulator();
    const { handleAllClaimsClassified } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-done");
    await ref.set(handoffDoc({ status: "classifying", claimCount: 3, classifiedCount: 0 }));

    const before = await ref.get();
    await ref.update({ classifiedCount: 3 });
    const after = await ref.get();

    await handleAllClaimsClassified({ before, after });

    const final = (await ref.get()).data() ?? {};
    expect(final.status).toBe("classified");
    expect(final.classifiedCount).toBe(3);
  });

  it("does not promote while claims remain", async () => {
    requireEmulator();
    const { handleAllClaimsClassified } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-partial");
    await ref.set(handoffDoc({ status: "classifying", claimCount: 3, classifiedCount: 1 }));

    const before = await ref.get();
    await ref.update({ classifiedCount: 2 });
    const after = await ref.get();

    await handleAllClaimsClassified({ before, after });
    expect((await ref.get()).data()?.status).toBe("classifying");
  });

  it("does not resurrect a reviewed handoff on a later write", async () => {
    /*
     * The regression this guards: a human override writes a claim, which bumps
     * `updatedAt` on the handoff, which re-fires the trigger. Without the
     * `alreadyDone` guard the status is reset from "reviewed" back to
     * "classified" — visibly undoing work the user just did.
     */
    const { handleAllClaimsClassified } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-reviewed");
    await ref.set(handoffDoc({ status: "reviewed", claimCount: 2, classifiedCount: 2 }));

    const before = await ref.get();
    await ref.update({ updatedAt: new Date().toISOString() });
    const after = await ref.get();

    await handleAllClaimsClassified({ before, after });
    expect((await ref.get()).data()?.status).toBe("reviewed");
  });

  it("does not overwrite an error status", async () => {
    requireEmulator();
    const { handleAllClaimsClassified } = await import("../src/index.js");
    const ref = requireEmulator().collection("handoffs").doc("h-err");
    await ref.set(handoffDoc({ status: "error", claimCount: 1, classifiedCount: 1 }));

    const before = await ref.get();
    await ref.update({ classifiedCount: 1 });
    const after = await ref.get();

    await handleAllClaimsClassified({ before, after });
    expect((await ref.get()).data()?.status).toBe("error");
  });
});

describe("generateExport", () => {
  async function seedHandoff(handoffId: string, ownerUid = "user-a") {
    const ref = requireEmulator().collection("handoffs").doc(handoffId);
    await ref.set(
      handoffDoc({ ownerUid, status: "classified", claimCount: 2, classifiedCount: 2 })
    );
    const claims = ref.collection("claims");
    await claims.doc("c0").set({
      index: 0,
      text: "Auth is complete",
      claimType: "completion",
      verdict: "CONTRADICTED",
      verdictReasoning: "Tests show 2 failures",
      humanCorrected: false,
      originalVerdict: null,
    });
    await claims.doc("c1").set({
      index: 1,
      text: "Tests pass",
      claimType: "test_result",
      verdict: "UNSUPPORTED",
      verdictReasoning: "2 of 4 tests failed",
      humanCorrected: true,
      originalVerdict: "SUPPORTED",
    });
    return ref;
  }

  it("returns markdown and writes an export document", async () => {
    requireEmulator();
    const { handleGenerateExport } = await import("../src/index.js");
    await seedHandoff("h-export");

    const result = await handleGenerateExport({ uid: "user-a", data: { handoffId: "h-export" } });

    expect(result.markdown).toContain("Auth is complete");
    expect(result.markdown).toContain("CONTRADICTED");
    expect(result.exportId).toBeTruthy();

    // The export must be PERSISTED, not merely returned: the doc is what makes
    // the report authoritative, and a returned string is one the client could
    // have produced itself.
    const stored = await requireEmulator()
      .collection("handoffs")
      .doc("h-export")
      .collection("exports")
      .doc(result.exportId)
      .get();
    expect(stored.exists).toBe(true);
    expect(stored.data()?.markdown).toBe(result.markdown);
    expect(stored.data()?.claimCount).toBe(2);
    expect(stored.data()?.correctedCount).toBe(1);
  });

  it("moves a classified handoff to exported", async () => {
    requireEmulator();
    const { handleGenerateExport } = await import("../src/index.js");
    const ref = await seedHandoff("h-status");
    await handleGenerateExport({ uid: "user-a", data: { handoffId: "h-status" } });
    expect((await ref.get()).data()?.status).toBe("exported");
  });

  it("refuses another user's handoff with not-found, not permission-denied", async () => {
    /*
     * The error CODE is the security property. `permission-denied` confirms the
     * document exists and belongs to someone else, which turns this callable
     * into an existence oracle for handoff ids.
     */
    const { handleGenerateExport } = await import("../src/index.js");
    await seedHandoff("h-other", "user-b");

    await expect(
      handleGenerateExport({ uid: "user-a", data: { handoffId: "h-other" } })
    ).rejects.toMatchObject({ code: "not-found" });
  });

  it("rejects an unauthenticated caller", async () => {
    requireEmulator();
    const { handleGenerateExport } = await import("../src/index.js");
    await expect(
      handleGenerateExport({ uid: undefined, data: { handoffId: "h-anything" } })
    ).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("rejects a missing handoffId", async () => {
    requireEmulator();
    const { handleGenerateExport } = await import("../src/index.js");
    await expect(handleGenerateExport({ uid: "user-a", data: {} })).rejects.toMatchObject({
      code: "invalid-argument",
    });
  });

  it("rate-limits the 21st call in an hour", async () => {
    /*
     * 20 calls must succeed and the 21st must be refused — the spec's number,
     * exercised against a REAL transactional counter rather than a fake. This is
     * the only place the limiter's Firestore interaction is proven end to end:
     * the unit tests use a promise-chained fake, which models serialisation but
     * not Firestore's actual optimistic-concurrency retry.
     */
    const { handleGenerateExport } = await import("../src/index.js");
    await seedHandoff("h-rate", "user-rate");

    for (let i = 0; i < 20; i++) {
      await handleGenerateExport({ uid: "user-rate", data: { handoffId: "h-rate" } }).catch(
        (err) => {
          throw new Error(`call ${i + 1} of 20 should have succeeded: ${JSON.stringify(err)}`);
        }
      );
    }

    await expect(
      handleGenerateExport({ uid: "user-rate", data: { handoffId: "h-rate" } })
    ).rejects.toMatchObject({
      code: "resource-exhausted",
      details: { limit: 20 },
    });
  }, 60_000);

  it("a refused call does not consume budget", async () => {
    /*
     * Refusals must not increment the counter. If they did, a client retrying in
     * a loop would push its own reset time forward forever and be locked out
     * long after the hour it was told to wait.
     *
     * Asserted through the DOCUMENT, not through a second refused call: the
     * second call being refused proves nothing about the counter, since it would
     * be refused either way.
     */
    const { handleGenerateExport } = await import("../src/index.js");
    await seedHandoff("h-refuse", "user-refuse");

    for (let i = 0; i < 20; i++) {
      await handleGenerateExport({ uid: "user-refuse", data: { handoffId: "h-refuse" } });
    }
    const after20 = await requireEmulator()
      .collection("users")
      .doc("user-refuse")
      .collection("rateLimits")
      .doc("generateExport")
      .get();
    const countAfter20 = after20.data()?.callCount;

    for (let i = 0; i < 5; i++) {
      await handleGenerateExport({ uid: "user-refuse", data: { handoffId: "h-refuse" } }).catch(
        () => undefined
      );
    }
    const after25 = await requireEmulator()
      .collection("users")
      .doc("user-refuse")
      .collection("rateLimits")
      .doc("generateExport")
      .get();

    expect(after25.data()?.callCount).toBe(countAfter20);
  }, 60_000);
});

describe("emulator availability", () => {
  it("reports whether the integration tests actually ran", async () => {
    /*
     * A suite that silently skips is worse than one that fails. This test always
     * runs and states the truth, so "all green" can never be mistaken for
     * "actually exercised" when the emulator was absent.
     */
    if (!emulatorAvailable) {
      throw new Error(
        "INTEGRATION TESTS DID NOT RUN: no Firestore emulator on 127.0.0.1:8080. " +
          "Start it with `npx --yes firebase-tools@13 emulators:start --only firestore`."
      );
    }
    expect(emulatorAvailable).toBe(true);
  });
});
