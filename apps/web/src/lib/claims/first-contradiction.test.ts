import type { ClaimDoc } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import { NUDGE_COPY, pickContradictionNudge } from "./first-contradiction";

function claim(over: Partial<ClaimDoc> & { id: string }): ClaimDoc {
  return {
    handoffId: "h1",
    text: "a claim",
    claimType: "completion",
    evidenceSummary: "",
    citedAtomIds: [],
    verdict: null,
    verdictSource: null,
    verdictReasoning: null,
    humanCorrected: false,
    originalVerdict: null,
    userFeedback: null,
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    ...over,
  } as ClaimDoc;
}

describe("pickContradictionNudge", () => {
  it("shows nothing when no claim is contradicted", () => {
    const r = pickContradictionNudge({
      claims: [
        claim({ id: "h1_ca", verdict: "SUPPORTED" }),
        claim({ id: "h1_cb", verdict: "UNSUPPORTED" }),
      ],
      dismissed: false,
    });
    expect(r.show).toBe(false);
  });

  it("picks the author's FIRST contradicted claim, not the array's first", () => {
    // Classification lands out of order: claim 2 finished before claim 1.
    const r = pickContradictionNudge({
      claims: [
        claim({ id: "h1_c2", verdict: "CONTRADICTED" }),
        claim({ id: "h1_c0", verdict: "SUPPORTED" }),
        claim({ id: "h1_c1", verdict: "CONTRADICTED" }),
      ],
      dismissed: false,
    });
    expect(r.show).toBe(true);
    if (r.show) expect(r.claimId).toBe("h1_c1");
  });

  it("ignores a claim the user already overrode", () => {
    // humanCorrected means they have already engaged with the evidence.
    const r = pickContradictionNudge({
      claims: [
        claim({ id: "h1_c0", verdict: "CONTRADICTED", humanCorrected: true }),
        claim({ id: "h1_c1", verdict: "CONTRADICTED" }),
      ],
      dismissed: false,
    });
    expect(r.show).toBe(true);
    if (r.show) expect(r.claimId).toBe("h1_c1");
  });

  it("shows nothing when the only contradiction was overridden", () => {
    const r = pickContradictionNudge({
      claims: [claim({ id: "h1_ca", verdict: "CONTRADICTED", humanCorrected: true })],
      dismissed: false,
    });
    expect(r.show).toBe(false);
  });

  it("is spent once dismissed — it teaches once, then gets out of the way", () => {
    const r = pickContradictionNudge({
      claims: [claim({ id: "h1_c0", verdict: "CONTRADICTED" })],
      dismissed: true,
    });
    expect(r.show).toBe(false);
  });

  it("does not count a still-classifying claim as contradicted", () => {
    const r = pickContradictionNudge({
      claims: [claim({ id: "h1_ca", verdict: null })],
      dismissed: false,
    });
    expect(r.show).toBe(false);
  });

  it("does not nudge on UNKNOWN — 'see why' on a shrug answers nothing", () => {
    const r = pickContradictionNudge({
      claims: [claim({ id: "h1_ca", verdict: "UNKNOWN" })],
      dismissed: false,
    });
    expect(r.show).toBe(false);
  });

  it("handles an empty list", () => {
    expect(pickContradictionNudge({ claims: [], dismissed: false }).show).toBe(false);
  });

  it("has copy that asks the question the verdict raised", () => {
    expect(NUDGE_COPY.prompt).toBe("See why");
    expect(NUDGE_COPY.description.length).toBeGreaterThan(10);
  });
});
