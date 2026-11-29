import { describe, expect, it } from "vitest";
import {
  type OverrideRecord,
  buildExport,
  caveatsFor,
  isExportableOverride,
  monthKey,
  overridesPath,
  previousMonthWindow,
  summariseExport,
  toOverrideRecord,
} from "../src/export-overrides-pure.js";

/**
 * 4.4.3 step 1 — the monthly export.
 *
 * Everything here is pure: the month arithmetic, the filter, the flattening and
 * the payload. The Firestore scan and the Storage write are five lines of SDK
 * calls around these, and testing them would mean testing the emulator.
 */

const rec = (over: Partial<OverrideRecord> = {}): OverrideRecord => ({
  handoffId: "h1",
  claimId: "c1",
  ownerUid: "u1",
  claimText: "All tests pass.",
  claimType: "test_result",
  evidenceSummary: "11 passed, 1 failed",
  originalVerdict: "SUPPORTED",
  correctedVerdict: "CONTRADICTED",
  originalReasoning: "The diff shows the test suite was run.",
  overrideReason: "one test failed",
  deterministicEvidence: { testsPassed: 11, testsFailed: 1 },
  createdAtIso: "2026-10-04T10:00:00.000Z",
  updatedAtIso: "2026-10-05T09:00:00.000Z",
  ...over,
});

