import { beforeEach, describe, expect, it } from "vitest";
import { __resetRunGuard, beginRun, isRunActive, safeUnsubscribe } from "./runGuard";

/**
 * Phase 2.1, category E — concurrent state.
 *
 * The double-submit and stale-write failures are invisible in a demo (nobody
 * clicks twice in a recording) and guaranteed in production (everyone clicks
 * twice on a slow first load). This is the cheapest possible place to test them.
 */

beforeEach(() => {
  __resetRunGuard();
});

describe("beginRun", () => {
  it("grants the first run", () => {
    const run = beginRun();
    expect(run).not.toBeNull();
    expect(run?.isCurrent()).toBe(true);
    expect(isRunActive()).toBe(true);
  });

  it("REFUSES a second concurrent run", () => {
    // The double-click. Two runs would write two handoffs and two claim sets.
    const first = beginRun();
    const second = beginRun();
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });

  it("grants again once the first finishes", () => {
    const first = beginRun();
    first?.finish();
    expect(isRunActive()).toBe(false);
    expect(beginRun()).not.toBeNull();
  });

  it("is idempotent on finish", () => {
    const run = beginRun();
    run?.finish();
    run?.finish();
    expect(isRunActive()).toBe(false);
  });
});

describe("stale runs cannot write", () => {
  it("invalidates an old handle when a new run starts", () => {
    // The ABA case a boolean would miss: run 1 is abandoned but never finished,
    // run 2 starts, and run 1's straggler checks "is a run active?" — a boolean
    // says yes and the stale write proceeds. A token says no.
    const first = beginRun();
    first?.finish();
    const second = beginRun();

    expect(second?.isCurrent()).toBe(true);
    expect(first?.isCurrent()).toBe(false);
  });

  it("keeps the newest run current across many cycles", () => {
    const handles = [];
    for (let i = 0; i < 5; i++) {
      const run = beginRun();
      expect(run).not.toBeNull();
      handles.push(run);
      run?.finish();
    }
    // Every handle except the last is now stale.
    for (const handle of handles.slice(0, -1)) expect(handle?.isCurrent()).toBe(false);
    expect(handles[handles.length - 1]?.isCurrent()).toBe(false); // also finished
  });

  it("reports a finished run as not current", () => {
    const run = beginRun();
    expect(run?.isCurrent()).toBe(true);
    run?.finish();
    expect(run?.isCurrent()).toBe(false);
  });

  it("does not let an old finish() unblock a newer run", () => {
    // Subtle: run 1's cleanup runs late, after run 2 has started. It must not
    // set the global "active" flag to false, or run 3 would be granted while
    // run 2 is still working.
    const first = beginRun();
    first?.finish();
    const second = beginRun();
    first?.finish(); // late, idempotent, wrong token
    expect(isRunActive()).toBe(true);
    expect(second?.isCurrent()).toBe(true);
    expect(beginRun()).toBeNull();
  });
});

describe("safeUnsubscribe", () => {
  it("calls a real unsubscribe once", () => {
    let calls = 0;
    safeUnsubscribe(() => {
      calls += 1;
    });
    expect(calls).toBe(1);
  });

  it("tolerates null and undefined", () => {
    // StrictMode's double-mount hands the cleanup a null ref on the second pass.
    expect(() => safeUnsubscribe(null)).not.toThrow();
    expect(() => safeUnsubscribe(undefined)).not.toThrow();
  });

  it("swallows an already-torn-down listener", () => {
    // Firestore throws "Cannot read properties of null" when a listener is
    // detached twice. That would surface as an unhandled console error, which
    // the Phase 1 success condition forbids.
    expect(() =>
      safeUnsubscribe(() => {
        throw new Error("Cannot read properties of null");
      })
    ).not.toThrow();
  });
});
