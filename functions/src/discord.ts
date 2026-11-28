/**
 * The Discord webhook for `feedback/` reports (spec 3.3.1).
 *
 * ── THE SECURITY QUESTION, WHICH IS THE WHOLE FILE ─────────────────────────
 *
 * `message` is whatever a user typed into a textarea. It is interpolated into a
 * Discord message that a team member will read. That is two separate problems
 * and they need separate answers:
 *
 * 1. STORED XSS AIMED AT THE TEAM. If the webhook payload lets user text become
 *    Discord markup, a report can contain `@everyone`, a masked link to a
 *    phishing page, or a code block that closes early and reopens as something
 *    else. Discord does not execute script, so this is not XSS in the browser
 *    sense — but "#feedback renders attacker-controlled links and pings" is the
 *    same failure wearing different clothes, and the team reading it is the
 *    highest-privilege audience the product has.
 *
 * 2. WORKFLOW INJECTION. A message containing the literal text of our own
 *    triage lines ("Status: RESOLVED") can be used to make a report look
 *    already-handled, or a quote block can swallow the footer that says which
 *    document id this came from.
 *
 * The answer to both is the same and it is NOT "strip the bad characters",
 * because that mangles legitimate reports and always misses something:
 *
 *   **The user's text is fenced inside a code block and never interpreted.**
 *
 * Inside a fence, Discord renders no mentions, no links, no markdown. The only
 * way out is a closing fence, so every run of three backticks in the input is
 * broken. Everything else is left exactly as typed, because a bug report that
 * has had its `<` characters removed is a worse bug report.
 *
 * What is NOT escaped but ARE neutralised:
 *   - mention strings (`@everyone`, `@here`, role and user mentions) are
 *     disabled at the payload level with `allowed_mentions: { parse: [] }`,
 *     which is Discord's own mechanism and does not touch the text;
 *   - long messages are truncated with an explicit marker, not silently.
 */

/** Discord's hard limit for `content`. */
export const DISCORD_CONTENT_LIMIT = 2_000;

/** Leaves room for the header and the metadata footer inside the limit. */
export const DISCORD_MESSAGE_BUDGET = 1_500;

export interface FeedbackRecord {
  userId: string;
  type: string;
  message: string;
  currentScreen: string;
  teamId?: string;
  createdAt?: { toDate?: () => Date } | Date | null;
}

/**
 * Neutralises fence escapes without touching anything else.
 *
 * `\u200b` (zero-width space) between the backticks: it renders as nothing, so
 * the text a human reads is unchanged, but Discord no longer sees a fence
 * delimiter. Replacing the characters instead would be visible — a report that
 * used markdown samples would arrive corrupted.
 */
export function neutraliseFences(text: string): string {
  return text.replace(/```/g, "`\u200b`\u200b`");
}

/** Truncates on the byte-safe side of an emoji, and says that it did. */
export function clampMessage(text: string, budget = DISCORD_MESSAGE_BUDGET): string {
  if (text.length <= budget) return text;
  const cut = text.slice(0, budget);
  // Do not split a surrogate pair — a half emoji renders as a replacement glyph.
  const safe = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return `${safe}\n… truncated (${text.length - safe.length} more characters)`;
}

const TYPE_LABEL: Record<string, string> = {
  bug: "🐛 Bug report",
  feature_request: "✨ Feature request",
  verdict_accuracy: "🎯 Verdict accuracy",
  other: "💬 Other",
};

/** Emoji in the header only — the user's text never contributes a label. */
export function typeLabel(type: string): string {
  return TYPE_LABEL[type] ?? "💬 Other";
}

function formatWhen(createdAt: FeedbackRecord["createdAt"]): string {
  if (!createdAt) return "unknown time";
  const date = createdAt instanceof Date ? createdAt : createdAt.toDate?.();
  return date ? date.toISOString() : "unknown time";
}

/**
 * Builds the webhook payload. Pure: same record in, same payload out.
 *
 * Exported and unit-tested precisely because it is the boundary where user text
 * becomes something a human reads under the product's name.
 */
export function buildDiscordPayload(
  feedbackId: string,
  record: FeedbackRecord
): { content: string; allowed_mentions: { parse: string[] }; username: string } {
  const body = clampMessage(neutraliseFences(record.message));
  const footer = [
    `id: ${feedbackId}`,
    record.teamId ? `team: ${record.teamId}` : null,
    `screen: ${record.currentScreen}`,
    `uid: ${record.userId.slice(0, 8)}…`,
    formatWhen(record.createdAt),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  const content = [`**${typeLabel(record.type)}**`, "```", body, "```", `||${footer}||`].join("\n");

  return {
    content,
    /*
     * Discord's own mechanism, and the reason no mention string needs to be
     * stripped from the text: `parse: []` means nothing in `content` can
     * mention anyone, whatever it contains.
     */
    allowed_mentions: { parse: [] },
    username: "Proofline feedback",
  };
}

/**
 * Posts the payload. Never throws.
 *
 * A feedback channel that can take down a Cloud Function is a feedback channel
 * that loses reports. A webhook failure is logged with the report id so the
 * Firestore record is still the source of truth and nothing is lost.
 */
export async function postToDiscord(
  webhookUrl: string | undefined,
  payload: { content: string; allowed_mentions: { parse: string[] }; username: string },
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; status: number | null }> {
  if (!webhookUrl) {
    return { ok: false, status: null };
  }
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: null };
  }
}
