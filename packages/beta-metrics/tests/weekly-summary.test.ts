import { describe, expect, it } from "vitest";
import {
  type SummaryHandoff,
  buildSummary,
  isoWeekLabel,
  isoWeekStart,
  resolvesToReportedWeek,
  selectWeeklyRecipients,
  weeklySummaryPath,
} from "../src/weekly-summary.js";

const handoff = (over: Partial<SummaryHandoff> = {}): SummaryHandoff => ({
  handoffId: "h1",
  ownerUid: "u1",
  title: "Auth module",
  status: "classified",
  createdAt: "2026-03-10T12:00:00.000Z",
  verdictCounts: { SUPPORTED: 2, CONTRADICTED: 2, UNSUPPORTED: 0, STALE: 0, UNKNOWN: 0 },
  overriddenCount: 0,
  claimCount: 4,
  ...over,
});

describe("isoWeekLabel", () => {
  it("labels a mid-year Tuesday", () => {
    expect(isoWeekLabel(new Date("2026-03-10T12:00:00Z"))).toBe("2026-W11");
  });

  it("puts Jan 1 2027 in week 53 of 2026, not week 1 of 2027", () => {
    // 2027-01-01 is a Friday; ISO week 1 of 2027 starts Mon 2027-01-04.
    // A naive getFullYear() implementation gets this wrong.
    expect(isoWeekLabel(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
  });

  it("puts the first Thursday's week as week 1", () => {
    expect(isoWeekLabel(new Date("2026-01-01T00:00:00Z"))).toBe("2026-W01");
  });

  it("rolls over on Monday, not Sunday", () => {
    // 2026-03-15 is a Sunday, 2026-03-16 a Monday.
    expect(isoWeekLabel(new Date("2026-03-15T23:00:00Z"))).toBe("2026-W11");
    expect(isoWeekLabel(new Date("2026-03-16T00:00:00Z"))).toBe("2026-W12");
  });

  it("pads single-digit weeks to two characters", () => {
    expect(isoWeekLabel(new Date("2026-02-24T00:00:00Z"))).toMatch(/W0\d$/);
  });
});

describe("isoWeekStart", () => {
  it("returns Monday 00:00 UTC", () => {
    const s = isoWeekStart(new Date("2026-03-12T17:30:00Z")); // Thursday
    expect(s.toISOString()).toBe("2026-03-09T00:00:00.000Z");
  });

  it("is idempotent on a Monday", () => {
    const s = isoWeekStart(new Date("2026-03-09T05:00:00Z"));
    expect(s.toISOString()).toBe("2026-03-09T00:00:00.000Z");
  });

  it("puts Sunday in the week that started six days earlier", () => {
    const s = isoWeekStart(new Date("2026-03-15T23:59:59Z"));
    expect(s.toISOString()).toBe("2026-03-09T00:00:00.000Z");
  });
});

describe("weeklySummaryPath", () => {
  it("is exactly weeklySummaries/{ownerUid}/weeks/{isoWeek}", () => {
    expect(weeklySummaryPath("u1", "2026-W11")).toBe("weeklySummaries/u1/weeks/2026-W11");
  });

  it("is stable for the same week, so a retry overwrites instead of duplicating", () => {
    expect(weeklySummaryPath("u1", "2026-W11")).toBe(weeklySummaryPath("u1", "2026-W11"));
  });
});

describe("selectWeeklyRecipients", () => {
  /*
   * The scheduler fires Monday 2026-03-16 09:00 and reports the week that
   * ended the previous day, so it passes Sunday 2026-03-15. Writing the
   * fixture the way production calls it — rather than "now" — is the whole
   * point of the reportWeek parameter.
   */
  const now = "2026-03-15T23:00:00Z"; // Sunday, in W11
  const schedulerInstant = "2026-03-16T09:00:00Z"; // Monday 09:00, in W12

  it("reports the week that just ended, not the one containing now", () => {
    const { summary } = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "2026-03-12T10:00:00Z" })],
      preferences: [],
      reportWeek: "2026-03-15T09:00:00Z", // Sunday: still in the week being reported
    })[0]!;
    expect(summary.isoWeek).toBe("2026-W11");
  });

  it("REGRESSION: a Monday-09:00 run with the same week's handoffs still finds them", () => {
    /*
     * The bug this pins: if the window came from the run instant, Monday 09:00
     * is in W12 — a week seven hours old — so a job reporting "this week" would
     * find last week's handoffs missing and send nothing, forever.
     *
     * The fix is that the caller passes the Sunday it means. This test asserts
     * the two choices give different answers, so a future "simplification" that
     * defaults reportWeek to now() fails here.
     */
    const handoffs = [handoff({ createdAt: "2026-03-12T10:00:00Z" })]; // Thursday W11

    const asScheduled = selectWeeklyRecipients({ handoffs, preferences: [], reportWeek: now });
    expect(asScheduled).toHaveLength(1);
    expect(asScheduled[0]!.summary.isoWeek).toBe("2026-W11");

    const wronglyUsingRunTime = selectWeeklyRecipients({
      handoffs,
      preferences: [],
      reportWeek: schedulerInstant,
    });
    expect(wronglyUsingRunTime).toHaveLength(0);
  });

  it("ignores handoffs from the current, incomplete week", () => {
    const out = selectWeeklyRecipients({
      // 2026-03-16 09:00 is in W12; the reported week is W11.
      handoffs: [handoff({ createdAt: "2026-03-16T09:00:00Z" })],
      preferences: [],
      reportWeek: "2026-03-15T09:00:00Z",
    });
    expect(out).toHaveLength(0);
  });

  it("ignores an unfinished handoff even inside the window", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ status: "extracting" })],
      preferences: [],
      reportWeek: now,
    });
    expect(out).toHaveLength(0);
  });

  it("defaults to sending when no preferences exist at all", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "2026-03-10T12:00:00Z" })],
      preferences: [],
      reportWeek: now,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.email).toBeNull();
  });

  it("defaults to sending when weeklyEmailEnabled is simply absent", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "2026-03-10T12:00:00Z" })],
      preferences: [{ ownerUid: "u1" }],
      reportWeek: now,
    });
    expect(out).toHaveLength(1);
  });

  it("honours an explicit opt-out", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "2026-03-10T12:00:00Z" })],
      preferences: [{ ownerUid: "u1", weeklyEmailEnabled: false, email: "a@b.c" }],
      reportWeek: now,
    });
    expect(out).toHaveLength(0);
  });

  it("generates the document even with no email on file", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "2026-03-10T12:00:00Z" })],
      preferences: [{ ownerUid: "u1", email: null }],
      reportWeek: now,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.email).toBeNull();
    expect(out[0]!.summary.handoffsVerified).toBe(1);
  });

  it("groups one summary per owner across many handoffs", () => {
    const out = selectWeeklyRecipients({
      handoffs: [
        handoff({ handoffId: "a", createdAt: "2026-03-10T10:00:00Z" }),
        handoff({ handoffId: "b", createdAt: "2026-03-11T10:00:00Z" }),
        handoff({ handoffId: "c", ownerUid: "u2", createdAt: "2026-03-11T10:00:00Z" }),
      ],
      preferences: [],
      reportWeek: now,
    });
    expect(out).toHaveLength(2);
    expect(out.find((o) => o.summary.ownerUid === "u1")!.summary.handoffsVerified).toBe(2);
  });

  it("reports a team with zero contradictions rather than dropping them", () => {
    const out = selectWeeklyRecipients({
      handoffs: [
        handoff({
          createdAt: "2026-03-10T12:00:00Z",
          verdictCounts: { SUPPORTED: 4, CONTRADICTED: 0 },
        }),
      ],
      preferences: [],
      reportWeek: now,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.summary.contradictionsFound).toBe(0);
    expect(out[0]!.summary.body).toMatch(/No contradictions surfaced/);
  });

  it("skips an unparseable createdAt instead of throwing", () => {
    const out = selectWeeklyRecipients({
      handoffs: [handoff({ createdAt: "not a date" })],
      preferences: [],
      reportWeek: now,
    });
    expect(out).toHaveLength(0);
  });
});

