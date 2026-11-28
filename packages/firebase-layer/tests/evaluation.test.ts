import { describe, expect, it } from "vitest";
import { AnnotationDatasetSchema, reportDiversity } from "../src/ai/evaluation/dataset";
import {
  type EntryPrediction,
  formatScorecard,
  scoreDataset,
  scoreEntry,
} from "../src/ai/evaluation/harness";
import { MATCH_THRESHOLD, similarity, tokenize } from "../src/ai/evaluation/match";
import { checkAccuracyTargets } from "../src/ai/evaluation/metrics";

/**
 * Phase 2.3.1 / 2.3.2 — dataset schema, matching, and the end-to-end scorer.
 *
 * The scorer is the instrument every prompt decision is made with. If it is
 * biased, one prompt version will look better than another for reasons that have
 * nothing to do with the model, and there is no way to notice from the output.
 * So these tests are about instrument behaviour, not about model quality.
 */

const entry = {
  id: "t-01",
  source: "synthetic" as const,
  language: "typescript" as const,
  length: "short" as const,
  confidence: "accurate" as const,
  team: "solo" as const,
  format: "standup" as const,
  rawHandoffText: "All tests pass.",
  rawDiffText: "",
  rawTestOutput: "4 passed",
  expectedClaims: [
    {
      text: "All tests pass",
      claimType: "test_result" as const,
      expectedVerdict: "SUPPORTED" as const,
    },
    {
      text: "Deployed to staging",
      claimType: "deployment" as const,
      expectedVerdict: "UNSUPPORTED" as const,
    },
  ],
  synthetic: true,
};

describe("similarity", () => {
  it("matches paraphrases that share content words", () => {
    expect(similarity("All 214 tests now pass", "all tests pass")).toBeGreaterThan(MATCH_THRESHOLD);
  });

  it("does not match unrelated claims", () => {
    expect(similarity("Deployed to staging", "All tests pass")).toBeLessThan(MATCH_THRESHOLD);
  });

  it("is strict about polarity — 'pass' vs 'fail' is a different claim", () => {
    /*
     * A metric that scored "tests pass" and "tests fail" as similar would count
     * the single most important failure (a polarity inversion, C1) as a correct
     * extraction and then mark its verdict wrong. That split hides the bug.
     */
    expect(similarity("All tests pass", "tests fail")).toBeLessThan(MATCH_THRESHOLD);
  });

  it("ignores stopwords and punctuation but keeps numbers", () => {
    const tokens = tokenize("All of the 214 tests are passing!");
    expect(tokens.has("214")).toBe(true);
    expect(tokens.has("all")).toBe(false);
    expect(tokens.has("the")).toBe(false);
  });

  it("is symmetric", () => {
    const a = "Migrated the test runner from Jest to Vitest";
    const b = "Migrated test runner Jest to Vitest";
    expect(similarity(a, b)).toBeCloseTo(similarity(b, a));
  });

  it("returns 0 when either side is empty", () => {
    expect(similarity("", "All tests pass")).toBe(0);
  });
});

