import type { EvidenceAtom, VerdictRequest } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import { stripCodeFence } from "../src/ai/extraction";
import { fallbackVerdict, guardVerdict, validateCitations } from "../src/ai/guard";
import {
  MAX_VERDICT_PROMPT_CHARS,
  buildExtractionPrompt,
  buildVerdictPrompt,
} from "../src/ai/prompts";

const atom = (id: string, over: Partial<EvidenceAtom> = {}): EvidenceAtom => ({
  id,
  kind: "test_failed",
  statement: "2 of 4 tests failing (login_refresh, session_timeout)",
  provenance: { source: "parser" },
  decisive: true,
  ...over,
});

describe("guardVerdict — citations", () => {
  it("drops atom IDs the model invented", () => {
    const g = guardVerdict(
      {
        verdict: "CONTRADICTED",
        reasoning: "2 of 4 tests are failing.",
        citedAtomIds: ["test_failed_1", "made_up_atom"],
        confidence: 0.9,
      },
      [atom("test_failed_1")],
      { truncated: false, testCountsKnown: true }
    );

    expect(g.citedAtomIds).toEqual(["test_failed_1"]);
    expect(g.rejectedCitations).toEqual(["made_up_atom"]);
    expect(g.adjusted).toBe(true);
    // An adjusted verdict must not keep its original confidence.
    expect(g.confidence).toBeLessThanOrEqual(0.5);
  });

  it("keeps a well-cited verdict untouched", () => {
    const g = guardVerdict(
      {
        verdict: "CONTRADICTED",
        reasoning: "2 of 4 tests are failing.",
        citedAtomIds: ["test_failed_1"],
        confidence: 0.95,
      },
      [atom("test_failed_1")],
      { truncated: false, testCountsKnown: true }
    );
    expect(g.adjusted).toBe(false);
    expect(g.confidence).toBe(0.95);
    expect(g.citedAtomIds).toEqual(["test_failed_1"]);
  });
});

describe("guardVerdict — a truncated diff cannot prove absence", () => {
  const nonDecisive = atom("probe_miss_c0", {
    kind: "probe_miss",
    statement: "0 of 812 added lines match /deploy/i",
    decisive: false,
  });

  it("softens UNSUPPORTED to UNKNOWN on truncated evidence", () => {
    const g = guardVerdict(
      {
        verdict: "UNSUPPORTED",
        reasoning: "No deployment code found.",
        citedAtomIds: ["probe_miss_c0"],
        confidence: 0.8,
      },
      [nonDecisive],
      { truncated: true, testCountsKnown: true }
    );

    expect(g.verdict).toBe("UNKNOWN");
    expect(g.adjustmentReason).toMatch(/truncated/i);
  });

  it("allows CONTRADICTED when a decisive complete atom settles it", () => {
    // A parsed failing-test count came from the complete test output, not from
    // the truncated diff, so it can still refute a test claim.
    const g = guardVerdict(
      {
        verdict: "CONTRADICTED",
        reasoning: "2 of 4 tests failing.",
        citedAtomIds: ["test_failed_1"],
        confidence: 0.9,
      },
      [atom("test_failed_1")],
      { truncated: true, testCountsKnown: true }
    );
    expect(g.verdict).toBe("CONTRADICTED");
    expect(g.adjusted).toBe(false);
  });

  it("leaves UNSUPPORTED alone when nothing was truncated", () => {
    const g = guardVerdict(
      {
        verdict: "UNSUPPORTED",
        reasoning: "No deployment evidence found.",
        citedAtomIds: ["probe_miss_c0"],
        confidence: 0.7,
      },
      [nonDecisive],
      { truncated: false, testCountsKnown: true }
    );
    expect(g.verdict).toBe("UNSUPPORTED");
  });
});

describe("guardVerdict — unparseable tests are not passing tests", () => {
  it("softens a SUPPORTED test claim when counts are unknown", () => {
    // This is the false-confirmation failure the nullable test counts exist to
    // prevent: "all tests pass" against output nobody could parse must not
    // resolve to a confident SUPPORTED.
    const g = guardVerdict(
      {
        verdict: "SUPPORTED",
        reasoning: "Tests are passing.",
        citedAtomIds: [],
        confidence: 0.85,
      },
      [],
      { truncated: false, testCountsKnown: false }
    );

    expect(g.verdict).toBe("UNKNOWN");
    expect(g.adjustmentReason).toMatch(/could not be parsed|unknown/i);
  });

  it("does not soften a non-test claim", () => {
    const g = guardVerdict(
      {
        verdict: "SUPPORTED",
        reasoning: "The auth module gained three exported functions.",
        citedAtomIds: ["symbol_added_1"],
        confidence: 0.8,
      },
      [atom("symbol_added_1", { kind: "symbol_added", decisive: true })],
      { truncated: false, testCountsKnown: false }
    );
    expect(g.verdict).toBe("SUPPORTED");
  });
});

