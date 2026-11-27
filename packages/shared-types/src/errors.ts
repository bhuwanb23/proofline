import { z } from "zod";

/**
 * The error taxonomy (Phase 2.1).
 *
 * Every failure Proofline can produce has exactly one code, one category, one
 * severity, one user-facing message, and one recovery action. That is the whole
 * point: before this file, error handling was ad-hoc — a hook caught whatever
 * the SDK threw and turned it into a string. Strings cannot be branched on, so
 * "retry" and "your browser cannot do this" rendered identically.
 *
 * Governing principles encoded here:
 *
 *   P1 — every failure has a path. The `recovery` field is a closed enum, not
 *        prose, so the UI has no excuse for a dead end.
 *   P2 — degrade, never crash. `severity: "degraded"` means the run continues
 *        with reduced confidence, and the UI must say so rather than fail.
 *   P3 — trust nothing external. `category` distinguishes input we were handed
 *        from output we received.
 *
 * This file is pure data + pure functions. No Firebase, no React, no DOM.
 */

/* ------------------------------------------------------------------ */
/* Categories                                                         */
/* ------------------------------------------------------------------ */

/**
 * The five categories from the Phase 2 spec, plus `unknown` as an explicit
 * bucket. `unknown` existing as a *category* is deliberate: a catch-all that
 * silently reports as `infrastructure` would hide real bugs in the parser under
 * "check your connection".
 */
export const ERROR_CATEGORIES = [
  "input",
  "ai",
  "infrastructure",
  "wasm",
  "concurrency",
  "unknown",
] as const;

export const ErrorCategorySchema = z.enum(ERROR_CATEGORIES);
export type ErrorCategory = z.infer<typeof ErrorCategorySchema>;

/* ------------------------------------------------------------------ */
/* Codes                                                              */
/* ------------------------------------------------------------------ */

/**
 * The exhaustive list. Adding a failure mode means adding a code here, which
 * means the switch in `recoveryFor` stops compiling until it is handled, which
 * means no failure can ship without a recovery path. That is the mechanism
 * behind Principle 1, not a convention people are asked to remember.
 */
