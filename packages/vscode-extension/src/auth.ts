/**
 * 4.3.3 — the one-time-code sign-in flow.
 *
 * ── WHY A CODE AND NOT AN OAUTH REDIRECT ──────────────────────────────────
 *
 * A VS Code extension could run a full OAuth loopback redirect. It is also how
 * you end up embedding a client secret in a distributable binary, where anyone
 * can extract it — extension packages are ZIPs.
 *
 * The code flow avoids that entirely:
 *
 *   1. Extension opens  https://proofline.web.app/auth/vscode?state=<random>
 *   2. Browser signs in with the normal Firebase Auth flow (Google, etc.)
 *   3. The web app mints a short-lived, single-use code bound to the uid
 *   4. User pastes the code into the extension
 *   5. Extension exchanges code → Firebase custom token → signInWithCustomToken
 *
 * The extension holds no secret. The exchange happens on a Cloud Function that
 * verifies the code, so a stolen code is worth one minute and one use.
 *
 * ── THE `state` PARAMETER IS NOT DECORATION ───────────────────────────────
 *
 * The browser and the extension share no session. `state` is how the code gets
 * bound to the extension instance that started the flow, rather than to
 * whichever window happened to be open. Without it, a user with two VS Code
 * windows can paste a code generated for window A into window B and — because
 * the code is valid and the user is the same person — it works, which sounds
 * harmless until the token lands in the wrong window's SecretStorage during a
 * screen share.
 */

/** How long a minted code stays valid. */
export const CODE_TTL_SECONDS = 120;

/** How long the extension waits before telling the user the code expired. */
export const CODE_TTL_HINT = "The code expires after two minutes. If it has, click Sign in again.";

/**
 * The code format.
 *
 * Crockford base32 without I, L, O, U — the characters people mistype when
 * reading a code off one screen and typing it into another. Grouped 4-4 for the
 * same reason: a 8-character run is one transposition away from a support
 * ticket.
 */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRTVWXYZ";

export type CodeValidation =
  | { ok: true; normalized: string }
  | { ok: false; reason: "empty" | "wrong_length" | "bad_character" };

/**
 * Validates and normalises a pasted code.
 *
 * Normalisation is generous on purpose — lowercase, spaces, and dashes are all
 * accepted, because those are typing artefacts, not errors. What is NOT
 * accepted is a character outside the alphabet: silently mapping `O` → `0`
 * would be a guess, and a wrong guess at this step signs the user into nothing
 * and shows "invalid code", which reads as a bug.
 */
export function validateCode(raw: string): CodeValidation {
  const stripped = raw.replace(/[\s-]/g, "").toUpperCase();
  if (stripped.length === 0) return { ok: false, reason: "empty" };
  if (stripped.length !== 8) return { ok: false, reason: "wrong_length" };

  for (const ch of stripped) {
    if (!CODE_ALPHABET.includes(ch)) return { ok: false, reason: "bad_character" };
  }
  return { ok: true, normalized: `${stripped.slice(0, 4)}-${stripped.slice(4)}` };
}

/** Generates a code in the same alphabet, for the web side of the flow. */
export function generateCode(random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < 8; i++) {
    /*
     * `random()` is injected for testability; the modulo bias this introduces
     * is irrelevant at 8 characters of a 30-symbol alphabet (an attacker has
     * 120 seconds and a single-use code, not a crib).
     */
    out += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * The message for each failure.
 *
 * `wrong_length` and `bad_character` get DIFFERENT messages, because they mean
 * different things about where the user is. "Check the code" for a
 * wrong-length entry sends them looking for a typo that isn't there — they may
 * have copied half of it.
 */
export const CODE_ERRORS: Record<Exclude<CodeValidation, { ok: true }>["reason"], string> = {
  empty: "Enter the code shown in your browser.",
  wrong_length: "That code is the wrong length — codes are 8 characters.",
  bad_character: "That code contains a character Proofline codes never use.",
};