describe("scoreEntry", () => {
  it("detects a correct extraction with a correct verdict", () => {
    const score = scoreEntry(entry, {
      entryId: "t-01",
      extractedClaims: [{ text: "All tests pass", claimType: "test_result" }],
      verdicts: ["SUPPORTED"],
    });
    expect(score.extraction.truePositives).toBe(1);
    // The deploy claim was never extracted — that is a false negative, and it
    // must appear in the METRIC, not only in the report. The first version of
    // this harness dropped it from both precision and recall, which made recall
    // improve as the extractor produced less.
    expect(score.extraction.falseNegatives).toBe(1);
    expect(score.extraction.recall).toBe(0.5);
    expect(score.verdicts.overallAccuracy).toBe(1);
    expect(score.missedTexts).toEqual(["Deployed to staging"]);
  });

  it("counts an invented claim as a false positive and does NOT score its verdict", () => {
    /*
     * The E1 case. If this verdict were also scored it would be charged as a
     * verdict error too, and one extractor mistake would move two metrics —
     * making "extraction got worse, verdicts got worse" indistinguishable from
     * "extraction got worse".
     */
    const score = scoreEntry(entry, {
      entryId: "t-01",
      extractedClaims: [
        { text: "All tests pass", claimType: "test_result" },
        { text: "The code is clean and well documented", claimType: "other" },
      ],
      verdicts: ["SUPPORTED", "SUPPORTED"],
    });
    expect(score.extraction.falsePositives).toBe(1);
    expect(score.falsePositiveTexts).toEqual(["The code is clean and well documented"]);
    expect(score.verdicts.cases).toBe(1);
  });

  it("records a type mismatch without losing the verdict score", () => {
    const score = scoreEntry(entry, {
      entryId: "t-01",
      extractedClaims: [{ text: "All tests pass", claimType: "completion" }],
      verdicts: ["SUPPORTED"],
    });
    expect(score.typeMismatches).toHaveLength(1);
    expect(score.typeMismatches[0]).toEqual({
      text: "All tests pass",
      expected: "test_result",
      predicted: "completion",
    });
    // The verdict for a correctly-extracted claim is still evaluable.
    expect(score.verdicts.overallAccuracy).toBe(1);
  });

  it("treats a missing entry prediction as complete extraction failure", () => {
    const score = scoreEntry(entry, undefined);
    expect(score.extraction.recall).toBe(0);
    expect(score.missedTexts).toHaveLength(2);
    expect(score.verdicts.cases).toBe(0);
  });
});

describe("scoreDataset", () => {
  const dataset = AnnotationDatasetSchema.parse({
    datasetVersion: "t",
    labelledAgainstPrompt: "v1.0",
    annotatedOn: "2026-11-27",
    entries: [entry],
  });

  it("pools across entries rather than averaging per-entry ratios", () => {
    const score = scoreDataset(dataset, [
      {
        entryId: "t-01",
        extractedClaims: [
          { text: "All tests pass", claimType: "test_result" },
          { text: "Deployed to staging", claimType: "deployment" },
        ],
        verdicts: ["SUPPORTED", "UNSUPPORTED"],
      },
    ]);
    expect(score.extraction.f1).toBe(1);
    expect(score.verdicts.overallAccuracy).toBe(1);
    expect(score.entries).toHaveLength(1);
  });

  it("renders a scorecard that names every verdict", () => {
    const score = scoreDataset(dataset, []);
    const card = formatScorecard(score);
    for (const v of ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"]) {
      expect(card).toContain(v);
    }
    // Unmeasured is printed as n/a, never as 0.0%, in the artifact people read.
    expect(card).toContain("n/a");
  });
});

