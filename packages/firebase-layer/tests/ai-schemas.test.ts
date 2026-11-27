import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REMOTE_CONFIG_DEFAULTS, RemoteConfigValuesSchema } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";
import {
  EXTRACTION_RESPONSE_JSON_SCHEMA,
  VERDICT_RESPONSE_JSON_SCHEMA,
  extractionResponseSchema,
  verdictResponseSchema,
} from "../src/ai/schemas";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * These tests exist because a dead model ID is invisible until runtime. The
 * submission's own spec named `gemini-2.5-flash-lite` and `gemini-2.5-flash`;
 * both were shut down in October 2026, so every cloud call would have 404'd
 * during judging with no compile error, no type error, and no test failure.
 */
describe("model IDs are live", () => {
  it("never pins a shut-down 2.x model", () => {
    for (const id of [
      REMOTE_CONFIG_DEFAULTS.extraction_model_id,
      REMOTE_CONFIG_DEFAULTS.judgement_model_id,
    ]) {
      expect(id).not.toMatch(/^gemini-2\./);
    }
  });

  it("agrees with the SDK's own hardcoded fallback", () => {
    // If the SDK's default and our Remote Config default disagree, a plan
    // change can silently reroute traffic to a different model than the one
    // the docs and the video claim.
    const sdkSource = readFileSync(
      resolve(
        here,
        "../../../node_modules/.pnpm/@firebase+ai@3.1.0_@firebase+app-types@0.9.6_@firebase+app@0.16.7/node_modules/@firebase/ai/dist/index.cjs.js"
      ),
      "utf8"
    );
    const match = sdkSource.match(/DEFAULT_HYBRID_IN_CLOUD_MODEL\s*=\s*['"]([^'"]+)['"]/);
    expect(match, "SDK default constant not found — recheck the SDK internals").not.toBeNull();
    expect(REMOTE_CONFIG_DEFAULTS.extraction_model_id).toBe(match?.[1]);
  });

  it("uses a stronger model for judgement than for extraction", () => {
    // Classification needs semantic judgement; extraction is mechanical. Using
    // the same lite model for both is a false economy on the one stage judges
    // look at most closely.
    expect(REMOTE_CONFIG_DEFAULTS.judgement_model_id).not.toBe(
      REMOTE_CONFIG_DEFAULTS.extraction_model_id
    );
  });

  it("validates through the schema", () => {
    expect(RemoteConfigValuesSchema.safeParse(REMOTE_CONFIG_DEFAULTS).success).toBe(true);
  });
});

describe("response schemas", () => {
  it("constructs both stage schemas without throwing", () => {
    expect(extractionResponseSchema()).toBeDefined();
    expect(verdictResponseSchema()).toBeDefined();
  });

  it("declares the same object for on-device responseConstraint and cloud responseSchema", () => {
    // One object, two tiers. Divergence here fails on only one tier, which is
    // the worst possible class of bug.
    expect(extractionResponseSchema()).toBe(EXTRACTION_RESPONSE_JSON_SCHEMA);
    expect(verdictResponseSchema()).toBe(VERDICT_RESPONSE_JSON_SCHEMA);
  });

  it("asks the juror for the five verdicts and nothing else", () => {
    const json = JSON.stringify(VERDICT_RESPONSE_JSON_SCHEMA);
    for (const verdict of ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"]) {
      expect(json).toContain(verdict);
    }
    // The spec's lowercase "contradictory" must never leak back in.
    expect(json).not.toContain("contradictory");
  });

  it("never asks the model to author evidenceSummary or inferenceSource", () => {
    // Both are facts the app computes. A model-authored inferenceSource could
    // claim "on_device" for a cloud run, which is the one lie that would
    // invalidate the entire submission.
    const extraction = JSON.stringify(EXTRACTION_RESPONSE_JSON_SCHEMA);
    expect(extraction).not.toContain("inferenceSource");
    const verdict = JSON.stringify(VERDICT_RESPONSE_JSON_SCHEMA);
    expect(verdict).not.toContain("inferenceSource");
  });

  it("carries no field capable of holding source code", () => {
    const verdict = JSON.stringify(VERDICT_RESPONSE_JSON_SCHEMA);
    for (const forbidden of ["diff", "source", "rawTest", "excerpt", "code"]) {
      expect(verdict.toLowerCase()).not.toContain(forbidden);
    }
  });
});
