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

/* ------------------------------------------------------------------ */
/* Session cache (Phase 2.4.3, optimisation 5)                        */
/* ------------------------------------------------------------------ */

describe("session cache behaviour", () => {
  /*
   * These exercise the cache functions through a stubbed sessionStorage rather
   * than through `initRemoteConfig`, which needs a live Firebase app. The parts
   * worth testing are the decisions — write on success, read only when nothing
   * is activated, validate on read — not the SDK call.
   */

  it("round-trips values through sessionStorage-shaped storage", async () => {
    const { __remoteConfigCacheForTest } = await import("../src/remote-config");
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };

    const values = { ...REMOTE_CONFIG_DEFAULTS, claim_extraction_prompt_version: "v1.2" };
    __remoteConfigCacheForTest.write(values, fake);
    expect(__remoteConfigCacheForTest.read(fake)).toEqual(values);
  });

  it("rejects a cached value whose shape this build no longer accepts", async () => {
    /*
     * A cache written by an older deploy can carry a key this build dropped or a
     * type it changed. An unvalidated cache is a way for a previous release to
     * keep running inside a new one — and the symptom would be a knob that
     * silently does nothing, which reads as a Remote Config bug.
     */
    const { __remoteConfigCacheForTest } = await import("../src/remote-config");
    const fake = {
      getItem: () => JSON.stringify({ claim_extraction_prompt_version: 42 }),
      setItem: () => undefined,
    };
    expect(__remoteConfigCacheForTest.read(fake)).toBeNull();
  });

  it("returns null rather than throwing when storage is unavailable", async () => {
    // Private mode, disabled storage, quota. The app must run on defaults.
    const { __remoteConfigCacheForTest } = await import("../src/remote-config");
    const hostile = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(__remoteConfigCacheForTest.read(hostile)).toBeNull();
    expect(() => __remoteConfigCacheForTest.write(REMOTE_CONFIG_DEFAULTS, hostile)).not.toThrow();
  });

  it("survives malformed JSON", async () => {
    const { __remoteConfigCacheForTest } = await import("../src/remote-config");
    const fake = { getItem: () => "{not json", setItem: () => undefined };
    expect(__remoteConfigCacheForTest.read(fake)).toBeNull();
  });
});