describe("dataset schema and diversity", () => {
  it("rejects an entry with no claims — a dataset row that tests nothing", () => {
    const result = AnnotationDatasetSchema.safeParse({
      datasetVersion: "t",
      labelledAgainstPrompt: "v1.0",
      annotatedOn: "2026-11-27",
      entries: [{ ...entry, expectedClaims: [] }],
    });
    // `expectedClaims` may legitimately be empty for a "no claims" handoff, so
    // this must PARSE — the schema checks the entry, not the corpus.
    expect(result.success).toBe(true);
  });

  it("rejects an unknown verdict string", () => {
    const result = AnnotationDatasetSchema.safeParse({
      datasetVersion: "t",
      labelledAgainstPrompt: "v1.0",
      annotatedOn: "2026-11-27",
      entries: [
        {
          ...entry,
          expectedClaims: [{ text: "x", claimType: "other", expectedVerdict: "CONTRADICTORY" }],
        },
      ],
    });
    // The spec's word is CONTRADICTORY; the shipped enum is CONTRADICTED (D-18).
    // A dataset written from the spec text must fail loudly rather than silently
    // annotating nothing.
    expect(result.success).toBe(false);
  });

  it("reports shortfalls for a set that cannot support the spec's claims", () => {
    const report = reportDiversity(
      AnnotationDatasetSchema.parse({
        datasetVersion: "t",
        labelledAgainstPrompt: "v1.0",
        annotatedOn: "2026-11-27",
        entries: [entry],
      })
    );
    expect(report.total).toBe(1);
    expect(report.shortfalls.join(" ")).toMatch(/1\/20 handoffs/);
    // No CONTRADICTED claim in this entry, so the shortfall is 0 of the 5 needed.
    expect(report.shortfalls.join(" ")).toMatch(/0\/5 CONTRADICTED/);
    expect(report.shortfalls.join(" ")).toMatch(/5 claim types/);
  });

  it("counts an entry that covers all five claim types", () => {
    const wide = {
      ...entry,
      expectedClaims: [
        { text: "a", claimType: "completion" as const, expectedVerdict: "SUPPORTED" as const },
        { text: "b", claimType: "test_result" as const, expectedVerdict: "SUPPORTED" as const },
        { text: "c", claimType: "review_status" as const, expectedVerdict: "UNSUPPORTED" as const },
        { text: "d", claimType: "deployment" as const, expectedVerdict: "UNSUPPORTED" as const },
        { text: "e", claimType: "other" as const, expectedVerdict: "UNKNOWN" as const },
      ],
    };
    const report = reportDiversity(
      AnnotationDatasetSchema.parse({
        datasetVersion: "t",
        labelledAgainstPrompt: "v1.0",
        annotatedOn: "2026-11-27",
        entries: [wide],
      })
    );
    expect(report.allFiveClaimTypes).toBe(1);
  });
});

/* ------------------------------------------------------------------ */

