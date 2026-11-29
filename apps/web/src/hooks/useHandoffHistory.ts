import { type DbHandle, type HistoryWindow, listHandoffPage } from "@proofline/firebase-layer";
import type { HandoffDoc } from "@proofline/shared-types";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 4.2.5 — cursor pagination for the history list.
 *
 * The spec names TanStack's `useInfiniteQuery`. This is that hook's contract —
 * `pages`, `fetchNextPage`, `hasNextPage`, `isFetchingNextPage`, `reset` —
 * implemented in fifty lines, for the reason recorded in `chart-data.ts`.
 *
 * ── THE STATE THAT MAKES THIS MORE THAN A TOY ─────────────────────────────
 *
 * Two counters, and the difference between them is the whole point:
 *
 *   `cursor`  advances on every successful fetch, INCLUDING a page whose rows
 *             were all filtered out.
 *   `rows`    only grows when there was something to show.
 *
 * A single "offset" would conflate them. With the contradiction filter on, an
 * unfiltered page of twenty can yield zero visible rows — and if the cursor did
 * not advance, "load more" would fetch the same twenty forever. This is the bug
 * `listHandoffPage`'s doc comment warns about, handled on the consumer side.
 *
 * ── WHY FILTER CHANGES RESET ──────────────────────────────────────────────
 *
 * Because the cursor is a position in a filtered-in-the-client result space.
 * Reusing it after a filter change would resume mid-list against a different
 * predicate and silently skip the rows before the cursor. Resetting to page one
 * costs a re-read and is the only correct option without server-side cursors.
 */
export interface HistoryQueryState {
  rows: HandoffDoc[];
  /** True while the FIRST page of the current filter set is loading. */
  isLoading: boolean;
  /** True while an additional page is loading. */
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  /** Non-null when the last fetch failed. The rows already loaded stay. */
  error: string | null;
  /** True when the query finished and produced nothing at all. */
  isEmpty: boolean;
  fetchNextPage: () => Promise<void>;
  reset: () => void;
}

export interface HistoryFilters {
  onlyWithContradictions: boolean;
  window: HistoryWindow;
}

export function useHandoffHistory(
  db: DbHandle | null,
  ownerUid: string | null,
  filters: HistoryFilters
): HistoryQueryState {
  const [rows, setRows] = useState<HandoffDoc[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetched, setFetched] = useState(false);

  /*
   * Refs, not state, for the cursor and the in-flight guard.
   *
   * `fetchNextPage` is called from a scroll observer, which can fire twice in a
   * frame. A state-held cursor read inside the callback would see a stale value
   * on the second call, and both calls would fetch the same page — the classic
   * double-append. A ref is updated synchronously, so the guard actually guards.
   */
  const cursorRef = useRef<string | null>(null);
  const inFlight = useRef(false);

  /*
   * Destructured so the dependency array can name the two primitives rather
   * than the object. The object is rebuilt by every caller render; the two
   * values only change when the user clicks a filter.
   */
  const { onlyWithContradictions, window: windowFilter } = filters;

  const loadFirstPage = useCallback(async () => {
    if (!db || !ownerUid) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    cursorRef.current = null;
    try {
      const page = await listHandoffPage(db, ownerUid, {
        onlyWithContradictions,
        window: windowFilter,
      });
      setRows(page.handoffs);
      cursorRef.current = page.nextCursor;
      setHasNextPage(page.nextCursor !== null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load history.");
      setRows([]);
      setHasNextPage(false);
    } finally {
      setIsLoading(false);
      setFetched(true);
    }
  }, [db, ownerUid, onlyWithContradictions, windowFilter]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const fetchNextPage = useCallback(async () => {
    if (!db || !ownerUid) return;
    if (inFlight.current || cursorRef.current === null) return;
    inFlight.current = true;
    setIsFetchingNextPage(true);
    try {
      const page = await listHandoffPage(db, ownerUid, {
        onlyWithContradictions,
        window: windowFilter,
        after: cursorRef.current,
      });
      /*
       * De-duplicate by id on append.
       *
       * Two pages can overlap when a handoff is written between them: the cursor
       * filters `createdAt < cursor`, and a document with an identical timestamp
       * to the cursor (possible — the field is ISO milliseconds) is not
       * excluded by it. One line here beats a "duplicate key" React warning in
       * the user's face.
       */
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...page.handoffs.filter((r) => !seen.has(r.id))];
      });
      cursorRef.current = page.nextCursor;
      setHasNextPage(page.nextCursor !== null);
    } catch (err) {
      /*
       * A failed "load more" must not clear the rows already on screen.
       *
       * The user scrolled, we failed, and taking away what they were reading is
       * a worse outcome than a retry button. The error is surfaced; the list
       * stays; the cursor is unchanged so a retry fetches the same page.
       */
      setError(err instanceof Error ? err.message : "Could not load more.");
    } finally {
      inFlight.current = false;
      setIsFetchingNextPage(false);
    }
  }, [db, ownerUid, onlyWithContradictions, windowFilter]);

  const reset = useCallback(() => {
    cursorRef.current = null;
    setRows([]);
    setFetched(false);
    setHasNextPage(false);
    setError(null);
    void loadFirstPage();
  }, [loadFirstPage]);

  return {
    rows,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    error,
    isEmpty: fetched && !isLoading && rows.length === 0 && hasNextPage === false,
    fetchNextPage,
    reset,
  };
}
