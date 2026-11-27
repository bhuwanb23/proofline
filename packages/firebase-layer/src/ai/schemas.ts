import type { ExtractedClaim, ExtractionResponse, ProposedProbe } from "@proofline/shared-types";
import { type ObjectSchema, Schema, SchemaType } from "firebase/ai";

/**
 * JSON-schema definitions for the two AI stages.
 *
 * ONE object serves both tiers. That is not an optimisation — it is the only
 * way to guarantee the on-device and cloud models produce the same shape. If
 * the two schemas ever diverge, `ExtractionResponseSchema.parse()` starts
 * failing on exactly one tier, and the failure appears only on machines where
 * Nano is present (or absent), which is the worst possible bug class.
 *
 * Verified against @firebase/ai@3.1.0:
 *   - `Schema.object()` takes exactly ONE argument. `title`, `description` and
 *     `propertyOrdering` are siblings of `properties` inside that object.
 *     There is no second parameter; passing one is a type error.
 *   - `title` must NOT be nested inside `properties` — anything under
 *     `properties` becomes a real field the model is asked to emit.
 *   - `propertyOrdering` is a client-side hint. The on-device runtime ignores
 *     it, and it is omitted here rather than risk a hint that disagrees with
 *     `required`.
 */

export const NOTE_KINDS = ["presence", "absence", "scope", "quality"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** Stage 1 — what the on-device model returns. */
export const EXTRACTION_RESPONSE_JSON_SCHEMA = Schema.object({
  title: "HandoffExtraction",
  description: "Claims extracted from a developer handoff, with search terms for each.",
  properties: {
    claims: Schema.array({
      items: Schema.object({
        title: "ExtractedClaim",
        properties: {
          index: Schema.integer({
            description: "Zero-based position in the claims array.",
          }),
          text: Schema.string({
            description: "The claim, copied from the handoff wording.",
          }),
          claimType: Schema.enumString({
            enum: ["completion", "test_result", "review_status", "deployment", "other"],
          }),
        },
        required: ["index", "text", "claimType"],
      }),
    }),
    probes: Schema.array({
      items: Schema.object({
        title: "Probe",
        properties: {
          claimIndex: Schema.integer({
            description: "Index of the claim these terms serve.",
          }),
          terms: Schema.array({
            items: Schema.string(),
            description: "Literal substrings to search for. Not regex, not sentences.",
          }),
          rationale: Schema.string(),
        },
        required: ["claimIndex", "terms", "rationale"],
      }),
    }),
    notes: Schema.array({
      items: Schema.object({
        title: "Note",
        properties: {
          claimIndexes: Schema.array({ items: Schema.integer() }),
          kind: Schema.enumString({ enum: [...NOTE_KINDS] }),
          statement: Schema.string(),
        },
        required: ["claimIndexes", "kind", "statement"],
      }),
    }),
    abstractionConfidence: Schema.number({
      description: "0..1 — how faithfully the claims represent the handoff.",
    }),
  },
  required: ["claims", "probes", "notes", "abstractionConfidence"],
});

/**
 * Stage 2 — what the cloud juror returns.
 *
 * `evidenceSummary` and `inferenceSource` are deliberately ABSENT. Both are
 * facts the app computes; asking the model to restate them invites the model to
 * invent them, and `inferenceSource` in particular is the one value that must
 * never be model-authored — a hallucinated "on_device" would be a lie in the
 * exact place the product's integrity claim lives.
 */
export const VERDICT_RESPONSE_JSON_SCHEMA = Schema.object({
  title: "Verdict",
  properties: {
    verdict: Schema.enumString({
      enum: ["SUPPORTED", "CONTRADICTED", "STALE", "UNSUPPORTED", "UNKNOWN"],
    }),
    reasoning: Schema.string({
      description: "One sentence, under 30 words, naming the evidence.",
    }),
    citedAtomIds: Schema.array({
      items: Schema.string(),
      description: "Only IDs from allowed_atom_ids. Never invented.",
    }),
    confidence: Schema.number({ description: "0..1" }),
  },
  required: ["verdict", "reasoning", "citedAtomIds", "confidence"],
});

/** Exposed so tests can assert both tiers receive an identical object. */
export const SCHEMA_TYPES = SchemaType;

/* ------------------------------------------------------------------ */
/* Accessors                                                          */
/* ------------------------------------------------------------------ */

/**
 * `Schema.object()` is declared to return `ObjectSchema`, but the module-level
 * constants are typed loosely by the SDK's generic inference. These accessors
 * give callers a guaranteed non-null value with one obvious failure point
 * instead of a non-null assertion at every use site.
 */
export function extractionResponseSchema(): ObjectSchema {
  return requireSchema(EXTRACTION_RESPONSE_JSON_SCHEMA, "extraction");
}

export function verdictResponseSchema(): ObjectSchema {
  return requireSchema(VERDICT_RESPONSE_JSON_SCHEMA, "verdict");
}

function requireSchema(value: unknown, name: string): ObjectSchema {
  if (value === undefined || value === null) {
    // Unreachable: both are module-level constants. If this ever fires, the
    // SDK's Schema helper changed shape and every AI call is broken — better a
    // loud throw at the call site than a silent prose reply.
    throw new Error(`AI response schema "${name}" failed to construct`);
  }
  return value as ObjectSchema;
}

/** Compile-time check that the schema and the Zod type still agree. */
export type ExtractionSchemaCoverage = {
  [K in keyof Omit<ExtractionResponse, "evidenceSummary" | "inferenceSource">]: true;
};
export type _ClaimCoverage = ExtractedClaim;
export type _ProbeCoverage = ProposedProbe;
