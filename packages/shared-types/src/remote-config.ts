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
  extractionModelId: "extraction_model_id",
  judgementModelId: "judgement_model_id",
  maxDiffChars: "max_diff_chars",
  strictLocalOnly: "strict_local_only",
} as const;

export type RemoteConfigKey = (typeof REMOTE_CONFIG_KEYS)[keyof typeof REMOTE_CONFIG_KEYS];

export const RemoteConfigValuesSchema = z.object({
  claim_extraction_prompt_version: z.string().min(1),
  /** A probability. Outside [0,1] the escalation comparison is meaningless. */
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
