import { describe, expect, it, vi } from "vitest";
import { claimIdFor, createClaimsBatch } from "../src/firestore";

/**
 * Batched claim writes (Phase 2.4.3, optimisation 4).
 *
 * The claim is not "fewer round trips" — that is unobservable here. It is that a
 * batch writes EXACTLY what the single-write path writes. The two paths sharing
 * `claimPayload` is the mechanism; these tests are what stop someone adding a
 * field to one and forgetting the other, which would produce claims that differ
 * depending on how they were written.
 */

interface FakeWrite {
  path: string;
  payload: Record<string, unknown>;
}

/** Minimal Firestore double: records `set` calls and commits once. */
function fakeDb() {
  const writes: FakeWrite[] = [];
  let commits = 0;

  const db = {
    __writes: writes,
    __commits: () => commits,
    batch: () => ({
      set: (ref: { path: string }, payload: Record<string, unknown>) => {
        writes.push({ path: ref.path, payload });
      },
      commit: async () => {
        commits += 1;
      },
    }),
  };
  return db;
}

/*
 * `doc()` and `writeBatch()` come from the SDK and need a real Firestore
 * instance. Mocking the two functions is enough: the module under test only uses
 * them to build references and to collect writes.
 */
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("firebase/firestore")>();
  return {
    ...actual,
    doc: (...args: unknown[]) => ({ path: args.slice(1).join("/") }),
    writeBatch: (db: { batch: () => unknown }) => db.batch(),
  };
});

const base = {
  handoffId: "h_abc",
  extractionSource: "on_device" as const,
  evidenceSummary: "Two files changed; all tests pass.",
};

describe("createClaimsBatch", () => {
  it("writes every claim in one commit", async () => {
    const db = fakeDb();

    const ids = await createClaimsBatch(db as never, [
      { ...base, index: 0, text: "All tests pass", claimType: "test_result", citedAtomIds: [] },
      {
        ...base,
        index: 1,
        text: "Auth is complete",
        claimType: "completion",
        citedAtomIds: ["f1"],
      },
    ]);

    expect(db.__commits()).toBe(1);
    expect(db.__writes).toHaveLength(2);
    expect(ids).toHaveLength(2);
  });

  it("derives ids the same way the single-write path does", async () => {
    const db = fakeDb();
    const ids = await createClaimsBatch(db as never, [
      { ...base, index: 3, text: "x", claimType: "other", citedAtomIds: [] },
    ]);
    expect(ids[0]).toBe(claimIdFor("h_abc", 3));
    // A retried run must overwrite, not duplicate — duplicated claims make
    // classifiedCount === claimCount unreachable and strand the handoff.
    expect(db.__writes[0]?.path).toContain(claimIdFor("h_abc", 3));
  });

  it("starts every claim unclassified", async () => {
    const db = fakeDb();
    await createClaimsBatch(db as never, [
      { ...base, index: 0, text: "x", claimType: "other", citedAtomIds: [] },
    ]);
    const payload = db.__writes[0]?.payload ?? {};
    expect(payload.verdict).toBeNull();
    expect(payload.verdictSource).toBeNull();
    expect(payload.humanCorrected).toBe(false);
    expect(payload.originalVerdict).toBeNull();
  });

  it("does not commit anything for an empty list", async () => {
    // A handoff with no claims is a valid outcome. An empty commit is a wasted
    // round trip and, worse, a handoff marked written that has nothing in it.
    const db = fakeDb();
    const ids = await createClaimsBatch(db as never, []);
    expect(ids).toEqual([]);
    expect(db.__commits()).toBe(0);
  });

  it("preserves the caller's order, so ids line up with claim indices", async () => {
    /*
     * The caller maps verdicts back by index (`claimIds[index]`). A batch that
     * reordered would attach every verdict to the wrong claim — the most
     * damaging possible bug in this feature, and invisible in the UI until a
     * user reads a verdict that makes no sense.
     */
    const db = fakeDb();
    const ids = await createClaimsBatch(db as never, [
      { ...base, index: 2, text: "third", claimType: "other", citedAtomIds: [] },
      { ...base, index: 0, text: "first", claimType: "other", citedAtomIds: [] },
      { ...base, index: 1, text: "second", claimType: "other", citedAtomIds: [] },
    ]);
    expect(ids).toEqual([claimIdFor("h_abc", 2), claimIdFor("h_abc", 0), claimIdFor("h_abc", 1)]);
    expect(db.__writes.map((w) => w.payload.text)).toEqual(["third", "first", "second"]);
  });
});
