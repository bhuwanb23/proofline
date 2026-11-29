import type { ClaimDoc } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import { buildReportMarkdown as serverReport } from "../../../../functions/src/report.js";
import { claimsToReportClaims, buildReportMarkdown as clientReport } from "./export";

/**
 * The client generates the report locally so the flow survives a Spark-plan
 * deployment; the server generates the authoritative copy. If the two disagree,
 * a user gets a different document depending on whether a Cloud Function
 * happened to be reachable — which is worse than either one being wrong,
 * because the difference is invisible.
 */

const handoff = {
  title: "Auth module handoff",
  createdAt: "2026-11-27T10:00:00.000Z",
  claimCount: 3,
};

const claims: ClaimDoc[] = [
  {
    id: "c1",
    handoffId: "h1",
    text: "Auth module is complete",
    claimType: "completion",
    extractionSource: "on_device",
    evidenceSummary: "",
    citedAtomIds: ["diff_files"],
    verdict: "SUPPORTED",
    verdictSource: "cloud",
    verdictReasoning: "Three auth functions were added.",
    humanCorrected: false,
    originalVerdict: null,
    originalReasoning: null,
    overrideReason: null,
    deterministicEvidence: null,
    createdAt: handoff.createdAt,
    updatedAt: handoff.createdAt,
  },
  {
    id: "c2",
    handoffId: "h1",
    text: "All tests passing",
    claimType: "test_result",
    extractionSource: "on_device",
    evidenceSummary: "",
    citedAtomIds: ["test_failed"],
    verdict: "CONTRADICTED",
    verdictSource: "cloud",
    verdictReasoning: "2 of 4 tests are failing (login_refresh, session_timeout).",
    humanCorrected: true,
    originalVerdict: "SUPPORTED",
    originalReasoning: null,
    overrideReason: null,
    deterministicEvidence: null,
    createdAt: handoff.createdAt,
    updatedAt: handoff.createdAt,
  },
  {
    id: "c3",
    handoffId: "h1",
    text: "Deployed to staging",
    claimType: "deployment",
    extractionSource: "on_device",
    evidenceSummary: "",
    citedAtomIds: [],
    verdict: "UNSUPPORTED",
    verdictSource: "cloud",
    verdictReasoning: "No deployment evidence in the diff or test output.",
    humanCorrected: false,
    originalVerdict: null,
    originalReasoning: null,
    overrideReason: null,
    deterministicEvidence: null,
    createdAt: handoff.createdAt,
    updatedAt: handoff.createdAt,
  },
];

describe("client and server reports are byte-identical", () => {
  it("renders the same Markdown from the same claims", () => {
    const client = clientReport(handoff, claimsToReportClaims(claims));
    const server = serverReport(
      handoff,
      claims.map((c) => ({
        text: c.text,
        claimType: c.claimType,
        verdict: c.verdict,
        verdictReasoning: c.verdictReasoning,
        humanCorrected: c.humanCorrected,
        originalVerdict: c.originalVerdict,
      }))
    );
    expect(client).toBe(server);
  });

  it("handles an empty claim set identically", () => {
    expect(clientReport(handoff, [])).toBe(serverReport(handoff, []));
  });

  it("handles a claim containing quotes and newlines identically", () => {
    const tricky = [
      {
        text: 'He said "it works"\nand left',
        claimType: "other",
        verdict: null,
        verdictReasoning: "No reasoning provided",
        humanCorrected: false,
        originalVerdict: null,
      },
    ];
    expect(clientReport(handoff, tricky)).toBe(serverReport(handoff, tricky));
  });
});

describe("report content", () => {
  const markdown = clientReport(handoff, claimsToReportClaims(claims));

  it("puts problems before successes", () => {
    // A reader should hit the contradicted claim before the supported one.
    expect(markdown.indexOf("CONTRADICTED Claims")).toBeLessThan(
      markdown.indexOf("SUPPORTED Claims")
    );
  });

  it("records human overrides alongside the original verdict", () => {
    expect(markdown).toMatch(/human override from SUPPORTED/);
  });

  it("counts every verdict in the summary", () => {
    expect(markdown).toMatch(/Total claims verified: 3/);
    expect(markdown).toMatch(/Contradicted: 1/);
    expect(markdown).toMatch(/Human corrections: 1/);
  });

  it("names both models actually used", () => {
    expect(markdown).toMatch(/Gemini Nano/);
    expect(markdown).toMatch(/Gemini 3\.8 Flash/);
  });

  it("never claims a dead 2.5 model", () => {
    expect(markdown).not.toMatch(/Gemini 2\.5/);
  });

  it("keeps a multiline claim on one line so the list stays valid", () => {
    const tricky = clientReport(handoff, [
      {
        text: "line one\nline two",
        claimType: "other",
        verdict: "UNKNOWN",
        verdictReasoning: "x",
        humanCorrected: false,
        originalVerdict: null,
      },
    ]);
    const bullet = tricky.split("\n").find((l) => l.startsWith("- **"));
    expect(bullet).toContain("line one line two");
  });
});
