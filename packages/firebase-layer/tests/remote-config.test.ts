import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REMOTE_CONFIG_DEFAULTS, RemoteConfigValuesSchema } from "@proofline/shared-types";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const templatePath = resolve(here, "../../../firebase/remoteconfig.template.json");

interface Template {
  parameters: Record<string, { defaultValue: { value: string }; valueType: string }>;
}

const template = JSON.parse(readFileSync(templatePath, "utf8")) as Template;

/**
 * The Remote Config template is the only copy of these values that ships, and
 * it is the only copy the Firebase console shows. Code defaults and template
 * defaults drifting apart means the app behaves differently before and after
 * the first successful fetch — and only in production, where the fetch takes
 * long enough for someone to notice the difference.
 */
describe("Remote Config defaults match the deployed template", () => {
  it("declares every key the code reads", () => {
    for (const key of Object.keys(REMOTE_CONFIG_DEFAULTS)) {
      expect(template.parameters, `template is missing "${key}"`).toHaveProperty(key);
    }
  });

  it("has no template key the code ignores", () => {
    for (const key of Object.keys(template.parameters)) {
      expect(REMOTE_CONFIG_DEFAULTS, `code is missing "${key}"`).toHaveProperty(key);
    }
  });

  it("agrees on every value, coerced to the right type", () => {
    for (const [key, codeValue] of Object.entries(REMOTE_CONFIG_DEFAULTS)) {
      const param = template.parameters[key];
      expect(param, key).toBeDefined();

      if (param.valueType === "NUMBER") {
        expect(Number(param.defaultValue.value), key).toBe(codeValue);
      } else if (param.valueType === "BOOLEAN") {
        expect(param.defaultValue.value === "true", key).toBe(codeValue);
      } else {
        expect(param.defaultValue.value, key).toBe(codeValue);
      }
    }
  });
});

describe("Remote Config values are type-safe after the getters run", () => {
  it("yields values the schema accepts", () => {
    const parsed = RemoteConfigValuesSchema.parse(REMOTE_CONFIG_DEFAULTS);
    expect(parsed.cloud_escalation_min_confidence).toBeGreaterThanOrEqual(0);
    expect(parsed.cloud_escalation_min_confidence).toBeLessThanOrEqual(1);
    expect(parsed.max_diff_chars).toBeGreaterThan(0);
  });

  it("rejects a NaN threshold, which would silently disable escalation", () => {
    // getNumber() returns NaN when a key is missing and has no default. NaN
    // compares false against every threshold, so escalation would never fire.
    const result = RemoteConfigValuesSchema.safeParse({
      ...REMOTE_CONFIG_DEFAULTS,
      cloud_escalation_min_confidence: Number.NaN,
    });
    expect(result.success).toBe(false);
  });

  it("keeps the escalation threshold inside the confidence range", () => {
    const result = RemoteConfigValuesSchema.safeParse({
      ...REMOTE_CONFIG_DEFAULTS,
      cloud_escalation_min_confidence: 1.4,
    });
    expect(result.success).toBe(false);
  });

  it("only allows model IDs that exist and are not scheduled to reroute", () => {
    const parsed = RemoteConfigValuesSchema.parse(REMOTE_CONFIG_DEFAULTS);
    // 2.x shut down in June 2026; 2.5 reroutes from Dec 1 2026 — one day after
    // submission. Either would break the demo silently.
    expect(parsed.extraction_model_id).not.toMatch(/gemini-2\./);
    expect(parsed.judgement_model_id).not.toMatch(/gemini-2\./);
  });
});
