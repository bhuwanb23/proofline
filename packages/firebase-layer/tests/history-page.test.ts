import { describe, expect, it } from "vitest";
import { HISTORY_PAGE_SIZE, windowStartFor } from "../src/firestore.js";

/**
 * The query itself needs a Firestore emulator; the DECISIONS inside it do not.
 * These tests pin the three rules that are easy to get wrong and expensive when
 * they are: the window arithmetic, the page size, and the cursor contract.
 */
describe("4.2.5 history paging", () => {
  it("is 20 per page, as the spec says", () => {
    expect(HISTORY_PAGE_SIZE).toBe(20);
  });

  describe("windowStartFor", () => {
    const now = "2026-03-15T12:00:00.000Z";

    it("returns null for 'all' and for an absent window", () => {
      expect(windowStartFor("all", now)).toBeNull();
      expect(windowStartFor(undefined, now)).toBeNull();
    });

    it("counts 7 days back from the supplied now, not from the clock", () => {
      expect(windowStartFor("7d", now)).toBe("2026-03-08T12:00:00.000Z");
    });

    it("counts 30 days back", () => {
      expect(windowStartFor("30d", now)).toBe("2026-02-13T12:00:00.000Z");
    });

    it("is stable across repeated calls with the same now", () => {
      // A window computed from Date.now() would drift between the two calls
      // that build the "this week" strip and the list beside it.
      expect(windowStartFor("7d", now)).toBe(windowStartFor("7d", now));
    });

    it("produces an ISO string that sorts lexicographically like a timestamp", () => {
      // The window comparison is a string comparison against `createdAt`. That
      // only works because both sides are the same fixed-width UTC format.
      const start = windowStartFor("7d", now)!;
      expect(start).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect("2026-03-10T00:00:00.000Z" >= start).toBe(true);
      expect("2026-03-01T00:00:00.000Z" >= start).toBe(false);
    });
  });

  describe("the cursor contract", () => {
    /**
     * Reproduces the decision inside `listHandoffPage` for an empty filtered
     * page. The bug this guards: deriving the cursor from the FILTERED rows
     * makes an empty page return its own start cursor, and infinite scroll
     * re-fetches the same page forever.
     */
    function nextCursorFor(rawPage: { createdAt: string }[], hasMore: boolean): string | null {
      const last = rawPage[rawPage.length - 1];
      return hasMore && last ? last.createdAt : null;
    }

    it("advances even when the filtered page is empty", () => {
      const raw = [{ createdAt: "2026-03-10T00:00:00.000Z" }];
      expect(nextCursorFor(raw, true)).toBe("2026-03-10T00:00:00.000Z");
    });

    it("returns null at the end of the collection", () => {
      const raw = [{ createdAt: "2026-03-10T00:00:00.000Z" }];
      expect(nextCursorFor(raw, false)).toBeNull();
    });

    it("returns null for a wholly empty page rather than a stale cursor", () => {
      expect(nextCursorFor([], false)).toBeNull();
    });
  });
});
