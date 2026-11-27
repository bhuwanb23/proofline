import { describe, expect, it } from "vitest";
import { isTransientError, withDeadline, withRetry } from "../src/ai/retry";

/**
 * Phase 2.1 — retry policy.
 *
 * These tests use injected `sleep`/`random` so the whole file runs in
 * milliseconds. A retry suite that actually waits is a suite nobody runs.
 */

const noSleep = () => Promise.resolve();

describe("isTransientError", () => {
  it("retries 429 and 5xx", () => {
    expect(isTransientError({ status: 429 })).toBe(true);
    expect(isTransientError({ status: 500 })).toBe(true);
    expect(isTransientError({ status: 503 })).toBe(true);
  });

  it("does NOT retry 4xx", () => {
    // A malformed request fails identically forever. Retrying it wastes the
    // user's time and then shows the same error, which reads as a hang.
    expect(isTransientError({ status: 400 })).toBe(false);
    expect(isTransientError({ status: 401 })).toBe(false);
    expect(isTransientError({ status: 403 })).toBe(false);
  });

  it("unwraps Firebase's nested customData.status", () => {
    expect(isTransientError({ customData: { status: 429 } })).toBe(true);
  });

  it("retries network-shaped messages", () => {
    expect(isTransientError(new Error("network error"))).toBe(true);
    expect(isTransientError(new Error("ECONNRESET"))).toBe(true);
    expect(isTransientError(new Error("socket hang up"))).toBe(true);
    expect(isTransientError(new Error("deadline exceeded"))).toBe(true);
  });

  it("does not retry a schema error", () => {
    // Deliberately excluded: the caller retries these ONCE by design, because
    // the failure is stochastic. It is not "transient" in the network sense.
    expect(isTransientError(new Error("The extraction model returned malformed JSON"))).toBe(false);
  });
});

describe("withRetry", () => {
  it("returns immediately on success", async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls += 1;
      return "ok";
    });
    expect(result.value).toBe("ok");
    expect(result.attempts).toBe(1);
    expect(calls).toBe(1);
  });

  it("retries a transient failure and succeeds", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("503 unavailable");
        return "recovered";
      },
      { maxAttempts: 3, sleep: noSleep, random: () => 0 }
    );
    expect(result.value).toBe("recovered");
    expect(calls).toBe(3);
  });

  it("gives up on a permanent error after ONE attempt", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        throw Object.assign(new Error("bad request"), { status: 400 });
      },
      { maxAttempts: 5, sleep: noSleep }
    );
    expect(result.value).toBeNull();
    expect(calls).toBe(1);
  });

  it("never rejects, even when every attempt throws", async () => {
    const result = await withRetry(
      async () => {
        throw new Error("500 internal");
      },
      { maxAttempts: 3, sleep: noSleep, random: () => 0 }
    );
    expect(result.value).toBeNull();
    expect(result.error).toBeInstanceOf(Error);
  });

  it("bounds total delay rather than waiting forever", async () => {
    let slept = 0;
    const result = await withRetry(
      async () => {
        throw new Error("500 internal");
      },
      {
        maxAttempts: 10,
        baseDelayMs: 1_000,
        maxTotalDelayMs: 2_500,
        // Full jitter would make this assertion nondeterministic; pin it high so
        // each delay is close to the exponential value.
        random: () => 0.99,
        sleep: async (ms) => {
          slept += ms;
        },
      }
    );
    expect(slept).toBeLessThanOrEqual(2_500);
    expect(result.totalDelayMs).toBeLessThanOrEqual(2_500);
  });

  it("jitters, so parallel retries do not arrive together", async () => {
    const delays: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        withRetry(
          async () => {
            throw new Error("429 rate limit");
          },
          {
            maxAttempts: 2,
            baseDelayMs: 1_000,
            // Deterministic stand-in for randomness across five callers.
            random: () => i / 5,
            sleep: async (ms) => {
              delays.push(ms);
            },
          }
        )
      )
    );
    // Five callers, five distinct wait times.
    expect(new Set(delays).size).toBe(5);
  });

  it("honours a caller-supplied shouldRetry", async () => {
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        throw new Error("500");
      },
      { maxAttempts: 5, shouldRetry: () => false, sleep: noSleep }
    );
    expect(calls).toBe(1);
  });
});

describe("withDeadline", () => {
  it("resolves when the work finishes in time", async () => {
    await expect(withDeadline(Promise.resolve("done"), 1_000, "test")).resolves.toBe("done");
  });

  it("rejects a promise that never settles", async () => {
    // The single most important guarantee in this file: a hung model call must
    // produce an error the retry path can see, not an eternal spinner.
    const never = new Promise<string>(() => undefined);
    await expect(withDeadline(never, 20, "model call")).rejects.toThrow(/timed out/);
  });
});
