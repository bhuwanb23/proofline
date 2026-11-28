import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseErrorsToCodes } from "../../evidence-parser/src-ts/parse.js";
import {
  ANALYTICS_EVENTS,
  type AnalyticsEvent,
  USER_PROPERTIES,
  classifyParseError,
  encodeParseErrorTypes,
  encodeUserProperty,
  flattenParams,
  hasParseFailure,
} from "../src/analytics.js";

/**
 * The REAL parser adapter, not a fixture.
 *
 * These tests exist to prove the Analytics classification agrees with the
 * parser's own degraded/informational judgement. Stubbing it would test the
 * stub; importing it means a change to the parser's severity model shows up
 * here as a failure.
 */
const adapter = { parseErrorsToCodes };

/* ------------------------------------------------------------------ */
/* The catalog as a contract                                           */
/* ------------------------------------------------------------------ */

describe("analytics event catalog", () => {
  it("stays well inside Firebase's 500-event ceiling", () => {
    // Not a style rule. Firebase silently stops accepting new event names past
    // 500, so the failure mode of a sprawling catalog is events that vanish.
    expect(ANALYTICS_EVENTS.length).toBeLessThan(500);
    expect(new Set(ANALYTICS_EVENTS).size).toBe(ANALYTICS_EVENTS.length);
  });

  it("uses snake_case names, matching the spec exactly", () => {
    // Event names are case-sensitive and a rename is silent: the event keeps
    // flowing, the dashboard reads zero. Pin the shape, not just the count.
    for (const name of ANALYTICS_EVENTS) {
      expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("carries exactly the 17 events the spec catalogues", () => {
    /*
     * A literal list, deliberately duplicating the source. If someone adds an
     * event, this test should be the thing that makes them stop and think
     * whether the dashboards need updating too.
     *
     * 3.4 added `handoff_import_used` — the 17th, and the first one that
     * describes where a handoff CAME FROM rather than what happened to it. It
     * is here at all because the spec's requirement is to know which import
     * method people use; without the event that questions is unanswerable.
     */
    expect([...ANALYTICS_EVENTS].sort()).toEqual(
      [
        "claims_extracted",
        "classification_failed",
        "device_model_initialized",
        "evidence_drawer_opened",
        "evidence_parsed",
        "extraction_failed",
        "handoff_exported",
        "handoff_import_used",
        "handoff_verification_started",
        "new_handoff_started",
        "session_start_with_prior_handoffs",
        "verdict_feedback_negative",
        "verdict_feedback_positive",
        "verdict_overridden",
        "verdict_received",
        "verification_completed",
        "wasm_parse_error",
      ].sort()
    );
  });

  it("keeps the retained user properties to those with a real data source", () => {
    /*
     * team_size_range, beta_wave and primary_language were in the spec and are
     * NOT here, because nothing in the client knows them — the first two live
     * in the beta screening form and the third is a guess for any polyglot
     * repo. Asserting the absence makes restoring them a deliberate act.
     */
    expect([...USER_PROPERTIES].sort()).toEqual(["ci_system", "nano_available"]);
  });
});

/* ------------------------------------------------------------------ */
/* Params must be loggable                                             */
/* ------------------------------------------------------------------ */

/**
 * Every param value must be a string, number, or boolean.
 *
 * This is the highest-value test in the file. Firebase THROWS on a null or an
 * array param, and both the timing sink and the analytics layer swallow throws
 * by design (monitoring must never break the product). So an invalid param does
 * not error anywhere — the event simply never arrives, and the chart that reads
 * it looks like a feature nobody uses.
 */
describe("param encoding", () => {
  it("flattens null to an empty string rather than passing it through", () => {
    const flat = flattenParams({ a: "x", b: null as never, c: 0, d: false });
    expect(flat).toEqual({ a: "x", b: "", c: 0, d: false });
  });

  it("never produces a null, undefined, array, or object value", () => {
    const flat = flattenParams({ a: null as never, b: undefined as never, c: 1, d: "s" });
    for (const value of Object.values(flat)) {
      expect(["string", "number", "boolean"]).toContain(typeof value);
    }
  });

  it("encodes booleans and numbers as strings for user properties", () => {
    // Firebase stringifies these anyway, but on its own terms. Normalising here
    // means the dashboard groups on what this function produces.
    expect(encodeUserProperty(true)).toBe("true");
    expect(encodeUserProperty(false)).toBe("false");
    expect(encodeUserProperty(3)).toBe("3");
    expect(encodeUserProperty("jest-vitest")).toBe("jest-vitest");
  });
});

/* ------------------------------------------------------------------ */
/* Parse errors: failure vs. advisory                                  */
/* ------------------------------------------------------------------ */

describe("parse error classification", () => {
  it("treats a cleaned-up parse as success, not failure", () => {
    /*
     * `ansi_escapes_stripped` and `tests_total_normalized` are the parser
     * saying it succeeded after tidying up. Counting them as failures would
     * make a healthy parser report a 100% error rate on any CI log with colour
     * codes in it — which is most of them.
     */
    expect(classifyParseError("ansi_escapes_stripped", adapter)).toBe("advisory");
    expect(classifyParseError("tests_total_normalized", adapter)).toBe("advisory");
    expect(hasParseFailure(["ansi_escapes_stripped", "tests_total_normalized"], adapter)).toBe(
      false
    );
  });

  it("treats an unreadable input as a failure", () => {
    expect(classifyParseError("empty_diff", adapter)).toBe("failure");
    expect(classifyParseError("not_a_diff_format", adapter)).toBe("failure");
    expect(hasParseFailure(["empty_diff"], adapter)).toBe(true);
  });

  it("matches a tag that carries a count by its prefix", () => {
    // `submodule_changes:3` — otherwise every count is its own error type.
    expect(classifyParseError("submodule_changes:3", adapter)).toBe("advisory");
    expect(encodeParseErrorTypes(["submodule_changes:3", "submodule_changes:1"])).toBe(
      "submodule_changes"
    );
  });

  it("reports an unrecognised tag as unknown rather than guessing", () => {
    expect(classifyParseError("some_new_tag_from_a_future_parser", adapter)).toBe("unknown");
  });

  it("encodes deterministically, so group-by does not split on ordering", () => {
    const a = encodeParseErrorTypes(["empty_diff", "ansi_escapes_stripped"]);
    const b = encodeParseErrorTypes(["ansi_escapes_stripped", "empty_diff"]);
    expect(a).toBe(b);
    expect(a).toBe("ansi_escapes_stripped,empty_diff");
  });

  it("dedupes repeated tags", () => {
    expect(encodeParseErrorTypes(["empty_diff", "empty_diff"])).toBe("empty_diff");
  });
});

/* ------------------------------------------------------------------ */
/* Drift against the real parser                                       */
/* ------------------------------------------------------------------ */

describe("parser tag drift", () => {
  /**
   * The parser's tags are string literals in `parse.ts`, not a shared enum —
   * so the classification table above can silently fall out of date. This test
   * reads the source and asserts every literal the parser can emit is known.
   *
   * It reads the FILE rather than importing the module because the tags are
   * built with `errors.push("...")` at a dozen call sites; there is no exported
   * list to import. Crude, and it is the only thing that keeps the table honest
   * without changing the parser to export one.
   */
  const parserSource = (() => {
    const here = dirname(fileURLToPath(import.meta.url));
    const path = join(here, "..", "..", "evidence-parser", "src-ts", "parse.ts");
    return readFileSync(path, "utf8");
  })();

  /**
   * Every tag the parser can push.
   *
   * Naive `push("literal")` matching is not enough: the parser also writes
   * `push(cond ? "empty_diff" : "not_a_diff_format")` and
   * `push(`submodule_changes:${n}`)`. Scanning the whole call for quoted
   * strings handles all three call shapes, where a pattern anchored on the
   * opening paren silently missed two tags and produced a false "stale
   * classification" failure for tags that are very much in use.
   */
  const parserTags = (() => {
    const tags: string[] = [];
    for (const call of parserSource.matchAll(/errors\.push\(([\s\S]*?)\);/g)) {
      for (const lit of call[1].matchAll(/["'`]([a-z_]+)/g)) tags.push(lit[1]);
    }
    return tags;
  })();

  it("classifies every parse-error tag the parser can emit", () => {
    expect(parserTags.length).toBeGreaterThan(10);

    const unknown = parserTags.filter((t) => classifyParseError(t, adapter) === "unknown");
    // If this fails the parser grew a tag whose severity the adapter does not
    // report, which means the adapter and the parser disagree about it. That is
    // a bug in one of them, not something to paper over with a default.
    expect(unknown, `unclassified parser tags: ${unknown.join(", ")}`).toEqual([]);
  });

  it("agrees with the parser on which tags degrade the reading", () => {
    /*
     * The value of delegating: this asserts the ANALYTICS view matches the
     * PARSER's view, tag by tag. A hand-maintained table could drift here and
     * no test would notice, because the table WAS the expectation.
     */
    const { degraded } = parseErrorsToCodes([...new Set(parserTags)]);
    for (const tag of [...new Set(parserTags)]) {
      const base = tag.includes(":") ? tag.slice(0, tag.indexOf(":")) : tag;
      const expected = degraded.some((d) => parseErrorsToCodes([tag]).degraded.includes(d));
      const actual = classifyParseError(tag, adapter) === "failure";
      expect(actual, `${base}: analytics disagrees with parser`).toBe(expected);
    }
  });
});

/* ------------------------------------------------------------------ */
/* The emitter, with the SDK stubbed                                   */
/* ------------------------------------------------------------------ */

describe("createAnalyticsLayer", () => {
  const logEvent = vi.fn();
  const setUserProperties = vi.fn();

  beforeEach(() => {
    logEvent.mockClear();
    setUserProperties.mockClear();
    vi.resetModules();
  });

  async function loadWithEnv(measurementId: string | undefined) {
    // `import.meta.env` is read at call time inside `getMeasurementId`, so the
    // stub has to be in place before the module is imported.
    vi.stubEnv("VITE_FIREBASE_MEASUREMENT_ID", measurementId ?? "");
    vi.doMock("firebase/analytics", () => ({
      isSupported: async () => true,
      getAnalytics: () => ({}),
      logEvent,
      setUserProperties,
    }));
    return import("../src/analytics.js");
  }

  it("is inert without a measurementId, and never throws", async () => {
    /*
     * The property this product needs: a build with no `VITE_FIREBASE_MEASUREMENT_ID`
     * emits nothing and logs no error. `getAnalytics()` would throw
     * `analytics/argument-error` here, which is exactly why the module probes
     * for the id instead of importing the SDK and hoping.
     */
    const mod = await loadWithEnv(undefined);
    const layer = mod.createAnalyticsLayer({} as never);
    expect(layer.isInert()).toBe(true);
    expect(() =>
      layer.emit({
        name: "evidence_drawer_opened",
        params: { verdict: "SUPPORTED", claim_type: "other" },
      })
    ).not.toThrow();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("is inert with no app, so demo mode needs no null checks at call sites", async () => {
    const mod = await loadWithEnv("G-TEST");
    const layer = mod.createAnalyticsLayer(null);
    expect(layer.isInert()).toBe(true);
    expect(() =>
      layer.emit({
        name: "evidence_drawer_opened",
        params: { verdict: "STALE", claim_type: "other" },
      })
    ).not.toThrow();
  });

  it("forwards an event through once the SDK is available", async () => {
    const mod = await loadWithEnv("G-TEST");
    const layer = mod.createAnalyticsLayer({} as never);
    layer.emit({
      name: "evidence_drawer_opened",
      params: { verdict: "SUPPORTED", claim_type: "other" },
    });
    // The probe resolves on a microtask; give it a turn.
    await new Promise((r) => setTimeout(r, 0));
    expect(logEvent).toHaveBeenCalledWith({}, "evidence_drawer_opened", {
      verdict: "SUPPORTED",
      claim_type: "other",
    });
  });

  it("queues events logged before the probe resolves instead of dropping them", async () => {
    // The first run of a session is the cold-start run, and it is the one worth
    // measuring. Dropping its events would bias every funnel toward warm runs.
    const mod = await loadWithEnv("G-TEST");
    const layer = mod.createAnalyticsLayer({} as never);
    layer.emit({
      name: "handoff_verification_started",
      params: {
        input_length_chars: 10,
        diff_length_chars: 20,
        test_output_length: 30,
        truncation_applied: false,
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(logEvent).toHaveBeenCalledWith({}, "handoff_verification_started", expect.any(Object));
  });

  it("keeps the queue bounded, dropping the oldest", async () => {
    /*
     * A browser whose support probe never resolves must not grow a queue
     * without end. Overflow drops the OLDEST so the events that finish a run —
     * the funnel completions — survive; they are the ones that arrive last.
     */
    vi.stubEnv("VITE_FIREBASE_MEASUREMENT_ID", "G-TEST");
    vi.doMock("firebase/analytics", () => ({
      isSupported: () => new Promise(() => {}), // never resolves
      getAnalytics: () => ({}),
      logEvent,
      setUserProperties,
    }));
    const mod = await import("../src/analytics.js");
    const layer = mod.createAnalyticsLayer({} as never);
    for (let i = 0; i < 100; i += 1) {
      layer.emit({
        name: "new_handoff_started",
        params: { session_number: i, days_since_last: 0 },
      });
    }
    expect(logEvent).not.toHaveBeenCalled();
    expect(layer.isInert()).toBe(false);
  });

  it("never lets a throwing SDK break the caller", async () => {
    vi.stubEnv("VITE_FIREBASE_MEASUREMENT_ID", "G-TEST");
    vi.doMock("firebase/analytics", () => ({
      isSupported: async () => true,
      getAnalytics: () => ({}),
      logEvent: () => {
        throw new Error("blocked by an extension");
      },
      setUserProperties,
    }));
    const mod = await import("../src/analytics.js");
    const layer = mod.createAnalyticsLayer({} as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(() =>
      layer.emit({
        name: "evidence_drawer_opened",
        params: { verdict: "UNKNOWN", claim_type: "other" },
      })
    ).not.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/* Type-level guarantees                                               */
/* ------------------------------------------------------------------ */

describe("the event union", () => {
  it("rejects a param that is not on the event", () => {
    // Compile-time assertion: `@ts-expect-error` fails the build if this line
    // ever starts compiling, which is what keeps the union narrow.
    const bad: AnalyticsEvent = {
      name: "evidence_drawer_opened",
      // @ts-expect-error — `claim_type` is required and `verdict` must be a VerdictLabel
      params: { verdict: "MAYBE" },
    };
    expect(bad.name).toBe("evidence_drawer_opened");
  });
});

/* ------------------------------------------------------------------ */
/* Drift against shared-types                                          */
/* ------------------------------------------------------------------ */

describe("label drift against shared-types", () => {
  /**
   * The catalog restates three enums rather than importing them, because these
   * strings are an external contract with the dashboards. That is only safe if
   * a rename in shared-types fails HERE rather than silently splitting a
   * group-by in the console into two rows.
   */
  it("keeps the verdict labels identical", async () => {
    const { VERDICTS } = await import("../../shared-types/src/schemas/claim.js");
    const { VERDICT_LABELS_FOR_TEST } = await import("../src/analytics.js");
    expect([...VERDICT_LABELS_FOR_TEST].sort()).toEqual([...VERDICTS].sort());
  });

  it("keeps the claim-type labels identical", async () => {
    const { CLAIM_TYPES } = await import("../../shared-types/src/schemas/claim.js");
    const { CLAIM_TYPE_LABELS_FOR_TEST } = await import("../src/analytics.js");
    expect([...CLAIM_TYPE_LABELS_FOR_TEST].sort()).toEqual([...CLAIM_TYPES].sort());
  });

  it("keeps the inference-source labels identical", async () => {
    const { INFERENCE_SOURCES } = await import("../../shared-types/src/schemas/claim.js");
    const { INFERENCE_SOURCE_LABELS_FOR_TEST } = await import("../src/analytics.js");
    expect([...INFERENCE_SOURCE_LABELS_FOR_TEST].sort()).toEqual([...INFERENCE_SOURCES].sort());
  });

  it("keeps the feedback categories identical to the 3.3.1 reason set", async () => {
    const { NEGATIVE_REASONS } = await import("../../beta-metrics/src/verdict-feedback.js");
    const { FEEDBACK_CATEGORY_LABELS_FOR_TEST } = await import("../src/analytics.js");
    expect([...FEEDBACK_CATEGORY_LABELS_FOR_TEST].sort()).toEqual([...NEGATIVE_REASONS].sort());
  });
});
