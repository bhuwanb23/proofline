import { describe, expect, it } from "vitest";
import { CODE_ERRORS, CODE_TTL_SECONDS, generateCode, validateCode } from "../src/auth.js";

describe("validateCode", () => {
  it("accepts a code with the group separator", () => {
    const r = validateCode("7K2M-9XQF");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.normalized).toBe("7K2M-9XQF");
  });

  it("accepts the code without its separator, lowercased", () => {
    const r = validateCode("7k2m9xqf");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.normalized).toBe("7K2M-9XQF");
  });

  it("tolerates spaces and stray dashes as typing artefacts", () => {
    const r = validateCode(" 7k2m 9xqf ");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.normalized).toBe("7K2M-9XQF");
  });

  it("REJECTS O and I rather than guessing 0 and 1", () => {
    // Guessing would sign the user into nothing and show "invalid code",
    // which reads as a product bug rather than a typo.
    for (const bad of ["OOOO-1111", "IIII-2222", "LLLL-3333", "UUUU-4444"]) {
      const r = validateCode(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("bad_character");
    }
  });

  it("reports wrong length separately from bad characters", () => {
    const r = validateCode("7K2M");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("wrong_length");
  });

  it("reports empty separately", () => {
    for (const e of ["", "   ", "-"]) {
      const r = validateCode(e);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("empty");
    }
  });

  it("has a distinct message per failure reason", () => {
    const messages = new Set(Object.values(CODE_ERRORS));
    expect(messages.size).toBe(3);
  });
});

describe("generateCode", () => {
  it("produces the same grouped shape validateCode accepts", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode();
      const v = validateCode(code);
      expect(v.ok).toBe(true);
      if (v.ok) expect(v.normalized).toBe(code);
    }
  });

  it("never emits a confusable character across many draws", () => {
    for (let i = 0; i < 2000; i++) {
      const code = generateCode();
      expect(code).not.toMatch(/[ILOU]/);
    }
  });

  it("uses the injected randomness — so a test can pin a code", () => {
    let i = 0;
    const seq = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
    // At 0.0-0.7 through a 30-symbol alphabet: 0369-CFJN.
    expect(generateCode(() => seq[i++ % seq.length]!)).toBe("0369-CFJN");
  });

  it("is deterministic for a fixed sequence, so a re-run reproduces", () => {
    const make = () => {
      let i = 0;
      const seq = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];
      return generateCode(() => seq[i++ % seq.length]!);
    };
    expect(make()).toBe(make());
  });
});

describe("CODE_TTL_SECONDS", () => {
  it("is short enough that a leaked code is not worth much", () => {
    expect(CODE_TTL_SECONDS).toBeLessThanOrEqual(300);
  });

  it("is long enough that a person can complete the round trip", () => {
    expect(CODE_TTL_SECONDS).toBeGreaterThanOrEqual(60);
  });
});
