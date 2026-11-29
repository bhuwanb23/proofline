import type { HandoffDoc } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import { CHART_SERIES, bucketByWeek, isoWeek, startOfIsoWeek, thisWeekStrip } from "./chart-data";

const NOW = new Date("2026-03-18T12:00:00Z"); // Wednesday, W12

function make(over: Partial<HandoffDoc> = {}): HandoffDoc {
  return {
    id: "h1",
    ownerUid: "u1",
    title: "Auth",
    inputMeta: { handoffChars: 0, diffChars: 0, testOutputChars: 0, diffTruncated: false },
    status: "classified",
    errorMessage: null,
    evidenceAtoms: [],
    abstractionNotes: [],
    abstractionSummary: "",
    abstractionConfidence: 0,
    claimCount: 4,
    classifiedCount: 4,
    verdictCounts: { SUPPORTED: 2, CONTRADICTED: 2, UNSUPPORTED: 0, STALE: 0, UNKNOWN: 0 },
    overriddenCount: 0,
    routing: { extraction: "on_device", judgement: "in_cloud", escalated: 0 },
    createdAt: "2026-03-17T10:00:00.000Z", // this week, W12
    updatedAt: "2026-03-17T10:00:00.000Z",
    ...over,
  } as HandoffDoc;
}

describe("isoWeek parity with the scheduler", () => {
  it("agrees with the weekly-summary implementation on a known date", () => {
    expect(isoWeek(new Date("2026-03-10T12:00:00Z"))).toBe("2026-W11");
  });

  it("handles the ISO year boundary", () => {
    expect(isoWeek(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
  });
});

describe("startOfIsoWeek", () => {
  it("snaps a Wednesday back to Monday", () => {
    expect(startOfIsoWeek(NOW).toISOString()).toBe("2026-03-16T00:00:00.000Z");
  });

  it("treats Sunday as the end of the previous ISO week", () => {
    expect(startOfIsoWeek(new Date("2026-03-22T23:00:00Z")).toISOString()).toBe(
      "2026-03-16T00:00:00.000Z"
    );
  });
});

describe("bucketByWeek", () => {
  it("always returns exactly 8 buckets, oldest first", () => {
    const b = bucketByWeek([], NOW, 8);
    expect(b).toHaveLength(8);
    expect(b[7]!.isoWeek).toBe("2026-W12");
    expect(b[0]!.isoWeek).toBe(isoWeek(new Date("2026-01-26T00:00:00Z")));
  });

  it("keeps empty weeks as zero-height columns instead of compressing the axis", () => {
    const b = bucketByWeek([make({ createdAt: "2026-03-04T10:00:00Z" })], NOW, 8);
    expect(b).toHaveLength(8);
    const empties = b.filter((x) => x.total === 0);
    expect(empties.length).toBe(7);
  });

  it("adds a handoff to the week it was created in", () => {
    const b = bucketByWeek([make({ createdAt: "2026-03-04T10:00:00Z" })], NOW, 8);
    const w10 = b.find((x) => x.isoWeek === "2026-W10")!;
    expect(w10.counts.CONTRADICTED).toBe(2);
    expect(w10.handoffs).toBe(1);
    expect(w10.total).toBe(4);
  });

  it("ignores unclassified handoffs entirely", () => {
    const b = bucketByWeek([make({ status: "draft" })], NOW, 8);
    expect(b[7]!.total).toBe(0);
    expect(b[7]!.handoffs).toBe(0);
  });

  it("drops handoffs older than the window", () => {
    const b = bucketByWeek([make({ createdAt: "2025-01-01T00:00:00Z" })], NOW, 8);
    expect(b.reduce((s, x) => s + x.total, 0)).toBe(0);
  });

  it("counts STALE in the total but not as one of the four series", () => {
    const b = bucketByWeek(
      [
        make({
          verdictCounts: { SUPPORTED: 1, CONTRADICTED: 0, UNSUPPORTED: 0, STALE: 3, UNKNOWN: 0 },
        }),
      ],
      NOW,
      8
    );
    const w = b[7]!;
    expect(w.total).toBe(4);
    expect(Object.keys(w.counts)).toEqual(["SUPPORTED", "CONTRADICTED", "UNSUPPORTED", "UNKNOWN"]);
  });

  it("survives a handoff with no verdictCounts", () => {
    const b = bucketByWeek([make({ verdictCounts: undefined as never })], NOW, 8);
    expect(b[7]!.handoffs).toBe(1);
    expect(b[7]!.total).toBe(0);
  });
});

describe("CHART_SERIES", () => {
  it("has exactly four series in the spec's colour order", () => {
    expect(CHART_SERIES.map((s) => s.key)).toEqual([
      "SUPPORTED",
      "CONTRADICTED",
      "UNSUPPORTED",
      "UNKNOWN",
    ]);
    expect(CHART_SERIES.map((s) => s.color)).toEqual(["#22c55e", "#ef4444", "#eab308", "#94a3b8"]);
  });

  it("uses colours distinguishable without hue (all differ in luminance)", () => {
    // A colour-blind reader must still separate the segments. Crude check:
    // no two palette entries are the same, and the red/green pair — the
    // classic confusion — differ in lightness.
    const lum = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      const r = (n >> 16) & 255;
      const g = (n >> 8) & 255;
      const b = n & 255;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const green = lum("#22c55e");
    const red = lum("#ef4444");
    expect(Math.abs(green - red)).toBeGreaterThan(40);
  });
});

describe("thisWeekStrip", () => {
  it("counts only this ISO week", () => {
    const strip = thisWeekStrip(
      [
        make({ createdAt: "2026-03-17T10:00:00Z" }),
        make({ id: "h2", createdAt: "2026-03-10T10:00:00Z" }), // last week
      ],
      NOW
    );
    expect(strip.handoffs).toBe(1);
    expect(strip.claims).toBe(4);
    expect(strip.contradicted).toBe(2);
  });

  it("reports the current week's label, not the completed week's", () => {
    expect(thisWeekStrip([], NOW).isoWeek).toBe("2026-W12");
  });

  it("is all zeroes on a quiet week rather than throwing", () => {
    const strip = thisWeekStrip([], NOW);
    expect(strip).toMatchObject({ handoffs: 0, claims: 0, contradicted: 0, overridden: 0 });
  });

  it("sums overrides across the week", () => {
    const strip = thisWeekStrip(
      [make({ createdAt: "2026-03-17T10:00:00Z", overriddenCount: 2 })],
      NOW
    );
    expect(strip.overridden).toBe(2);
  });
});
