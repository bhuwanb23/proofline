/**
 * Retry with exponential backoff and jitter (Phase 2.1, category B/C).
 *
 * The rules, and why each exists:
 *
 *   1. **Only retry what can succeed on a retry.** A 400 due to a malformed
 *      prompt will fail identically forever. Retrying it wastes eight seconds of
 *      the user's life and then shows the same error, which reads as a hang.
 *   2. **Jitter.** Five claims classify in parallel; without jitter their
 *      retries fire in lockstep and hammer a service that just told us to slow
 *      down. Full jitter (random 0..delay) is the AWS-recommended variant and it
 *      is what makes a thundering herd disperse.
 *   3. **Bounded total time.** A retry policy without a ceiling turns a 3-second
 *      failure into a 60-second one during a demo. The caller gets the last real
 *      error, not a timeout invented by the retrier.
 */

export interface RetryOptions {
  /** Total attempts including the first. */
  maxAttempts?: number;
  /** Base delay in ms; attempt n waits ~base * 2^(n-1). */
  baseDelayMs?: number;
  /** Hard ceiling on the sum of all waits. */
  maxTotalDelayMs?: number;
  /** Return false to stop retrying immediately. */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  /** Called before each wait — used for progress messaging. */
  onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
  /** Injectable for tests; defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests; defaults to Math.random. */
  random?: () => number;
}

const DEFAULTS = {
  maxAttempts: 3,
  baseDelayMs: 600,
  maxTotalDelayMs: 8_000,
} as const;

/**
 * Classifies an error as worth retrying.
 *
 * The AI SDKs surface HTTP status through assorted shapes, so this checks the
 * message as well as numeric fields. Anything not clearly transient is treated
 * as permanent: a wrong retry costs seconds, and a wrong *give-up* costs the
 * user a working product, so the asymmetry favours retrying only what is known
 * to be transient.
 */
export function isTransientError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const status = extractStatus(err);

  if (status !== null) {
    if (status === 429) return true;
    if (status >= 500) return true;
    if (status >= 400) return false;
  }

  if (/timeout|ETIMEDOUT|deadline/i.test(message)) return true;
  if (/network|fetch|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(message)) return true;
  if (/rate.?limit|quota|RESOURCE_EXHAUSTED|too many requests/i.test(message)) return true;
  if (/internal|unavailable|503|502|500/i.test(message)) return true;

  // A JSON/schema failure is retried once by the caller deliberately (see
  // classifyClaim) because it is genuinely stochastic — the same prompt can
  // return valid JSON on the second try. It is NOT transient in the network
  // sense, so it is not included here.
  return false;
}

function extractStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const candidate = err as Record<string, unknown>;
  for (const key of ["status", "statusCode", "code"]) {
    const value = candidate[key];
    if (typeof value === "number" && value >= 100 && value <= 599) return value;
  }
  // Firebase wraps HTTP errors: `{ customData: { status: 429 } }`
  const custom = candidate.customData;
  if (typeof custom === "object" && custom !== null) {
    const nested = (custom as Record<string, unknown>).status;
    if (typeof nested === "number") return nested;
  }
  return null;
}

export interface RetryOutcome<T> {
  value: T | null;
  error: unknown;
  attempts: number;
  totalDelayMs: number;
}

/**
 * Runs `fn` with retries. Resolves — never rejects — so the caller always gets a
 * decision rather than an exception it must remember to catch.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {}
): Promise<RetryOutcome<T>> {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const baseDelay = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxTotal = options.maxTotalDelayMs ?? DEFAULTS.maxTotalDelayMs;
  const shouldRetry = options.shouldRetry ?? ((err: unknown) => isTransientError(err));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = options.random ?? Math.random;

  let totalDelay = 0;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const value = await fn(attempt);
      return { value, error: null, attempts: attempt, totalDelayMs: totalDelay };
    } catch (err) {
      lastError = err;

      const isLast = attempt === maxAttempts;
      if (isLast || !shouldRetry(err, attempt)) break;

      const exponential = baseDelay * 2 ** (attempt - 1);
      // Full jitter: a random point in [0, exponential]. Claims retry in
      // parallel, and a fixed delay makes five requests arrive together.
      const delay = Math.floor(random() * exponential);

      if (totalDelay + delay > maxTotal) break;
      totalDelay += delay;
      options.onRetry?.(attempt, delay, err);
      await sleep(delay);
    }
  }

  return { value: null, error: lastError, attempts: maxAttempts, totalDelayMs: totalDelay };
}

/**
 * A per-call deadline.
 *
 * Distinct from retry: this bounds a *single* attempt. A model call that hangs
 * without erroring is worse than one that fails, because nothing triggers the
 * retry path and the UI spins forever — the exact "loading spinner that never
 * resolves" the Phase 1 success condition forbids.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Model call deadlines. Generous enough for a cold cloud call, short enough to recover. */
export const AI_CALL_DEADLINE_MS = 30_000;
export const DEVICE_INIT_DEADLINE_MS = 15_000;
