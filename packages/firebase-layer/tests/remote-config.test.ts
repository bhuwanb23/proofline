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
      } else if (param.valueType === "JSON") {
        // A JSON parameter is a STRING in code and an OBJECT once parsed. The
        // drift that matters is the parsed value, not its byte formatting.
        expect(JSON.parse(param.defaultValue.value), key).toEqual(codeValue);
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
    /*
     * 4.4.5 — the threshold is now per claim type. The assertion that matters
     * is that every bucket is a probability; a value outside [0,1] makes the
     * comparison meaningless in a way that looks like a tuning problem.
     */
    for (const [claimType, value] of Object.entries(parsed.cloud_escalation_thresholds)) {
      expect(value, claimType).toBeGreaterThanOrEqual(0);
      expect(value, claimType).toBeLessThanOrEqual(1);
    }
    expect(parsed.cloud_escalation_thresholds.default).toBe(0.7);
    expect(parsed.cloud_escalation_thresholds.deployment).toBe(0.8);
    expect(parsed.max_diff_chars).toBeGreaterThan(0);
  });

  it("rejects a per-claim threshold outside the confidence range", () => {
    const result = RemoteConfigValuesSchema.safeParse({
      ...REMOTE_CONFIG_DEFAULTS,
      cloud_escalation_thresholds: {
        ...REMOTE_CONFIG_DEFAULTS.cloud_escalation_thresholds,
        deployment: 1.4,
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects a per-claim threshold that is NaN", () => {
    // The same failure the scalar guard was written for: NaN compares false
    // against everything, so escalation never fires and nothing is logged.
    const result = RemoteConfigValuesSchema.safeParse({
      ...REMOTE_CONFIG_DEFAULTS,
      cloud_escalation_thresholds: { default: Number.NaN },
    });
    expect(result.success).toBe(false);
  });

  it("rejects an EMPTY thresholds object rather than treating it as 'never escalate'", () => {
    const result = RemoteConfigValuesSchema.safeParse({
      ...REMOTE_CONFIG_DEFAULTS,
      cloud_escalation_thresholds: {},
    });
    expect(result.success).toBe(false);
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

/* ------------------------------------------------------------------ */
/* 4.4.5 — the escalation threshold migration                          */
/* ------------------------------------------------------------------ */

describe("escalation thresholds: two keys, one precedence order", () => {
  const templateNow = JSON.parse(readFileSync(templatePath, "utf8")) as Template;

  it("deploys the new key as a type that can hold a JSON object", () => {
    /*
     * The whole migration hinges on this. If `cloud_escalation_thresholds` is
     * declared NUMBER, the object either fails to deploy or arrives as a
     * string that `getNumber` reads as 0 — escalation silently stops.
     */
    const param = templateNow.parameters.cloud_escalation_thresholds;
    expect(param).toBeDefined();
    expect(param!.valueType).toBe("JSON");
    expect(() => JSON.parse(param!.defaultValue.value)).not.toThrow();
  });

  it("leaves the deprecated key exactly as it was", () => {
    // Cached clients still read this. Changing its value or type would change
    // behaviour for builds that have already shipped.
    const param = templateNow.parameters.cloud_escalation_min_confidence;
    expect(param!.valueType).toBe("NUMBER");
    expect(param!.defaultValue.value).toBe("0.7");
    expect(param!.description).toMatch(/DEPRECATED/);
  });

  it("ships the same numbers in both keys, so precedence cannot change behaviour", () => {
    // If the two disagreed, a client that fell back to the legacy key would
    // escalate differently from one that read the new key — a difference that
    // would only appear on devices with a stale cache.
    const legacy = Number(
      templateNow.parameters.cloud_escalation_min_confidence.defaultValue.value
    );
    const modern = JSON.parse(
      templateNow.parameters.cloud_escalation_thresholds.defaultValue.value
    ) as Record<string, number>;
    for (const [claimType, value] of Object.entries(modern)) {
      if (claimType === "default") {
        expect(value, "new key's default must match the legacy scalar").toBe(legacy);
      }
    }
  });
});

describe("readEscalationThresholds — key precedence", () => {
  /*
   * A fake Remote Config whose `getString` is driven by a plain map. The real
   * SDK is not involved: the logic under test is the precedence order and the
   * parsing, not the fetch.
   */
  const fakeRc = (values: Record<string, string>) => (key: string) => values[key] ?? "";

  const load = async () => (await import("../src/remote-config")).resolveEscalationThresholds;

  const NEW_KEY = "cloud_escalation_thresholds";
  const LEGACY_KEY = "cloud_escalation_min_confidence";

  it("prefers the new JSON key when both are present", async () => {
    const read = await load();
    const t = read(
      fakeRc({
        [NEW_KEY]: '{"default":0.6,"deployment":0.9}',
        [LEGACY_KEY]: "0.7",
      })
    );
    expect(t.default).toBe(0.6);
    expect(t.deployment).toBe(0.9);
  });

  it("falls back to the legacy scalar when only it is present", async () => {
    // The realistic state during rollout: the new key has not been published.
    const read = await load();
    const t = read(fakeRc({ [LEGACY_KEY]: "0.7" }));
    expect(t.default).toBe(0.7);
    // Every claim type inherits it — exactly the pre-4.4 behaviour.
    expect(t.deployment).toBe(0.7);
    expect(t.test_result).toBe(0.7);
  });

  it("falls back to compiled defaults when neither key is present", async () => {
    const read = await load();
    expect(read(fakeRc({}))).toEqual({
      default: 0.7,
      completion: 0.65,
      test_result: 0.5,
      review_status: 0.75,
      deployment: 0.8,
      other: 0.7,
    });
  });

  it("ignores a malformed new key and uses the legacy one", async () => {
    const read = await load();
    const t = read(fakeRc({ [NEW_KEY]: "{not json", [LEGACY_KEY]: "0.55" }));
    expect(t.default).toBe(0.55);
  });

  it("NEVER returns 0 by accident — the failure that silently disables escalation", async () => {
    /*
     * If a JSON string is ever read with a number getter, or a key arrives
     * empty, the result must not be a threshold of 0: `confidence < 0` is
     * false forever, nothing escalates, and nothing reports an error.
     */
    const read = await load();
    for (const config of [
      {},
      { [NEW_KEY]: "" },
      { [NEW_KEY]: "null" },
      { [NEW_KEY]: "[0.7]" },
      { [NEW_KEY]: "0.7" }, // a bare number on the NEW key still works
      { [LEGACY_KEY]: "garbage" },
    ]) {
      const t = read(fakeRc(config as Record<string, string>));
      expect(t.default, JSON.stringify(config)).toBeGreaterThan(0);
    }
  });

  it("accepts the object form on the LEGACY key too", async () => {
    /*
     * This costs nothing and buys the option of migrating the old key in place
     * later, if Firebase ever makes a valueType change safe. Until then the
     * template keeps it NUMBER-typed and this branch is unused in production.
     */
    const read = await load();
    const t = read(fakeRc({ [LEGACY_KEY]: '{"default":0.65}' }));
    expect(t.default).toBe(0.65);
  });
});
