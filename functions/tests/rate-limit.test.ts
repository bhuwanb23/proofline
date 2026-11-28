import { describe, expect, it } from "vitest";
import { RATE_LIMITS, type RateLimitWindow, consumeRateLimit } from "../src/rate-limit";

/**
 * Rate limiting for callable functions (Phase 2.5.3).
 *
 * The limiter is tested against a fake Firestore that implements a transaction
 * as a lock, because the property that matters is not "it increments" — it is
 * "it increments ONCE under concurrency". A read-then-write would pass every
 * sequential test in this file and fail on the only traffic pattern it exists
 * for: twenty calls arriving together.
 */

const WINDOW: RateLimitWindow = { limit: 3, windowMs: 60_000 };

interface StoredDoc {
  action: string;
  callCount: number;
  windowStart: { toMillis: () => number } | null;
}

/**
 * Fake Firestore whose transactions actually SERIALISE.
 *
 * The first version of this fake counted concurrent entries with a counter and
 * then awaited a resolved promise, which does not serialise anything: all ten
 * bodies read the same starting value and the test failed — correctly, against
 * the fake, not the limiter. A fake that models the wrong guarantee makes the
 * concurrency test worthless in the direction that matters (it would pass a
 * limiter that had no transaction at all).
 *
 * A real Firestore transaction retries optimistically; for this test the
 * observable contract is that only one body runs at a time. A promise chain is
 * the minimal faithful model of that.
 */
function fakeDb(seed?: Record<string, StoredDoc>) {
  const docs = new Map<string, StoredDoc>(Object.entries(seed ?? {}));
  let chain: Promise<unknown> = Promise.resolve();
  let inFlight = 0;
  let maxConcurrent = 0;

  const ref = (uid: string, action: string) => ({ key: `${uid}/${action}` });

  const db = {
    __docs: docs,
    __maxConcurrent: () => maxConcurrent,
    collection: () => ({
      doc: (uid: string) => ({ collection: () => ({ doc: (action: string) => ref(uid, action) }) }),
    }),
    runTransaction: (fn: (tx: unknown) => Promise<unknown>) => {
      const run = async () => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          const tx = {
            get: async (r: { key: string }) => {
              const d = docs.get(r.key);
              return {
                exists: d !== undefined,
                data: () => (d ? { ...d } : undefined),
              };
            },
            set: (r: { key: string }, data: StoredDoc) => {
              docs.set(r.key, data);
            },
          };
          return await fn(tx);
        } finally {
          inFlight -= 1;
        }
      };

      // Serialise: each transaction starts only after the previous one settles.
      const result = chain.then(run, run);
      chain = result.catch(() => undefined);
      return result;
    },
  };

  return db;
}

const NOW = 1_800_000_000_000;

describe("consumeRateLimit", () => {
  it("allows calls up to the limit and refuses the next one", async () => {
    const db = fakeDb();

    for (let i = 1; i <= 3; i++) {
      const r = await consumeRateLimit(db as never, {
        uid: "u1",
        action: "x",
        window: WINDOW,
        nowMs: NOW,
      });
      expect(r.allowed, `call ${i}`).toBe(true);
      expect(r.count).toBe(i);
      expect(r.remaining).toBe(3 - i);
    }

    const refused = await consumeRateLimit(db as never, {
      uid: "u1",
      action: "x",
      window: WINDOW,
      nowMs: NOW,
    });
    expect(refused.allowed).toBe(false);
    expect(refused.count).toBe(3);
    expect(refused.remaining).toBe(0);
  });

  it("does NOT increment on a refused call", async () => {
    /*
     * The retry-loop bug this prevents: an over-limit client that keeps calling
     * would push the window forward on every attempt if refusals incremented,
     * so a client stuck in a loop locks itself out for as long as the loop runs —
     * and the window never expires, because each refusal moved its start.
     */
    const db = fakeDb();
    for (let i = 0; i < 3; i++) {
      await consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW });
    }
    const before = db.__docs.get("u1/x")?.callCount;
    await consumeRateLimit(db as never, {
      uid: "u1",
      action: "x",
      window: WINDOW,
      nowMs: NOW + 1000,
    });
    expect(db.__docs.get("u1/x")?.callCount).toBe(before);
  });

  it("resets once the window has elapsed", async () => {
    const db = fakeDb();
    for (let i = 0; i < 3; i++) {
      await consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW });
    }
    const later = await consumeRateLimit(db as never, {
      uid: "u1",
      action: "x",
      window: WINDOW,
      nowMs: NOW + WINDOW.windowMs + 1,
    });
    expect(later.allowed).toBe(true);
    expect(later.count).toBe(1);
  });

  it("does not reset one millisecond early", async () => {
    // Boundary. `now - windowStart >= windowMs` — at exactly windowMs the window
    // has elapsed; at windowMs-1 it has not. A limiter that resets early is a
    // limiter with a lower effective limit than its configuration says.
    const db = fakeDb();
    for (let i = 0; i < 3; i++) {
      await consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW });
    }
    const early = await consumeRateLimit(db as never, {
      uid: "u1",
      action: "x",
      window: WINDOW,
      nowMs: NOW + WINDOW.windowMs - 1,
    });
    expect(early.allowed).toBe(false);
  });

  it("tracks users independently", async () => {
    const db = fakeDb();
    for (let i = 0; i < 3; i++) {
      await consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW });
    }
    const other = await consumeRateLimit(db as never, {
      uid: "u2",
      action: "x",
      window: WINDOW,
      nowMs: NOW,
    });
    expect(other.allowed).toBe(true);
    expect(other.count).toBe(1);
  });

  it("tracks actions independently for one user", async () => {
    // One exhausted action must not lock out another. Sharing a counter across
    // actions makes the first expensive feature anyone uses into a limit on
    // everything else.
    const db = fakeDb();
    for (let i = 0; i < 3; i++) {
      await consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW });
    }
    const other = await consumeRateLimit(db as never, {
      uid: "u1",
      action: "y",
      window: WINDOW,
      nowMs: NOW,
    });
    expect(other.allowed).toBe(true);
  });

  it("serialises concurrent calls so the count is exact", async () => {
    /*
     * The reason this limiter uses a transaction at all. Ten simultaneous calls
     * against a limit of 3 must admit exactly 3. A read-then-write admits ten,
     * because every call reads 0 before any write lands — and the abuse case is
     * precisely "many calls at once", so the naive version fails only on the
     * traffic it exists to stop.
     */
    const db = fakeDb();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        consumeRateLimit(db as never, { uid: "u1", action: "x", window: WINDOW, nowMs: NOW })
      )
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(db.__maxConcurrent()).toBe(1);
  });

  it("fails CLOSED when Firestore throws", async () => {
    /*
     * A limiter that cannot count must not wave traffic through. Failing open
     * means an outage of the limiter becomes an outage of the limit, at the
     * moment it most needs to hold.
     */
    const broken = {
      collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({}) }) }) }),
      runTransaction: async () => {
        throw new Error("UNAVAILABLE");
      },
    };
    const r = await consumeRateLimit(broken as never, {
      uid: "u1",
      action: "x",
      window: WINDOW,
      nowMs: NOW,
    });
    expect(r.allowed).toBe(false);
  });

  it("ships the spec's 20-per-hour default for exports", () => {
    expect(RATE_LIMITS.generateExport).toEqual({ limit: 20, windowMs: 3_600_000 });
  });
});
