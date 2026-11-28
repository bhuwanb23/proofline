import { FieldValue, type Firestore, Timestamp } from "firebase-admin/firestore";

/**
 * Per-user, fixed-window rate limiting for callable functions (Phase 2.5.3).
 *
 * WHY A TRANSACTION AND NOT A READ-THEN-WRITE: the abuse case is a client that
 * fires twenty calls in the same second. A read-then-write lets all twenty read
 * `callCount: 19` and all twenty increment to 20 — the limit is then 20 per
 * round trip, not 20 per hour, and the limit is decorative. Firestore
 * transactions fail on contention and retry, so concurrent calls serialise and
 * the count is exact.
 *
 * WHY A FIXED WINDOW AND NOT SLIDING/TOKEN-BUCKET: this guards a handful of
 * expensive callables against runaway loops and casual abuse, at a cost of one
 * document read per call. A sliding window costs more bookkeeping and would be
 * the wrong trade for a feature the user might legitimately hit 3 times in a
 * session. Stated limitation: a caller can burst 20 calls at 12:59 and 20 more
 * at 13:00, i.e. 40 within two minutes. That is acceptable against loops; it is
 * NOT a defence against a determined attacker with 40 legitimate-looking
 * exports, which is why the export path also costs an owner check and a claim
 * read.
 */

export interface RateLimitWindow {
  /** Inclusive cap on calls per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

/** Phase 2 defaults. Remote Config owns these from Phase 4 (spec 2.5.3). */
export const RATE_LIMITS = {
  generateExport: { limit: 20, windowMs: 60 * 60 * 1000 },
} as const satisfies Record<string, RateLimitWindow>;

export interface RateLimitResult {
  allowed: boolean;
  /** Calls already counted in the current window, including this one when allowed. */
  count: number;
  /** Epoch ms at which the window resets. */
  resetAt: number;
  /** False when the limit was hit. */
  remaining: number;
}

/**
 * Counts one call against `key`, or refuses it.
 *
 * Never throws for the caller: a Firestore failure inside the limiter is
 * *fail-closed* — the call is refused. Failing open would mean an outage of the
 * limiter becomes an outage of the limit, which is the moment it most needs to
 * work.
 */
export async function consumeRateLimit(
  db: Firestore,
  params: { uid: string; action: string; window?: RateLimitWindow; nowMs?: number }
): Promise<RateLimitResult> {
  const window = params.window ?? RATE_LIMITS.generateExport;
  const now = params.nowMs ?? Date.now();
  /*
   * One document per (user, action). Stored under the user so the path is
   * itself an ownership fact, and so a security rule (should this ever be read
   * by a client) can be written without a cross-document lookup.
   */
  const ref = db.collection("users").doc(params.uid).collection("rateLimits").doc(params.action);

  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : undefined;

      const windowStartMs =
        data?.windowStart instanceof Timestamp ? data.windowStart.toMillis() : null;

      const expired = windowStartMs === null || now - windowStartMs >= window.windowMs;
      const count = expired ? 0 : Number(data?.callCount ?? 0);
      const windowStart = expired ? now : (windowStartMs as number);

      const resetAt = windowStart + window.windowMs;

      if (count >= window.limit) {
        /*
         * Refused calls do NOT increment. Otherwise a client stuck in a retry
         * loop keeps pushing `resetAt` forward by staying over the limit, and the
         * user is locked out for as long as the bug keeps firing.
         */
        return { allowed: false, count, resetAt, remaining: 0 };
      }

      tx.set(
        ref,
        {
          action: params.action,
          callCount: count + 1,
          windowStart: Timestamp.fromMillis(windowStart),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return { allowed: true, count: count + 1, resetAt, remaining: window.limit - count - 1 };
    });
  } catch {
    // Fail closed. A limiter that cannot count must not wave traffic through.
    return { allowed: false, count: window.limit, resetAt: now + window.windowMs, remaining: 0 };
  }
}
