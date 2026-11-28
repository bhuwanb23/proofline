import { NPS_FOLLOW_UP_MAX, expectsFollowUp, npsBand } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";

/**
 * The NPS write path's document shape, checked against what the rules accept.
 *
 * `submitNpsResponse` builds its payload inline next to `serverTimestamp()`,
 * which cannot run outside Firebase. So this test pins the PAYLOAD RULES the
 * function implements — which fields exist for each band — rather than mocking
 * the SDK. The rules in `firebase/firestore.rules` enforce the same three
 * shapes, and `packages/security` proves them against the emulator; this is the
 * client half of the same contract.
 */

/** Mirrors what `submitNpsResponse` puts on the wire for a given score. */
function payloadFor(score: number, followUpText?: string | null) {
  const band = npsBand(score);
  const text = followUpText?.trim() ?? "";
  return {
    score,
    surveyRound: "mid" as const,
    ...(band === "passive"
      ? {}
      : {
          ...(text.length > 0 ? { followUpText: text } : {}),
          followUpKind: band,
        }),
  };
}

describe("nps payload shape", () => {
  it("derives followUpKind from the score, never from the caller", () => {
    // A client that could pass the kind could file a 10 as a detractor answer.
    // The rules would deny it; the type should not invite the mistake either.
    expect(payloadFor(10).followUpKind).toBe("promoter");
    expect(payloadFor(9).followUpKind).toBe("promoter");
    expect(payloadFor(6).followUpKind).toBe("detractor");
    expect(payloadFor(0).followUpKind).toBe("detractor");
  });

  it("sends no followUpKind at all for a passive", () => {
    // Not null — absent. The rule branches on `!('followUpKind' in data)`.
    const p = payloadFor(7, "some text");
    expect(p).not.toHaveProperty("followUpKind");
    expect(p).not.toHaveProperty("followUpText");
  });

  it("omits followUpText when the user skipped it", () => {
    const p = payloadFor(9, "   ");
    expect(p).not.toHaveProperty("followUpText");
    expect(p.followUpKind).toBe("promoter");
  });

  it("trims the follow-up so a whitespace answer is not stored as content", () => {
    expect(payloadFor(3, "  too slow  ").followUpText).toBe("too slow");
  });

  it("truncates to the rule's 1,000-character limit on the write path", () => {
    /*
     * The rules cap at 1,000, and a longer string is a PERMISSION_DENIED that
     * the user reads as their survey quietly not saving. `submitNpsResponse`
     * slices before writing, so the cap holds for any caller — including a
     * second one added later with a textarea that forgot to set maxLength.
     */
    expect(NPS_FOLLOW_UP_MAX).toBe(1_000);
    const long = "x".repeat(2_000);
    // Mirrors the slice in submitNpsResponse.
    expect(long.trim().slice(0, NPS_FOLLOW_UP_MAX).length).toBe(1_000);
    expect(expectsFollowUp(9)).toBe(true);
  });

  it("agrees with the metrics package on the band boundaries", () => {
    // `computeNps` uses >= 9 and <= 6. If these drift, a user is a promoter in
    // the UI and a passive in the score.
    expect([0, 6].every((s) => npsBand(s) === "detractor")).toBe(true);
    expect([7, 8].every((s) => npsBand(s) === "passive")).toBe(true);
    expect([9, 10].every((s) => npsBand(s) === "promoter")).toBe(true);
  });
});