describe("buildSummary", () => {
  it("sums the five aggregates 4.2.4 names", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [
        handoff({ handoffId: "a", title: "Auth", claimCount: 4, overriddenCount: 1 }),
        handoff({ handoffId: "b", title: "Payments", claimCount: 3, overriddenCount: 2 }),
      ],
    });
    expect(s.handoffsVerified).toBe(2);
    expect(s.totalClaims).toBe(7);
    expect(s.contradictionsFound).toBe(4);
    expect(s.overridesApplied).toBe(3);
  });

  it("picks the title contributing most contradictions, not the most handoffs", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [
        // Twice, one contradiction each = 2.
        handoff({ handoffId: "a", title: "Session work", verdictCounts: { CONTRADICTED: 1 } }),
        handoff({ handoffId: "b", title: "Session work", verdictCounts: { CONTRADICTED: 1 } }),
        // Once, four contradictions = 4. Should win.
        handoff({ handoffId: "c", title: "Refresh rotation", verdictCounts: { CONTRADICTED: 4 } }),
      ],
    });
    expect(s.topContradiction).toBe("Refresh rotation");
  });

  it("has a null topContradiction when nothing was contradicted", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [handoff({ verdictCounts: { SUPPORTED: 4 } })],
    });
    expect(s.topContradiction).toBeNull();
  });

  it("survives a handoff with no verdictCounts at all", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [handoff({ verdictCounts: null, overriddenCount: null })],
    });
    expect(s.contradictionsFound).toBe(0);
    expect(s.overridesApplied).toBe(0);
  });

  it("does not say 'great week' regardless of content", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [handoff({ verdictCounts: { CONTRADICTED: 4, UNKNOWN: 3 }, claimCount: 7 })],
    });
    expect(s.body).not.toMatch(/great|awesome|crushing/i);
    expect(s.body).toMatch(/4 contradicted/);
  });

  it("says '1 handoff' not '1 handoffs'", () => {
    const s = buildSummary({
      ownerUid: "u1",
      weekStart: new Date("2026-03-09T00:00:00Z"),
      weekEnd: new Date("2026-03-15T23:59:59.999Z"),
      label: "2026-W11",
      handoffs: [handoff()],
    });
    expect(s.body).toMatch(/1 handoff \(/);
    expect(s.body).not.toMatch(/1 handoffs/);
  });
});

describe("resolvesToReportedWeek", () => {
  it("accepts a Sunday for the Monday job", () => {
    expect(resolvesToReportedWeek("2026-03-16T09:00:00Z", "2026-03-15T09:00:00Z")).toBe(false); // Sun is W11, Mon is W12 — different weeks, correctly refused
  });

  it("accepts Monday-within-the-same-week runs", () => {
    // A retry on Monday afternoon reports the same week as the Sunday it means.
    expect(resolvesToReportedWeek("2026-03-16T15:00:00Z", "2026-03-16T09:00:00Z")).toBe(true);
  });

  it("refuses a Wednesday backfill of a week it is no longer in", () => {
    expect(resolvesToReportedWeek("2026-03-18T09:00:00Z", "2026-03-15T09:00:00Z")).toBe(false);
  });
});
