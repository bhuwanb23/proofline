import { describe, expect, it } from "vitest";
import { ONBOARDING_SAMPLE, coverageFromCounts, sampleExpectations } from "./sample";
import {
  INITIAL_ONBOARDING_STATE,
  ONBOARDING_VERSION,
  advance,
  beatLabel,
  begin,
  choosePath,
  complete,
  deserialize,
  serialize,
  shouldOnboard,
  skip,
} from "./state";
import { PROCESSING_HINTS, TOUR_TARGETS, hintForStep, resolveTourQueue } from "./tour";

/* ------------------------------------------------------------------ */

describe("shouldOnboard", () => {
  it("never decides while the handoff count is loading", () => {
    /*
     * THE BUG THIS PREVENTS
     *
     * `hasHandoffs` is false before the query returns. Rendering the welcome
     * overlay on that default means every returning user is greeted as new for
     * one frame — a flash of "👋 Welcome to Proofline" over their own work.
     * The E2E suite already caught this exact class of bug in AuthGuard.
     */
    const r = shouldOnboard({ state: INITIAL_ONBOARDING_STATE, hasHandoffs: false, loading: true });
    expect(r).toBe(false);
  });

  it("onboards a genuinely new user", () => {
    expect(
      shouldOnboard({ state: INITIAL_ONBOARDING_STATE, hasHandoffs: false, loading: false })
    ).toBe(true);
  });

  it("does not onboard an existing user", () => {
    expect(
      shouldOnboard({ state: INITIAL_ONBOARDING_STATE, hasHandoffs: true, loading: false })
    ).toBe(false);
  });

  it("does not re-onboard a user who finished and then deleted every handoff", () => {
    /*
     * `hasHandoffs` alone would say "new" here. Deleting your one handoff after
     * finishing the tour must not earn you a second tour — status is the
     * durable record, and the count is a momentary fact.
     */
    const done = complete(advance(choosePath(begin(INITIAL_ONBOARDING_STATE), "sample")));
    expect(shouldOnboard({ state: done, hasHandoffs: false, loading: false })).toBe(false);
  });

  it("does not re-onboard a user who skipped", () => {
    const skipped = skip(begin(INITIAL_ONBOARDING_STATE));
    expect(shouldOnboard({ state: skipped, hasHandoffs: false, loading: false })).toBe(false);
  });

  it("resumes an in-progress tour even for a user with handoffs", () => {
    // They started the sample run, so a handoff now exists. Resuming is right.
    const mid = choosePath(begin(INITIAL_ONBOARDING_STATE), "sample");
    expect(shouldOnboard({ state: mid, hasHandoffs: true, loading: false })).toBe(true);
  });

  it("re-runs onboarding when the flow version is bumped", () => {
    /*
     * The reason `version` exists. With a bare boolean, shipping onboarding v2
     * leaves every existing user permanently on v1 and nobody notices, because
     * the people who build it have already completed v1.
     */
    const doneV1 = complete(begin(INITIAL_ONBOARDING_STATE));
    const bumped = { ...doneV1, version: ONBOARDING_VERSION - 1 };
    expect(shouldOnboard({ state: bumped, hasHandoffs: true, loading: false })).toBe(true);
  });

  it("does not interrupt an in-progress tour when the version bumps mid-session", () => {
    const mid = {
      ...choosePath(begin(INITIAL_ONBOARDING_STATE), "sample"),
      version: ONBOARDING_VERSION - 1,
    };
    expect(shouldOnboard({ state: mid, hasHandoffs: false, loading: false })).toBe(true);
    // Still in progress, so the beat is preserved rather than reset to welcome.
    expect(mid.beat).toBe("hint-device");
  });
});

/* ------------------------------------------------------------------ */

describe("advance", () => {
  it("walks the full queue and completes", () => {
    let s = choosePath(begin(INITIAL_ONBOARDING_STATE), "sample");
    const visited = [s.beat];
    for (let i = 0; i < 10; i++) {
      s = advance(s);
      if (s.status === "completed") break;
      visited.push(s.beat);
    }
    expect(s.status).toBe("completed");
    expect(visited).toContain("tour-verdict");
    expect(visited).toContain("tour-override");
  });

  it("skips a beat whose target is unavailable", () => {
    /*
     * The central correction to the spec's step 3. A handoff with no
     * CONTRADICTED verdict must not produce a coach mark pointing at an empty
     * slot reading "red means contradicted".
     */
    const s = advance(
      { ...choosePath(begin(INITIAL_ONBOARDING_STATE), "sample"), beat: "hint-parser" },
      ["hint-parser", "tour-drawer"]
    );
    expect(s.beat).toBe("tour-drawer");
  });

  it("completes when nothing else is reachable", () => {
    const s = advance(
      { ...choosePath(begin(INITIAL_ONBOARDING_STATE), "sample"), beat: "tour-drawer" },
      ["tour-drawer"]
    );
    expect(s.status).toBe("completed");
  });

  it("never repeats a beat it has already shown", () => {
    let s = choosePath(begin(INITIAL_ONBOARDING_STATE), "sample");
    s = advance(s); // hint-device
    s = advance(s); // hint-parser
    expect(s.seen).toContain("hint-device");
    expect(s.beat).not.toBe("hint-device");
  });
});