describe("monthKey", () => {
  it("formats as YYYY-MM in UTC", () => {
    expect(monthKey(new Date("2026-01-15T00:00:00Z"))).toBe("2026-01");
    expect(monthKey(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
  });

  it("uses UTC, not local time", () => {
    /*
     * 2026-11-01T00:30Z is still 31 October in US timezones. Formatting with
     * the server's local zone would name the export "2026-10" and then write a
     * file full of November records.
     */
    expect(monthKey(new Date("2026-11-01T00:30:00Z"))).toBe("2026-11");
  });
});

describe("previousMonthWindow", () => {
  it("returns the whole previous calendar month", () => {
    const w = previousMonthWindow(new Date("2026-11-01T09:00:00Z"));
    expect(w.month).toBe("2026-10");
    expect(w.start.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(w.end.toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });

  it("rolls the year back from January", () => {
    const w = previousMonthWindow(new Date("2027-01-01T09:00:00Z"));
    expect(w.month).toBe("2026-12");
    expect(w.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(w.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("handles February, including a leap year", () => {
    const w = previousMonthWindow(new Date("2028-03-01T09:00:00Z"));
    expect(w.month).toBe("2028-02");
    expect(w.end.toISOString()).toBe("2028-03-01T00:00:00.000Z");
  });

  it("REGRESSION: a retry later on the 1st exports the SAME month", () => {
    /*
     * The 4.2.4 `reportWeek` bug in a different job: if the window were
     * recomputed against the wall clock inside the query, or derived as
     * "now minus 30 days", a retry could export a different month than the run
     * it is retrying. The window is a function of the run instant alone.
     */
    const first = previousMonthWindow(new Date("2026-11-01T09:00:00Z"));
    const retry = previousMonthWindow(new Date("2026-11-01T21:00:00Z"));
    expect(retry.month).toBe(first.month);
    expect(retry.start.toISOString()).toBe(first.start.toISOString());
    expect(retry.end.toISOString()).toBe(first.end.toISOString());
  });

  it("is half-open, so no override is counted in two months", () => {
    const oct = previousMonthWindow(new Date("2026-11-01T09:00:00Z"));
    const nov = previousMonthWindow(new Date("2026-12-01T09:00:00Z"));
    // October's end is November's start: one instant, and it must belong to
    // exactly one of them.
    expect(oct.end.toISOString()).toBe(nov.start.toISOString());

    const boundary = oct.end.toISOString();
    const claim = { humanCorrected: true, updatedAt: boundary };
    expect(isExportableOverride(claim, oct)).toBe(false);
    expect(isExportableOverride(claim, nov)).toBe(true);
  });
});

describe("isExportableOverride", () => {
  const window = previousMonthWindow(new Date("2026-11-01T09:00:00Z"));

  it("accepts a corrected claim updated inside the month", () => {
    expect(
      isExportableOverride({ humanCorrected: true, updatedAt: "2026-10-15T12:00:00.000Z" }, window)
    ).toBe(true);
  });

  it("rejects a claim that was never corrected", () => {
    expect(
      isExportableOverride({ humanCorrected: false, updatedAt: "2026-10-15T12:00:00.000Z" }, window)
    ).toBe(false);
  });

  it("rejects a claim with no humanCorrected flag at all", () => {
    expect(isExportableOverride({ updatedAt: "2026-10-15T12:00:00.000Z" }, window)).toBe(false);
  });

  it("rejects an override made outside the month", () => {
    expect(
      isExportableOverride({ humanCorrected: true, updatedAt: "2026-09-30T23:59:59.000Z" }, window)
    ).toBe(false);
    expect(
      isExportableOverride({ humanCorrected: true, updatedAt: "2026-11-01T00:00:00.000Z" }, window)
    ).toBe(false);
  });

  it("counts by updatedAt, so an older handoff corrected this month IS included", () => {
    /*
     * A claim created in August and corrected in October belongs in October:
     * October is when the evidence about the model's failure appeared.
     */
    expect(
      isExportableOverride(
        {
          humanCorrected: true,
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z",
        },
        window
      )
    ).toBe(true);
  });

  it("rejects a missing or unparseable updatedAt rather than guessing", () => {
    expect(isExportableOverride({ humanCorrected: true }, window)).toBe(false);
    expect(isExportableOverride({ humanCorrected: true, updatedAt: "sometime" }, window)).toBe(
      false
    );
  });

  it("requires humanCorrected === true, not truthy", () => {
    // Firestore can hold any value here from a bad client; "true" as a string
    // must not pass a gate that decides what the model is judged on.
    expect(
      isExportableOverride(
        { humanCorrected: "true", updatedAt: "2026-10-15T12:00:00.000Z" },
        window
      )
    ).toBe(false);
  });
});

describe("toOverrideRecord", () => {
  it("flattens a Firestore claim document", () => {
    const r = toOverrideRecord(
      "h1",
      "c1",
      {
        text: "All tests pass.",
        claimType: "test_result",
        evidenceSummary: "11 passed, 1 failed",
        verdict: "CONTRADICTED",
        originalVerdict: "SUPPORTED",
        originalReasoning: "the suite was run",
        overrideReason: "one failed",
        deterministicEvidence: { testsPassed: 11, testsFailed: 1 },
        createdAt: "2026-10-04T10:00:00.000Z",
        updatedAt: "2026-10-05T09:00:00.000Z",
      },
      "u1"
    );
    expect(r.claimText).toBe("All tests pass.");
    expect(r.originalVerdict).toBe("SUPPORTED");
    expect(r.correctedVerdict).toBe("CONTRADICTED");
    expect(r.deterministicEvidence).toEqual({ testsPassed: 11, testsFailed: 1 });
  });

  it("uses null, not empty strings, for absent optional fields", () => {
    /*
     * An empty string is a value: a later analysis would count it as "the human
     * gave a reason" and compute a reasoning-coverage rate that is wrong.
     */
    const r = toOverrideRecord("h1", "c1", { verdict: "SUPPORTED" }, "u1");
    expect(r.overrideReason).toBeNull();
    expect(r.originalReasoning).toBeNull();
    expect(r.originalVerdict).toBeNull();
    expect(r.deterministicEvidence).toBeNull();
  });

  it("tolerates a non-object deterministicEvidence", () => {
    const r = toOverrideRecord(
      "h1",
      "c1",
      { verdict: "SUPPORTED", deterministicEvidence: "oops" },
      "u1"
    );
    expect(r.deterministicEvidence).toBeNull();
  });
});

describe("buildExport", () => {
  it("sorts records so two runs produce identical files", () => {
    // A file that reorders itself makes a diff between two months unreadable.
    const a = buildExport(
      "2026-10",
      [rec({ claimId: "c2" }), rec({ claimId: "c1" })],
      new Date("2026-11-01T09:00:00Z")
    );
    expect(a.records.map((r) => r.claimId)).toEqual(["c1", "c2"]);
  });

  it("stamps the count and the month", () => {
    const e = buildExport("2026-10", [rec()], new Date("2026-11-01T09:00:00Z"));
    expect(e.count).toBe(1);
    expect(e.month).toBe("2026-10");
    expect(e.schemaVersion).toBe(1);
    expect(e.generatedAt).toBe("2026-11-01T09:00:00.000Z");
  });

  it("handles an empty month", () => {
    const e = buildExport("2026-10", [], new Date("2026-11-01T09:00:00Z"));
    expect(e.count).toBe(0);
    expect(e.records).toEqual([]);
  });
});

describe("caveatsFor", () => {
  it("always states the pre-4.4 reasoning loss", () => {
    // The file outlives the conversation that produced it. Someone opening it
    // in six months must not have to read the source to learn this.
    const c = caveatsFor([rec()]);
    expect(c.join(" ")).toMatch(/overwriting the model's reasoning/);
  });

  it("calls out an export where EVERY record lacks originalReasoning", () => {
    const c = caveatsFor([rec({ originalReasoning: null }), rec({ originalReasoning: null })]);
    expect(c.join(" ")).toMatch(/EVERY record/);
  });

  it("does not cry wolf when at least one record has it", () => {
    const c = caveatsFor([rec({ originalReasoning: null }), rec({ originalReasoning: "why" })]);
    expect(c.join(" ")).not.toMatch(/EVERY record/);
  });
});

describe("summariseExport", () => {
  it("says so plainly when there is nothing to analyse", () => {
    const e = buildExport("2026-10", [], new Date("2026-11-01T09:00:00Z"));
    expect(summariseExport(e)).toMatch(/0 overrides/);
  });

  it("counts by claim type and by stated reasons", () => {
    const e = buildExport(
      "2026-10",
      [
        rec({ claimId: "c1", claimType: "test_result" }),
        rec({ claimId: "c2", claimType: "test_result" }),
        rec({ claimId: "c3", claimType: "deployment", overrideReason: null }),
      ],
      new Date("2026-11-01T09:00:00Z")
    );
    const s = summariseExport(e);
    expect(s).toMatch(/3 overrides/);
    expect(s).toMatch(/test_result=2/);
    expect(s).toMatch(/deployment=1/);
    expect(s).toMatch(/2 with a stated reason/);
  });
});

describe("overridesPath", () => {
  it("keys the file by month so each month is one object", () => {
    expect(overridesPath("2026-10")).toBe("override-exports/2026-10/overrides.json");
  });
});
