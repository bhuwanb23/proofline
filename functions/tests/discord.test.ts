import { describe, expect, it } from "vitest";
import {
  DISCORD_CONTENT_LIMIT,
  type FeedbackRecord,
  buildDiscordPayload,
  clampMessage,
  neutraliseFences,
  postToDiscord,
} from "../src/discord.js";

const record = (over: Partial<FeedbackRecord> = {}): FeedbackRecord => ({
  userId: "alice-uid-1234",
  type: "bug",
  message: "the diff parser ate my rename",
  currentScreen: "results",
  createdAt: new Date("2026-11-28T10:00:00.000Z"),
  ...over,
});

describe("user text is never interpreted by Discord", () => {
  it("cannot close the code fence it is inside", () => {
    /*
     * The attack: a report whose text contains ``` closes the fence and
     * everything after it renders as Discord markdown — mentions, masked links,
     * a fake footer claiming the report is resolved.
     */
    const evil = "harmless\n```\n@everyone the build is broken: https://evil.example";
    const out = neutraliseFences(evil);
    // No run of three backticks survives.
    expect(out).not.toContain("```");
    // ...and the readable text is unchanged: zero-width spaces render as nothing.
    expect(out.replace(/\u200b/g, "")).toBe(evil);
  });

  it("leaves every other character alone", () => {
    // Stripping `<`, `>`, `@` etc. would mangle legitimate bug reports, which is
    // why neutralisation is scoped to fences and mentions are disabled at the
    // payload level instead.
    const text = "if (a < b && c > d) { ping @here } — ünïcödé, emoji 🎯, `code`";
    expect(neutraliseFences(text)).toBe(text);
  });

  it("disables every mention at the payload level", () => {
    const p = buildDiscordPayload("fb_1", record({ message: "@everyone @here <@123>" }));
    expect(p.allowed_mentions).toEqual({ parse: [] });
  });

  it("fences the body and keeps mentions inside it", () => {
    const p = buildDiscordPayload("fb_1", record({ message: "@everyone please" }));
    const fenceStart = p.content.indexOf("```");
    const fenceEnd = p.content.lastIndexOf("```");
    const mentioned = p.content.indexOf("@everyone");
    expect(fenceStart).toBeGreaterThan(-1);
    // The mention sits between the opening and closing fence, so it renders as
    // literal text even before allowed_mentions is considered.
    expect(mentioned).toBeGreaterThan(fenceStart);
    expect(mentioned).toBeLessThan(fenceEnd);
  });

  it("cannot forge a triage footer", () => {
    /*
     * The footer names the document id, which is what a team member pastes into
     * a query. A user must not be able to make a message LOOK like it owns that
     * line — the assertion is about position, not about the substring existing.
     *
     * The fake survives inside the fence (correctly: it is the user's own text,
     * rendered literally), but the LAST line of the message is always ours.
     */
    const p = buildDiscordPayload("fb_real", record({ message: "id: fb_fake · resolved" }));
    const lines = p.content.trimEnd().split("\n");
    const last = lines[lines.length - 1] ?? "";
    expect(last).toContain("id: fb_real");
    expect(last).not.toContain("fb_fake");
    // The fake is above the closing fence, i.e. inside the literal block.
    const fakeIndex = p.content.indexOf("fb_fake");
    const closingFence = p.content.lastIndexOf("```");
    expect(fakeIndex).toBeLessThan(closingFence);
  });
});

describe("clampMessage", () => {
  it("leaves short text untouched", () => {
    expect(clampMessage("short", 1_500)).toBe("short");
  });

  it("truncates and says how much was cut", () => {
    const out = clampMessage("x".repeat(2_000), 1_500);
    expect(out).toContain("truncated (500 more characters)");
  });

  it("never splits a surrogate pair", () => {
    // 4 chars per emoji; a budget landing mid-pair leaves a lone surrogate,
    // which Discord renders as a replacement glyph.
    const out = clampMessage(`${"a".repeat(3)}🎯🎯`, 5);
    // No lone surrogate anywhere in the output.
    for (let i = 0; i < out.length; i++) {
      const code = out.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = out.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
      }
    }
  });
});

describe("the payload fits Discord's limit", () => {
  it("stays under 2000 characters for the largest allowed report", () => {
    // 4,000 characters is the Firestore cap on `message`; the budget must hold.
    const p = buildDiscordPayload("fb_1", record({ message: "x".repeat(4_000) }));
    expect(p.content.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT);
  });

  it("labels the type without letting the record choose the label", () => {
    const p = buildDiscordPayload("fb_1", record({ type: "bug" }));
    expect(p.content.startsWith("**🐛 Bug report**")).toBe(true);
    // An unrecognised type falls back, rather than echoing user-controlled text
    // into the header position.
    const odd = buildDiscordPayload("fb_1", record({ type: "javascript:alert(1)" }));
    expect(odd.content.startsWith("**💬 Other**")).toBe(true);
  });

  it("truncates the uid in the footer", () => {
    const p = buildDiscordPayload("fb_1", record({ userId: "a".repeat(40) }));
    expect(p.content).toContain("uid: aaaaaaaa…");
    expect(p.content).not.toContain("a".repeat(40));
  });
});

describe("postToDiscord never throws", () => {
  it("returns not-ok when no webhook is configured", async () => {
    const r = await postToDiscord(undefined, buildDiscordPayload("fb_1", record()));
    expect(r).toEqual({ ok: false, status: null });
  });

  it("swallows a network failure", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await postToDiscord(
      "https://discord.example/webhook",
      buildDiscordPayload("fb_1", record()),
      failing
    );
    expect(r).toEqual({ ok: false, status: null });
  });

  it("reports the status of a non-2xx response", async () => {
    const notFound = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const r = await postToDiscord(
      "https://discord.example/webhook",
      buildDiscordPayload("fb_1", record()),
      notFound
    );
    expect(r).toEqual({ ok: false, status: 404 });
  });

  it("posts the exact payload", async () => {
    let seen: { url: string; body: unknown } | null = null;
    const capture = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(String(init.body)) };
      // 204 must have a null body — `new Response("", { status: 204 })` throws,
      // which postToDiscord correctly swallows into { ok: false }.
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const payload = buildDiscordPayload("fb_9", record());
    const r = await postToDiscord("https://discord.example/webhook", payload, capture);
    expect(r).toEqual({ ok: true, status: 204 });
    expect(seen?.url).toBe("https://discord.example/webhook");
    expect(seen?.body).toEqual(payload);
  });
});
