import { NPS_FOLLOW_UP_MAX, npsBand } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";

/**
 * Cross-check: the payload `submitNpsResponse` builds must be accepted by the
 * rules this repo ships.
 *
 * The rules live in `firebase/firestore.rules` and are tested against the
 * emulator in `rules.test.ts`; the payload is built in `@proofline/firebase-layer`.
 * Neither test can see the other, and the failure mode of them disagreeing is a
 * PERMISSION_DENIED in production that reads to the user as a lost survey.
 *
 * So this file asserts the SHAPE the rules require, using the same band logic
 * the writer uses.
 */

/** What `submitNpsResponse` writes, minus the server timestamp. */
function payloadFor(score: number, round: "mid" | "final", followUpText?: string | null) {
  const band = npsBand(score);
  const text = (followUpText ?? "").trim().slice(0, NPS_FOLLOW_UP_MAX);
  return {
    score,
    surveyRound: round,
    ...(band === "passive"
      ? {}
      : { ...(text.length > 0 ? { followUpText: text } : {}), followUpKind: band }),
  };
}

/** The key + band constraints the rules enforce, mirroring them here. */
function rulesAccept(p: Record<string, unknown>): boolean {
  const allowed = ["score", "surveyRound", "followUpText", "followUpKind"];
  if (Object.keys(p).some((k) => !allowed.includes(k))) return false;
  const score = p.score as number;
  if (!Number.isInteger(score) || score < 0 || score > 10) return false;
  const kind = p.followUpKind;
  if (score >= 9 && kind != null && kind !== "promoter") return false;
  if (score <= 6 && kind != null && kind !== "detractor") return false;
  if (score >= 7 && score <= 8 && kind != null) return false;
  const text = p.followUpText;
  if (text != null && (typeof text !== "string" || text.length > 1_000)) return false;
  return true;
}

describe("nps payload agrees with the shipped rules", () => {
  it("is accepted for every score 0–10, with and without text", () => {
    for (let score = 0; score <= 10; score += 1) {
      for (const round of ["mid", "final"] as const) {
        for (const text of [undefined, "something", "   ", "x".repeat(2_000)]) {
          const p = payloadFor(score, round, text);
          expect(rulesAccept(p), `score ${score} text ${String(text).slice(0, 8)}`).toBe(true);
        }
      }
    }
  });

  it("would be rejected if the kind were taken from the caller", () => {
    // The counterfactual: this is the bug the derivation prevents.
    const wrong = { ...payloadFor(10, "mid", "great"), followUpKind: "detractor" };
    expect(rulesAccept(wrong)).toBe(false);
  });

  it("would be rejected without truncation", () => {
    const untruncated = {
      score: 9,
      surveyRound: "mid",
      followUpKind: "promoter",
      followUpText: "x".repeat(2_000),
    };
    expect(rulesAccept(untruncated)).toBe(false);
  });
});