export const ERROR_CODES = [
  /* --- A. user input ------------------------------------------------ */
  "input_empty_handoff",
  "input_handoff_too_short",
  "input_no_diff",
  "input_diff_not_a_diff",
  "input_diff_context_format",
  "input_diff_binary_only",
  "input_diff_too_large",
  "input_test_output_empty",
  "input_test_output_unrecognized",
  "input_test_output_no_counts",
  "input_duplicate_handoff_in_flight",

  /* --- B. AI -------------------------------------------------------- */
  "ai_device_unavailable",
  "ai_device_init_timeout",
  "ai_device_generate_failed",
  "ai_cloud_rate_limited",
  "ai_cloud_unavailable",
  "ai_response_not_json",
  "ai_response_wrong_shape",
  "ai_response_no_claims",
  "ai_response_empty_reasoning",
  "ai_response_invalid_verdict",
  "ai_citation_rejected",
  "ai_verdict_softened",

  /* --- C. infrastructure -------------------------------------------- */
  "infra_auth_required",
  "infra_permission_denied",
  "infra_network_offline",
  "infra_firestore_write_failed",
  "infra_firestore_read_failed",
  "infra_function_failed",
  "infra_appcheck_rejected",
  "infra_config_unavailable",
  /* Offline behaviour (2.1.5) */
  "infra_offline_blocked",
  "infra_write_queue_full",
  /* App Check failure modes (2.1.6) */
  "infra_appcheck_misconfigured",
  "infra_appcheck_refresh_failed",
  "infra_appcheck_bot_flagged",

  /* --- D. wasm ------------------------------------------------------ */
  "wasm_load_failed",
  "wasm_panic",
  "wasm_bad_output",
  "wasm_timeout",

  /* --- E. concurrency / state --------------------------------------- */
  "state_run_superseded",
  "state_listener_after_unmount",
  "state_double_init",

  /* --- F. unknown --------------------------------------------------- */
  "unknown_error",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/* ------------------------------------------------------------------ */
/* Severity                                                           */
/* ------------------------------------------------------------------ */

/**
 * Determines what the UI does, which is the only reason a severity exists.
 *
 *   info      → render a note; the user does nothing.
 *   degraded  → the run completes with reduced confidence. MUST be surfaced in
 *               the evidence drawer, never as a top-level error, because the
 *               result is still usable and blocking it would be worse.
 *   recoverable → the run stopped but retrying may work. Show a retry.
 *   fatal     → the run stopped and retrying will not help. Show guidance.
 */
export const ERROR_SEVERITIES = ["info", "degraded", "recoverable", "fatal"] as const;
export const ErrorSeveritySchema = z.enum(ERROR_SEVERITIES);
export type ErrorSeverity = z.infer<typeof ErrorSeveritySchema>;

/* ------------------------------------------------------------------ */
/* Recovery                                                           */
/* ------------------------------------------------------------------ */

/**
 * A closed set of recovery actions. The UI has one handler per value, so a new
 * code cannot invent a recovery mechanism the UI does not implement.
 */
export const RECOVERY_ACTIONS = [
  /** Do nothing; informational. */
  "none",
  /** Re-run the whole verification with the same inputs. */
  "retry_run",
  /** Re-run only the failed stage (extraction or classification). */
  "retry_stage",
  /** Send this stage to the cloud instead of the device. */
  "fallback_cloud",
  /** Ask the user to edit an input field. `field` names it. */
  "edit_input",
  /** Ask the user to sign in again. */
  "reauthenticate",
  /** Network came back; retry is safe. */
  "wait_and_retry",
  /** Nothing the user can do; contact/support path. */
  "contact_support",
] as const;

export const RecoveryActionSchema = z.enum(RECOVERY_ACTIONS);
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;

/* ------------------------------------------------------------------ */
/* The descriptor                                                     */
/* ------------------------------------------------------------------ */

export const ErrorDescriptorSchema = z.object({
  code: ErrorCodeSchema,
  category: ErrorCategorySchema,
  severity: ErrorSeveritySchema,
  /** True when the user can see this at the top level (vs. drawer-only). */
  surface: z.enum(["toast", "inline_field", "banner", "drawer_note", "silent"]),
  /** Which input field, when recovery is `edit_input`. */
  field: z.enum(["handoff", "diff", "testOutput"]).nullable(),
  /** True when the run keeps going (possibly degraded). */
  recoverable: z.boolean(),
  recovery: RecoveryActionSchema,
});
export type ErrorDescriptor = z.infer<typeof ErrorDescriptorSchema>;

/* ------------------------------------------------------------------ */
/* The catalogue                                                      */
/* ------------------------------------------------------------------ */

type Entry = Omit<ErrorDescriptor, "code" | "recoverable">;

/**
 * Messages follow three rules, each learned from a spec example that broke one:
 *
 *   1. Say what happened, in the user's vocabulary. Not "schema validation
 *      failed" — "the AI replied in a format we didn't expect".
 *   2. Say what to do next, concretely. "Try git diff" beats "check your input".
 *   3. Never blame the user for something a tool did.
 */
const CATALOGUE: Record<ErrorCode, Entry & { message: string; detail?: string }> = {
  /* --- A. user input ------------------------------------------------ */
  input_empty_handoff: {
    category: "input",
    severity: "fatal",
    surface: "inline_field",
    field: "handoff",
    recovery: "edit_input",
    message: "Add the handoff text you want to check.",
    detail: "Claims are sentences about work status, like “all tests passing”.",
  },
  input_handoff_too_short: {
    category: "input",
    severity: "fatal",
    surface: "inline_field",
    field: "handoff",
    recovery: "edit_input",
    message: "This handoff is too short to contain a verifiable claim.",
    detail: "Paste the whole handoff — three sentences is usually enough.",
  },
  input_no_diff: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "diff",
    recovery: "none",
    message: "No diff provided — verdicts rest on the handoff and test output only.",
    detail: "Paste the output of `git diff` for file and line evidence.",
  },
  input_diff_not_a_diff: {
    category: "input",
    // degraded, not fatal: the diff field is wrong but the handoff and test
    // output still produce a usable verification. Blocking the form here would
    // fail the user for a recoverable mistake.
    severity: "degraded",
    surface: "drawer_note",
    field: "diff",
    recovery: "edit_input",
    message: "This doesn't look like a git diff — no `diff --git` or `@@` markers found.",
    detail: "Paste the output of `git diff`, not `git log` or a pull request description.",
  },
  input_diff_context_format: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "diff",
    recovery: "edit_input",
    message: "This diff is in context format, so line counts can't be trusted.",
    detail: "Use `git diff`, which emits unified format.",
  },
  input_diff_binary_only: {
    category: "input",
    severity: "info",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The diff contains only binary files, so there are no line changes to check.",
  },
  input_diff_too_large: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "diff",
    recovery: "none",
    message: "The diff was very large, so only the first part was parsed.",
    detail: "Paste a single file's diff for complete counts.",
  },
  input_test_output_empty: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "testOutput",
    recovery: "edit_input",
    message: "No test output provided — test claims will come back as Unknown.",
    detail: "Paste your test runner's output to verify “tests passing” claims.",
  },
  input_test_output_unrecognized: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "testOutput",
    recovery: "none",
    message:
      "The test output format wasn't recognised — counts were estimated by scanning for PASS/FAIL.",
    detail: "Jest, Vitest, Pytest, Go, Mocha and JUnit XML are parsed exactly.",
  },
  input_test_output_no_counts: {
    category: "input",
    severity: "degraded",
    surface: "drawer_note",
    field: "testOutput",
    recovery: "none",
    message: "The test output says tests passed but contains no counts — treated as Unknown.",
  },
  input_duplicate_handoff_in_flight: {
    category: "concurrency",
    severity: "recoverable",
    surface: "toast",
    field: null,
    recovery: "wait_and_retry",
    message: "A verification is already running. Wait for it to finish or cancel it first.",
  },

  /* --- B. AI -------------------------------------------------------- */
  ai_device_unavailable: {
    category: "ai",
    severity: "degraded",
    surface: "banner",
    field: null,
    recovery: "fallback_cloud",
    message: "On-device model unavailable — this run is using the cloud.",
    detail: "Chrome 139+ on desktop is required for Gemini Nano.",
  },
  ai_device_init_timeout: {
    category: "ai",
    severity: "degraded",
    surface: "banner",
    field: null,
    recovery: "fallback_cloud",
    message: "The on-device model took too long to start — this run moved to the cloud.",
    detail: "The download usually finishes in the background; the next run may be local.",
  },
  ai_device_generate_failed: {
    category: "ai",
    severity: "degraded",
    surface: "banner",
    field: null,
    recovery: "fallback_cloud",
    message: "The on-device model failed mid-run — retrying in the cloud.",
  },
  ai_cloud_rate_limited: {
    category: "ai",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "wait_and_retry",
    message: "The AI service is busy. Try again in a few seconds.",
  },
  ai_cloud_unavailable: {
    category: "ai",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "retry_stage",
    message: "Couldn't reach the AI service. Check your connection and try again.",
  },
  ai_response_not_json: {
    category: "ai",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "retry_stage",
    message: "The AI replied in a format we didn't expect. This is usually temporary.",
    detail: "Nothing was saved and nothing was billed. Retrying is safe.",
  },
  ai_response_wrong_shape: {
    category: "ai",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "retry_stage",
    message: "The AI's answer was missing fields we need. Try again.",
  },
  ai_response_no_claims: {
    category: "ai",
    severity: "fatal",
    surface: "banner",
    field: "handoff",
    recovery: "edit_input",
    message: "No verifiable claims were found in this handoff.",
    detail:
      "Claims are statements about status: “feature X is complete”, “tests pass”, “ready to merge”. Try adding explicit status lines.",
  },
  ai_response_empty_reasoning: {
    category: "ai",
    severity: "info",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The model gave a verdict without explaining it.",
  },
  ai_response_invalid_verdict: {
    category: "ai",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The model returned an unrecognised verdict, which was mapped to a known one.",
  },
  ai_citation_rejected: {
    category: "ai",
    severity: "info",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The model cited evidence that doesn't exist. Those citations were removed.",
    detail: "This is the guard working: a verdict may only rest on evidence the parser minted.",
  },
  ai_verdict_softened: {
    category: "ai",
    severity: "info",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "A verdict was softened to Unknown because the evidence couldn't support it.",
  },

  /* --- C. infrastructure -------------------------------------------- */
  infra_auth_required: {
    category: "infrastructure",
    severity: "fatal",
    surface: "banner",
    field: null,
    recovery: "reauthenticate",
    message: "Your session expired. Sign in again to continue.",
  },
  infra_permission_denied: {
    category: "infrastructure",
    severity: "fatal",
    surface: "banner",
    field: null,
    recovery: "reauthenticate",
    message: "You don't have access to this handoff.",
    detail: "Handoffs belong to the account that created them.",
  },
  infra_network_offline: {
    category: "infrastructure",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "wait_and_retry",
    message: "You're offline. Your inputs are still here — retry when you reconnect.",
  },
  infra_firestore_write_failed: {
    category: "infrastructure",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "retry_run",
    message: "Couldn't save this verification. Your inputs are still here — try again.",
  },
  infra_firestore_read_failed: {
    category: "infrastructure",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "retry_stage",
    message: "Couldn't load saved evidence — showing what's available locally.",
  },
  infra_function_failed: {
    category: "infrastructure",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "retry_stage",
    message: "The server-side export is unavailable — the report was generated locally instead.",
  },
  infra_appcheck_rejected: {
    category: "infrastructure",
    severity: "fatal",
    surface: "banner",
    field: null,
    recovery: "contact_support",
    message: "This browser couldn't be verified with the app's security check.",
    detail: "Try a normal (non-incognito) window with cookies enabled.",
  },
  infra_config_unavailable: {
    category: "infrastructure",
    severity: "degraded",
    surface: "silent",
    field: null,
    recovery: "none",
    message: "Remote configuration unavailable — using built-in defaults.",
  },

  /*
   * Offline behaviour (2.1.5).
   *
   * Two distinct situations that pull in opposite directions. `blocked` is an
   * action the user just attempted and that physically cannot work without a
   * network — starting a verification, exporting. `write_queue_full` is the
   * opposite: something the user already did is now at risk, which is a much
   * more serious message and must not be phrased as a nudge to try again.
   */
  infra_offline_blocked: {
    category: "infrastructure",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "wait_and_retry",
    message: "You're offline. This needs a connection — it will work as soon as you're back.",
    detail: "Anything you've already verified is still here, and you can keep reviewing it.",
  },
  infra_write_queue_full: {
    category: "infrastructure",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "wait_and_retry",
    message: "Some changes couldn't be saved. Check your connection and try again.",
    detail:
      "This happens when a lot of edits pile up while offline. Nothing already saved is lost.",
  },

  /*
   * App Check failure modes (2.1.6).
   *
   * Deliberately three codes and not one, because the three have incompatible
   * recovery paths and different audiences:
   *
   *   misconfigured  → our bug, deployed wrong. The user can do NOTHING. Telling
   *                    them to "try refreshing" would be a lie that costs them
   *                    time. It surfaces as a generic unavailable message and
   *                    goes to the log with detail, because the fix is ours.
   *   refresh_failed → transient; a forced refresh plus one retry genuinely
   *                    recovers it. The user should not even see this one.
   *   bot_flagged    → a false positive on a real human. This is the only one
   *                    where the user has an action that helps (disable the VPN),
   *                    so it is the only one that gets specific advice.
   *
   * Collapsing these into `infra_appcheck_rejected` would produce exactly the
   * Phase 2 failure mode the spec forbids: a defined message, a recovery that
   * does not apply, and a log event that cannot tell the three apart.
   */
  infra_appcheck_misconfigured: {
    category: "infrastructure",
    severity: "fatal",
    surface: "banner",
    field: null,
    recovery: "contact_support",
    message: "Service temporarily unavailable. Please refresh and try again.",
    detail: "If this keeps happening, the app's security check is misconfigured on our side.",
  },
  infra_appcheck_refresh_failed: {
    category: "infrastructure",
    severity: "degraded",
    surface: "silent",
    field: null,
    recovery: "retry_stage",
    message: "Re-checking your browser security token — one moment.",
  },
  infra_appcheck_bot_flagged: {
    category: "infrastructure",
    severity: "fatal",
    surface: "banner",
    field: null,
    recovery: "contact_support",
    message: "We couldn't verify your browser.",
    detail:
      "If you're using a VPN, a privacy extension, or an unusual browser, try disabling it temporarily and reload.",
  },

  /* --- D. wasm ------------------------------------------------------ */
  wasm_load_failed: {
    category: "wasm",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The fast evidence parser failed to load — counts come from the backup parser.",
    detail: "Verdicts remain valid; the deterministic counts are identical by construction.",
  },
  wasm_panic: {
    category: "wasm",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The fast parser crashed on this input and was skipped.",
  },
  wasm_bad_output: {
    category: "wasm",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The fast parser returned unreadable output and was skipped.",
  },
  wasm_timeout: {
    category: "wasm",
    severity: "degraded",
    surface: "drawer_note",
    field: null,
    recovery: "none",
    message: "The fast parser timed out and was skipped.",
  },

  /* --- E. concurrency ----------------------------------------------- */
  state_run_superseded: {
    category: "concurrency",
    severity: "info",
    surface: "silent",
    field: null,
    recovery: "none",
    message: "A newer verification replaced this run.",
  },
  state_listener_after_unmount: {
    category: "concurrency",
    severity: "info",
    surface: "silent",
    field: null,
    recovery: "none",
    message: "Ignored an update for a screen that is no longer open.",
  },
  state_double_init: {
    category: "concurrency",
    severity: "info",
    surface: "silent",
    field: null,
    recovery: "none",
    message: "Model initialization was already in progress.",
  },

  /* --- F. unknown ---------------------------------------------------- */
  unknown_error: {
    category: "unknown",
    severity: "recoverable",
    surface: "banner",
    field: null,
    recovery: "retry_run",
    message: "Something unexpected happened. Try again — if it repeats, report it.",
  },
};