describe("fallbackVerdict", () => {
  it("never returns SUPPORTED", () => {
    // A failed classification is not evidence of anything. Defaulting to the
    // optimistic verdict turns a network blip into a fabricated confirmation.
    for (const reason of ["timeout", "schema mismatch", ""]) {
      expect(fallbackVerdict(reason).verdict).toBe("UNKNOWN");
    }
  });

  it("carries a user-facing reason", () => {
    expect(fallbackVerdict("timeout").reasoning).toMatch(/Classification failed/i);
  });
});

describe("validateCitations", () => {
  it("splits valid from invented ids", () => {
    const r = validateCitations(["a", "b", "zzz"], ["a", "b"]);
    expect(r.valid).toEqual(["a", "b"]);
    expect(r.invalid).toEqual(["zzz"]);
  });
});

/* ------------------------------------------------------------------ */

describe("privacy boundary — Stage 2 prompt", () => {
  const base: VerdictRequest = {
    claimText: "All tests passing",
    claimType: "test_result",
    evidenceStatements: ["[test_failed_1] 2 of 4 tests failing"],
    allowedAtomIds: ["test_failed_1"],
    testCounts: { passed: 2, failed: 2, total: 4 },
    filesChanged: 3,
    truncated: false,
  };

  it("contains no source code", () => {
    const prompt = buildVerdictPrompt(base);
    for (const forbidden of ["diff --git", "@@", "function ", "import ", "const "]) {
      expect(prompt).not.toContain(forbidden);
    }
  });

  it("says out loud when counts are unparseable", () => {
    const prompt = buildVerdictPrompt({
      ...base,
      testCounts: { passed: null, failed: null, total: null },
    });
    expect(prompt).toMatch(/unparseable/i);
    expect(prompt).toMatch(/do not assume/i);
  });

  it("warns the juror about truncation", () => {
    const prompt = buildVerdictPrompt({ ...base, truncated: true });
    expect(prompt).toMatch(/truncated/i);
    expect(prompt).toMatch(/UNKNOWN/);
  });

  it("refuses to send a prompt large enough to hide leaked source", () => {
    // The guard against the realistic leak: someone stuffing a file into
    // claimText "temporarily".
    expect(() =>
      buildVerdictPrompt({
        ...base,
        claimText: "x".repeat(MAX_VERDICT_PROMPT_CHARS),
      })
    ).toThrow(/privacy boundary/i);
  });

  it("lists every allowed atom id so citations can be checked", () => {
    const prompt = buildVerdictPrompt({
      ...base,
      allowedAtomIds: ["test_failed_1", "probe_hit_c0"],
    });
    expect(prompt).toContain("test_failed_1");
    expect(prompt).toContain("probe_hit_c0");
  });
});

describe("Stage 1 prompt", () => {
  const parts = {
    handoffText: "Auth is complete, all tests pass.",
    diffText: "diff --git a/x b/x\n+x",
    testOutputText: "Tests: 4 passed",
    truncated: false,
  };

  it("puts a truncation warning BEFORE the diff", () => {
    // Buried after a 9,000-character diff, the warning is routinely ignored —
    // which produces exactly the absence claims the softening rule exists for.
    const prompt = buildExtractionPrompt({ ...parts, truncated: true });
    const warnAt = prompt.indexOf("IMPORTANT");
    const diffAt = prompt.indexOf("<diff>");
    expect(warnAt).toBeGreaterThan(-1);
    expect(warnAt).toBeLessThan(diffAt);
  });

  it("includes all three inputs when nothing is truncated", () => {
    const prompt = buildExtractionPrompt(parts);
    expect(prompt).toContain(parts.handoffText);
    expect(prompt).toContain(parts.testOutputText);
    expect(prompt).not.toContain("IMPORTANT");
  });

  it("asks for JSON explicitly", () => {
    expect(buildExtractionPrompt(parts)).toMatch(/Return JSON/);
  });
});

describe("stripCodeFence", () => {
  it("unwraps a fenced json block", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it("unwraps a bare fence", () => {
    expect(stripCodeFence('```\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it("leaves plain json alone", () => {
    expect(stripCodeFence('{"a":1}')).toBe('{"a":1}');
  });
});
