import { z } from "zod";

/**
 * Remote Config keys and defaults.
 *
 * Defaults MUST mirror firebase/remoteconfig.template.json. A mismatch is a
 * silent behavioural bug — the app would run differently before the first
 * fetch than after, and only in production. `tests/remote-config.test.ts`
 * compares the two and fails on drift.
 *
 * The Zod schema exists because the SDK's typed getters are not actually
 * safe: `getNumber()` returns NaN for a missing key with no default, and NaN
 * compares false against every threshold — which silently disables cloud
 * escalation and produces an app that looks like it is working. Validation at
 * the boundary turns that into a loud startup failure instead.
 */

export const REMOTE_CONFIG_KEYS = {
  promptVersion: "claim_extraction_prompt_version",
  escalationMinConfidence: "cloud_escalation_min_confidence",
  escalationThresholds: "cloud_escalation_thresholds",
  extractionModelId: "extraction_model_id",
  judgementModelId: "judgement_model_id",
  maxDiffChars: "max_diff_chars",
  strictLocalOnly: "strict_local_only",
} as const;

export type RemoteConfigKey = (typeof REMOTE_CONFIG_KEYS)[keyof typeof REMOTE_CONFIG_KEYS];

export const RemoteConfigValuesSchema = z.object({
  claim_extraction_prompt_version: z.string().min(1),
  /**
   * 4.4.5 — a probability PER CLAIM TYPE, not one number.
   *
   * Shape: `{ default, completion, test_result, review_status, deployment,
   * other }`, each in [0,1]. The scalar form (`0.7`) is still accepted because
   * every deployed client has it cached, and `parseThresholds` in
   * `@proofline/beta-metrics` normalises both shapes into the object.
   *
   * Why this is not `z.number()` with a comment: the schema is what the
   * consumer validates against, and a schema that says `number` while the code
   * reads an object is exactly how the `getNumber()`-returns-0 bug would have
   * shipped unnoticed.
   */
  /**
   * 4.4.5 — the key that drives escalation from 4.4 onward.
   *
   * Accepts the object form only; the legacy scalar lives on the DEPRECATED key
   * below and is folded in by the reader, so this schema describes exactly one
   * shape and there is no ambiguity about which wins.
   */
  cloud_escalation_thresholds: z
    .object({
      default: z.number().min(0).max(1).optional(),
      completion: z.number().min(0).max(1).optional(),
      test_result: z.number().min(0).max(1).optional(),
      review_status: z.number().min(0).max(1).optional(),
      deployment: z.number().min(0).max(1).optional(),
      other: z.number().min(0).max(1).optional(),
    })
    .strict()
    .refine((o) => Object.keys(o).length > 0, { message: "at least one threshold" }),
  /**
   * DEPRECATED — superseded by `cloud_escalation_thresholds`.
   *
   * Kept in the schema because the template still declares it and the drift
   * test compares the two, and because a client that only fetched the old key
   * must still be able to read a threshold. Scalars only: this key is
   * NUMBER-typed in the template and a JSON object cannot be deployed to it.
   */
  cloud_escalation_min_confidence: z.number().min(0).max(1),
  /**
   * Model IDs are validated by shape, not by enumeration: the allowed list
   * changes faster than the app ships. What is rejected is anything in the
   * 2.x family, which shut down in June 2026 and reroutes from Dec 1 2026 —
   * one day after submission.
   */
  extraction_model_id: z
    .string()
    .min(1)
    .refine((id) => !/^gemini-2\./.test(id), { message: "gemini-2.x is shut down or rerouting" }),
  judgement_model_id: z
    .string()
    .min(1)
    .refine((id) => !/^gemini-2\./.test(id), { message: "gemini-2.x is shut down or rerouting" }),
  max_diff_chars: z.number().int().positive(),
  strict_local_only: z.boolean(),
});

export type RemoteConfigValues = z.infer<typeof RemoteConfigValuesSchema>;

export const REMOTE_CONFIG_DEFAULTS: RemoteConfigValues = {
  claim_extraction_prompt_version: "v1.0",
  /*
   * 4.4.5 — compiled defaults mirror the template's JSON parameter exactly.
   *
   * These are the SPEC'S EXAMPLE VALUES, not tuned ones: no override data has
   * accumulated yet. Keeping them identical to the template means a fresh
   * install with no fetch behaves like a fetched one.
   */
  cloud_escalation_thresholds: {
    default: 0.7,
    completion: 0.65,
    test_result: 0.5,
    review_status: 0.75,
    deployment: 0.8,
    other: 0.7,
  },
  /*
   * DEPRECATED key — stays a scalar, matching its NUMBER template type.
   *
   * 4.4.5 wanted this key to become JSON. It cannot: the parameter is
   * NUMBER-typed in the deployed template, changing a live parameter's
   * `valueType` is not a documented operation, and a build that already cached
   * "0.7" would keep reading it anyway. So the scalar stays, frozen, for
   * clients that only know about this key.
   */
  cloud_escalation_min_confidence: 0.7,
  extraction_model_id: "gemini-3.5-flash-lite",
  judgement_model_id: "gemini-3.8-flash",
  max_diff_chars: 24000,
  strict_local_only: false,
};

/** Throws with a named-field message rather than letting NaN propagate. */
export function validateRemoteConfigValues(raw: unknown): RemoteConfigValues {
  const result = RemoteConfigValuesSchema.safeParse(raw);
  if (result.success) return result.data;

  const detail = result.error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid Remote Config values — ${detail}`);
}