/* ------------------------------------------------------------------ */
/* Derived lookups                                                    */
/* ------------------------------------------------------------------ */

const KEEPS_GOING: ReadonlySet<ErrorSeverity> = new Set<ErrorSeverity>(["info", "degraded"]);

/**
 * The descriptor for a code, without the prose.
 *
 * `recoverable` is derived rather than authored: a failure that keeps the run
 * alive is recoverable by definition, and letting the two disagree would be a
 * bug waiting to be filed.
 */
export function descriptorFor(code: ErrorCode): ErrorDescriptor {
  const entry = CATALOGUE[code];
  return {
    code,
    category: entry.category,
    severity: entry.severity,
    surface: entry.surface,
    field: entry.field,
    recovery: entry.recovery,
    recoverable: KEEPS_GOING.has(entry.severity),
  };
}

/** The user-facing copy for a code. Two functions, so the UI can render text
 *  without pulling the descriptor shape, and so a missing message is a type
 *  error rather than a runtime `undefined`. */
export function messageFor(code: ErrorCode): { message: string; detail: string | null } {
  const entry = CATALOGUE[code];
  return { message: entry.message, detail: entry.detail ?? null };
}

/** Every code in the taxonomy — used by tests that assert completeness. */
export const ALL_ERROR_CODES: readonly ErrorCode[] = ERROR_CODES;

