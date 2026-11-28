import { NEGATIVE_REASONS, normalizeVerdictFeedback } from "@proofline/beta-metrics";
import { describe, expect, it } from "vitest";

/**
 * `at` is injected rather than read from the clock inside the function, so that
 * the value a claim stores is the same one a test asserts on. That is why every
 * call below passes it explicitly.
 */
const AT = "2026-11-27T10:00:00.000Z";

/**
 * The contract between the 👍/👎 widget and the write path.
 *
 * No DOM here on purpose — the repo has no jsdom, and adding one to assert that
 * a div was clicked would test React rather than this product. What actually
 * breaks in a feedback widget is subtler and lives in the data: a 👎 submitted
 * without a reason, a reason the rules do not recognise, or free text long
 * enough to fail the 1,000-character schema limit. Those are what this pins, and
 * they are exactly the paths where the rules would DENY the write.
 */
describe("verdict feedback contract", () => {
  it("accepts a 👍 with no reason, because there is nothing to explain", () => {
    // Spec 3.3.1: 👍 gets "Thanks for the feedback" and NO follow-up. The
    // reason field must therefore be legitimately absent, not empty-string.
    const r = normalizeVerdictFeedback({ sentiment: "positive" }, AT);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.reason).toBeNull();
      expect(r.value.detail).toBeNull();
    }
  });

  it("rejects a 👎 with no reason against the four the rules allow", () => {
    // The Firestore rule requires `reason != null` for a negative sentiment.
    // If the client let this through, the write would be PERMISSION_DENIED and
    // the user would have filled in a dialog for nothing.
    const r = normalizeVerdictFeedback({ sentiment: "negative" }, AT);
    expect(r).toEqual({ ok: false, error: "reason_required" });
  });

  it("has exactly the four reasons spec 3.3.1 lists", () => {
    expect([...NEGATIVE_REASONS]).toEqual([
      "verdict_incorrect",
      "evidence_insufficient",
      "claim_extraction",
      "other",
    ]);
  });

  it("rejects a reason outside the closed set", () => {
    // A typo'd reason would pass a loose string check and then be denied by the
    // rule, which reads to the user as the app losing their feedback.
    // Cast, because the TYPE already rejects this — the function is reached from
    // JSON on the wire (a stored doc, a replay), where TypeScript does not run.
    const r = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "bad_verdict" } as never,
      AT
    );
    expect(r).toEqual({ ok: false, error: "unknown_reason" });
  });

  it("trims a blank detail to null rather than storing whitespace", () => {
    const r = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "other", detail: "   " },
      AT
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.detail).toBeNull();
  });

  it("caps detail at 1,000 characters, the documented limit", () => {
    // The user is invited to write "one sentence". A paste of a whole PR review
    // must not become a denied write.
    const r = normalizeVerdictFeedback(
      { sentiment: "negative", reason: "verdict_incorrect", detail: "x".repeat(1_500) },
      AT
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.detail?.length).toBe(1_000);
  });
});