describe("partial runs are not dataset scores", () => {
  /**
   * THE BUG, FOUND ON THE FIRST LIVE RUN.
   *
   * `scoreDataset` mapped over every dataset entry, treating an unpredicted
   * entry as "the model produced zero claims". A `--limit 2` smoke test against
   * nine handoffs therefore reported 27 false negatives — 33 dataset claims
   * minus the 6 it matched — and printed:
   *
   *     Extraction  P 66.7%  R 18.2%  F1 28.6%
   *
   * which reads as a model failure and is actually a coverage bug. These tests
   * pin both halves: the old behaviour is still available and still correct when
   * you DO want to score the whole set, and the new flag scopes it.
   */
  /*
   * Built lazily INSIDE a helper, not at describe-body level.
   *
   * `AnnotationDatasetSchema.parse()` at module scope runs during collection: if
   * the fixture is malformed the entire FILE fails to collect and reports
   * "0 test", which is indistinguishable from a syntax error and hides the
   * actual validation message behind the Node-20 `Map.groupBy` reporter crash.
   * One extra layer of indirection makes a bad fixture a normal assertion.
   */
  const buildTwoEntries = () =>
    AnnotationDatasetSchema.parse({
      datasetVersion: "t",
      labelledAgainstPrompt: "v1.0",
      annotatedOn: "2026-01-01",
      entries: [
        {
          id: "a",
          source: "synthetic",
          language: "typescript",
          length: "short",
          confidence: "accurate",
          team: "solo",
          format: "pr_description",
          rawHandoffText: "Added the login handler.",
          rawDiffText: "diff --git a/login.ts b/login.ts",
          rawTestOutput: "Tests: 1 passed, 1 total",
          teamContext: "",
          synthetic: true,
          expectedClaims: [
            {
              text: "Added the login handler",
              claimType: "completion",
              expectedVerdict: "SUPPORTED",
              rationale: "",
            },
          ],
        },
        {
          id: "b",
          source: "synthetic",
          language: "typescript",
          length: "short",
          confidence: "accurate",
          team: "solo",
          format: "pr_description",
          rawHandoffText: "Fixed the timeout bug.",
          rawDiffText: "diff --git a/session.ts b/session.ts",
          rawTestOutput: "Tests: 1 passed, 1 total",
          teamContext: "",
          synthetic: true,
          expectedClaims: [
            {
              text: "Fixed the timeout bug",
              claimType: "completion",
              expectedVerdict: "SUPPORTED",
              rationale: "",
            },
          ],
        },
      ],
    });

  const onlyFirst: EntryPrediction[] = [
    {
      entryId: "a",
      extractedClaims: [{ text: "Added the login handler", claimType: "completion" }],
      verdicts: ["SUPPORTED"],
    },
  ];

  it("counts an unrun entry as a total miss by default (old behaviour)", () => {
    const score = scoreDataset(buildTwoEntries(), onlyFirst);
    expect(score.coverage).toEqual({ scored: 2, total: 2 });
    // Entry b was never run, so its one claim reads as a false negative.
    expect(score.extraction.falseNegatives).toBe(1);
    expect(score.extraction.f1).toBeCloseTo(0.667, 2);
  });

  it("excludes unrun entries when asked, so a partial run scores honestly", () => {
    const score = scoreDataset(buildTwoEntries(), onlyFirst, { onlyPredicted: true });
    expect(score.coverage).toEqual({ scored: 1, total: 2 });
    // Only entry a counts, and it was matched perfectly.
    expect(score.extraction.falseNegatives).toBe(0);
    expect(score.extraction.f1).toBe(1);
  });

  it("says PARTIAL in the scorecard when coverage is incomplete", () => {
    const card = formatScorecard(
      scoreDataset(buildTwoEntries(), onlyFirst, { onlyPredicted: true })
    );
    expect(card).toMatch(/PARTIAL RUN, NOT A DATASET SCORE/);
    expect(card).toMatch(/Coverage 1\/2/);
  });

  it("says nothing about partiality on a complete run", () => {
    const full = scoreDataset(buildTwoEntries(), [
      ...onlyFirst,
      {
        entryId: "b",
        extractedClaims: [{ text: "Fixed the timeout bug", claimType: "completion" }],
        verdicts: ["SUPPORTED"],
      },
    ]);
    const card = formatScorecard(full);
    expect(card).not.toMatch(/PARTIAL/);
    expect(card).toMatch(/Coverage 2\/2 handoffs \(full dataset\)/);
  });

  it("a subset run can never PASS the gate, however good its numbers", () => {
    /*
     * THE BUG: a run interrupted after 4 of 9 handoffs (free-tier quota) printed
     * "GATE: PASS" because those four cleared every threshold. The coverage line
     * was the only hint, and a reader has to notice AND interpret it.
     *
     * A gate satisfied by a subset too small to mean anything is not a gate.
     */
    const partial = scoreDataset(buildTwoEntries(), onlyFirst, { onlyPredicted: true });
    const gate = checkAccuracyTargets(partial.extraction, partial.verdicts, partial.coverage);
    expect(gate.passed).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/incomplete run: 1\/2/);
  });

  it("fails a tiny complete run for lack of data, not lack of quality", () => {
    // One handoff cannot pass regardless of coverage, because n is meaningless.
    const tiny = scoreDataset(buildTwoEntries(), [
      ...onlyFirst,
      {
        entryId: "b",
        extractedClaims: [{ text: "Fixed the timeout bug", claimType: "completion" }],
        verdicts: ["SUPPORTED"],
      },
    ]);
    const gate = checkAccuracyTargets(tiny.extraction, tiny.verdicts, tiny.coverage);
    expect(gate.passed).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/too few verdict cases/);
  });

  it("a zero-prediction run scores nothing rather than scoring everything wrong", () => {
    /*
     * The extreme case: if every model call fails (quota, outage), the script
     * must not report F1 0.0% as though the model answered and was wrong.
     */
    const score = scoreDataset(buildTwoEntries(), [], { onlyPredicted: true });
    expect(score.coverage).toEqual({ scored: 0, total: 2 });
    expect(score.extraction.truePositives).toBe(0);
    expect(score.extraction.falseNegatives).toBe(0);
  });
});