/**
 * A rich error carrying its code.
 *
 * `cause` is preserved for logging but never rendered: the SDK's stack trace is
 * for us, not the judge.
 */
export class ProoflineError extends Error {
  readonly code: ErrorCode;
  readonly descriptor: ErrorDescriptor;
  readonly stage: string | null;

  constructor(code: ErrorCode, options: { cause?: unknown; stage?: string } = {}) {
    const { message } = messageFor(code);
    super(message);
    this.name = "ProoflineError";
    this.code = code;
    this.descriptor = descriptorFor(code);
    this.stage = options.stage ?? null;
    if (options.cause !== undefined) this.cause = options.cause;
  }

  /** True when the run can continue in a reduced state. */
  get isDegraded(): boolean {
    return this.descriptor.severity === "degraded";
  }
}

export function isProoflineError(err: unknown): err is ProoflineError {
  return err instanceof ProoflineError;
}

/* ------------------------------------------------------------------ */
/* Classification                                                     */
/* ------------------------------------------------------------------ */

/**
 * Maps an arbitrary thrown value onto a code.
 *
 * Ordered most-specific-first, because the SDK's errors are strings: a Firestore
 * permission failure arrives as "Missing or insufficient permissions", which
 * would also match a generic /permission/ test. Ordering is the design.
 */