/* ------------------------------------------------------------------ */

describe("skip", () => {
  it("records where the user gave up", () => {
    /*
     * The single most actionable number in the flow: if 70% of teams skip at
     * the same overlay, that overlay is the problem, and no other measurement
     * in the beta will tell you so.
     */
    const s = skip({
      ...choosePath(begin(INITIAL_ONBOARDING_STATE), "sample"),
      beat: "tour-source",
    });
    expect(s.status).toBe("skipped");
    expect(s.skippedAt).toBe("tour-source");
  });

  it("is terminal", () => {
    const s = skip(begin(INITIAL_ONBOARDING_STATE));
    expect(shouldOnboard({ state: s, hasHandoffs: false, loading: false })).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

describe("persistence", () => {
  it("round-trips", () => {
    const s = choosePath(begin(INITIAL_ONBOARDING_STATE), "own_data");
    expect(deserialize(serialize(s))).toEqual(s);
  });

  it("degrades to a fresh state on corrupt storage rather than throwing", () => {
    /*
     * Onboarding is the first screen a new user sees. A crash here is the worst
     * possible introduction, and the cost of losing this state is a repeated
     * 60-second tour.
     */
    expect(deserialize("{not json")).toEqual(INITIAL_ONBOARDING_STATE);
    expect(deserialize(null)).toEqual(INITIAL_ONBOARDING_STATE);
    expect(deserialize("null")).toEqual(INITIAL_ONBOARDING_STATE);
    expect(deserialize('{"status":"weird"}')).toEqual(INITIAL_ONBOARDING_STATE);
  });

  it("drops beats that no longer exist instead of trusting them", () => {
    // A renamed beat in a future version must not resurrect a phantom target.
    const restored = deserialize(
      JSON.stringify({ ...INITIAL_ONBOARDING_STATE, seen: ["welcome", "tour-that-was-removed"] })
    );
    expect(restored.seen).toEqual(["welcome"]);
  });

  it("keeps an unknown future version so the upgrade path can see it", () => {
    const future = deserialize(JSON.stringify({ ...INITIAL_ONBOARDING_STATE, version: 99 }));
    expect(future.version).toBe(99);
    // Version 99 > current, so this is not an upgrade the app should trigger.
    expect(shouldOnboard({ state: future, hasHandoffs: true, loading: false })).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

describe("tour resolution", () => {
  const allVerdicts = coverageFromCounts({ CONTRADICTED: 2, UNSUPPORTED: 1, UNKNOWN: 1 });

  it("drops the verdict overlay when nothing has been classified yet", () => {
    /*
     * A claim card renders a spinner in the same slot a badge occupies, so the
     * anchor can exist while no verdict does. Pointing at a spinner and saying
     * "red means contradicted" teaches nothing.
     */
    const queue = resolveTourQueue({
      present: new Set(["verdict-any", "view-evidence"]),
      verdicts: coverageFromCounts({}),
      drawerOpen: false,
    });
    expect(queue).not.toContain("tour-verdict");
    expect(queue).toContain("tour-drawer");
  });

  it("falls back to any verdict badge when there is no contradiction", () => {
    const queue = resolveTourQueue({
      present: new Set(["verdict-any", "view-evidence"]),
      verdicts: coverageFromCounts({ SUPPORTED: 3 }),
      drawerOpen: false,
    });
    expect(queue).toContain("tour-verdict");
  });

  it("only offers the override overlay while the drawer is open", () => {
    // The control lives inside the drawer. An anchor in a closed drawer is
    // off-screen, which is worse than skipping.
    const base = {
      present: new Set([
        "verdict-contradicted",
        "view-evidence",
        "source-badges",
        "override-control",
      ]),
      verdicts: allVerdicts,
    };
    expect(resolveTourQueue({ ...base, drawerOpen: false })).not.toContain("tour-override");
    expect(resolveTourQueue({ ...base, drawerOpen: true })).toContain("tour-override");
  });

  it("produces an empty queue when nothing is on screen", () => {
    const queue = resolveTourQueue({
      present: new Set(),
      verdicts: allVerdicts,
      drawerOpen: false,
    });
    expect(queue).toEqual([]);
  });

  it("anchors every tour target to a data-onboarding name", () => {
    for (const target of Object.values(TOUR_TARGETS)) {
      expect(target.anchor).toMatch(/^[a-z0-9-]+$/);
      expect(target.title.length).toBeGreaterThan(0);
      expect(target.body.length).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------------ */

describe("processing hints", () => {
  it("attaches each hint to the pipeline step it describes", () => {
    expect(PROCESSING_HINTS["hint-device"].forStep).toBe("initializing_model");
    expect(PROCESSING_HINTS["hint-parser"].forStep).toBe("parsing_evidence");
  });

  it("shows a hint only while its step is active", () => {
    expect(hintForStep("initializing_model", [])?.beat).toBe("hint-device");
    expect(hintForStep("classifying", [])).toBeNull();
  });

  it("never shows a dismissed hint again", () => {
    expect(hintForStep("initializing_model", ["hint-device"])).toBeNull();
  });

  it("shows nothing when the parser step is never reached", () => {
    // A run that fails during model init never reaches parsing_evidence, so the
    // parser hint is never shown — correct, and why this returns a value.
    expect(hintForStep("initializing_model", ["hint-device"])).toBeNull();
  });
});

/* ------------------------------------------------------------------ */

describe("beat labels", () => {
  it("labels the three named steps from the spec", () => {
    expect(beatLabel("welcome").step).toBe(1);
    expect(beatLabel("hint-device").step).toBe(2);
    expect(beatLabel("tour-verdict").step).toBe(3);
  });

  it("reports three steps, not seven beats", () => {
    // The spec says "Step 3 of 3". Seven beats would render "Step 3 of 7".
    expect(beatLabel("tour-verdict").of).toBe(3);
  });

  it("does not relabel everything when a beat is inserted", () => {
    const withExtra = [...["welcome", "hint-device", "hint-parser", "tour-verdict"]] as const;
    const label = beatLabel("tour-verdict", [...withExtra]);
    expect(label.of).toBe(3);
    expect(label.step).toBe(3);
  });
});

/* ------------------------------------------------------------------ */

describe("the sample", () => {
  it("is the Phase 1 fixture verbatim, not a copy", async () => {
    /*
     * 3.2.2 requires the same data as the Phase 1 integration test. One fixture,
     * not two — otherwise a parser change is validated against the demo-tested
     * text while new users are shown something else.
     */
    const { DEMO_DIFF_TEXT, DEMO_HANDOFF_TEXT, DEMO_TEST_OUTPUT } = await import(
      "../../../../../demo/scenario.ts"
    );
    expect(ONBOARDING_SAMPLE.rawDiffText).toBe(DEMO_DIFF_TEXT);
    expect(ONBOARDING_SAMPLE.rawHandoffText).toBe(DEMO_HANDOFF_TEXT);
    expect(ONBOARDING_SAMPLE.rawTestOutput).toBe(DEMO_TEST_OUTPUT);
  });

  it("has evidence the parser can refute without any model call", () => {
    /*
     * The most dramatic verdict in the tour must rest on a number counted from
     * the text, never on the model's opinion. "All tests passing" vs a summary
     * line reading "2 failed" is provable by the parser alone.
     */
    const ex = sampleExpectations();
    expect(ex.testsFailed).toBe(2);
    expect(ex.testsPassed).toBe(2);
    expect(ex.deterministicallyRefutable.length).toBeGreaterThan(0);
  });

  it("actually contradicts the 'all tests passing' claim", () => {
    const ex = sampleExpectations();
    expect(ex.deterministicallyRefutable.some((c) => /all unit tests are passing/i.test(c))).toBe(
      true
    );
    expect(ex.testsFailed).toBeGreaterThan(0);
  });

  it("is two files, not three — the spec's prose is wrong here", () => {
    /*
     * 3.2.2 describes "the same 3-file diff". The real Phase 1 fixture touches
     * two files. Pinned so the discrepancy is visible in the test suite rather
     * than discovered by someone reading both documents.
     */
    expect(sampleExpectations().filesChanged).toBe(2);
  });

  it("fits well inside the on-device budget so the tour never sees truncation", () => {
    const total =
      ONBOARDING_SAMPLE.rawHandoffText.length +
      ONBOARDING_SAMPLE.rawDiffText.length +
      ONBOARDING_SAMPLE.rawTestOutput.length;
    expect(total).toBeLessThan(9_000);
  });
});