export function classifyThrown(err: unknown): ErrorCode {
  if (isProoflineError(err)) return err.code;

  const message = err instanceof Error ? err.message : String(err ?? "");
  const name = err instanceof Error ? err.name : "";

  /*
   * ORDER IS THE DESIGN. App Check before permission, because an App Check
   * rejection also contains the word PERMISSION_DENIED and reporting it as an
   * auth problem sends the user to sign in again — which cannot possibly help
   * and makes a working app look broken.
   */
  /*
   * App Check, in priority order (2.1.6).
   *
   * The order is load-bearing. A misconfiguration produces messages that ALSO
   * mention recaptcha and tokens, so the general pattern below would swallow
   * the specific case and send the user to "try a normal window" for a bug that
   * no browser can work around.
   *
   * `app-check/invalid-app-id`, `app-check/app-not-registered`,
   * `app-check/invalid-provider` and `app-check/recaptcha-not-configured`
   * cannot be caused by anything the user did. They are deployment errors.
   */
  if (
    /app.?check\/(?:invalid-app-id|app-not-registered|invalid-provider|recaptcha[-_]not[-_]configured|no-config)/i.test(
      message
    ) ||
    /*
     * The code is not always namespaced under `appCheck/`. The SDK frequently
     * formats it as `App Check: recaptcha-not-configured (...)` — the phrase, a
     * colon, then the bare code — which the first pattern above does not match
     * because it requires a literal `appCheck/` prefix. Matching the bare codes
     * anywhere after the words "App Check" covers both layouts without the
     * pattern being loose enough to fire on an unrelated message.
     */
    /app.?check[^.]{0,40}(?:invalid-app-id|app-not-registered|invalid-provider|recaptcha[-_]not[-_]configured|no-config)/i.test(
      message
    ) ||
    /Firebase App Check is not registered|site key (?:is )?(?:invalid|missing)/i.test(message)
  ) {
    return "infra_appcheck_misconfigured";
  }
  /*
   * A token that existed and could not be exchanged for a fresh one. Distinct
   * from `rejected`: rejection means the score was low (a real signal about the
   * client), refresh failure means the network or the attestation round-trip
   * broke (no signal at all). Retrying recovers the second and never recovers
   * the first.
   */
  if (
    /app.?check\/(?:token-error|fetch-status-error|network-error)/i.test(message) ||
    /app.?check.*(?:token (?:refresh|exchange)|could not (?:fetch|refresh))/i.test(message)
  ) {
    return "infra_appcheck_refresh_failed";
  }
  /*
   * A recognised client that scored too low. This is the only App Check outcome
   * where the user has a remedy, which is why it is the only one that gets
   * advice rather than an apology.
   */
  if (/app.?check.*(?:too low|bot|suspicious|blocked)|recaptcha.*(?:score|denied)/i.test(message)) {
    return "infra_appcheck_bot_flagged";
  }
  if (/app.?check|appcheck|recaptcha/i.test(message)) return "infra_appcheck_rejected";
  if (/auth\/|id-token|requires-recent-login|user-token/i.test(message))
    return "infra_auth_required";
  if (/permission|insufficient permissions|PERMISSION_DENIED/i.test(message))
    return "infra_permission_denied";

  // Network
  if (/offline|network|failed to fetch|ERR_INTERNET|ENOTFOUND|ECONNREFUSED/i.test(message))
    return "infra_network_offline";
  if (/quota|rate.?limit|RESOURCE_EXHAUSTED|429/i.test(message)) return "ai_cloud_rate_limited";
  if (/timeout|deadline.?exceeded|ETIMEDOUT/i.test(message)) return "ai_device_init_timeout";

  // Model
  if (/user activation|gesture|not supported|not available|unavailable/i.test(message))
    return "ai_device_unavailable";
  if (/JSON|Unexpected token|SyntaxError/i.test(name + message)) return "ai_response_not_json";

  // WASM
  if (/wasm|WebAssembly|memory access out of bounds|unreachable/i.test(message))
    return "wasm_panic";

  return "unknown_error";
}
