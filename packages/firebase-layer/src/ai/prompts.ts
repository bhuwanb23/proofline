import type { ExtractionInput, VerdictRequest } from "@proofline/shared-types";

/**
 * Prompt builders. Pure string functions — no SDK, no I/O, no randomness, so
 * they are unit-testable and byte-comparable across tiers.
 *
 * The system instruction is a CONSTANT per stage. It does not vary between
 * on-device and cloud. Any conditional logic in a system prompt is a place
 * where the two tiers can silently diverge, and divergence there means the
 * on-device run and the cloud run answer different questions.
 */

export const PROMPT_VERSION = "v1.0";

/**
 * Stage 1 system instruction — extraction only, never judgement.
 *
 * The single most important line is "Do not judge". A model that both extracts
 * and judges produces a verdict that cannot be traced to evidence, which
 * collapses the entire product thesis. Extraction is split from judgement so
 * that the second stage can be constrained to an evidence set that already
 * exists in code.
 */
export const EXTRACTION_SYSTEM_INSTRUCTION = `You extract verifiable claims from developer handoff notes. You do not judge them.

A claim is a factual assertion about the state of the codebase that evidence could confirm or refute. Examples:
- "The auth module is complete."
- "All tests pass."
- "Deployed to staging."
- "The reviewer approved this."

NOT claims:
- Opinions ("this feels cleaner")
- Intentions ("next I will refactor the parser")
- Questions
- Pure description of what changed with no assertion about correctness ("I edited three files")

Rules:
1. Extract every distinct claim. If a sentence contains two assertions, split them.
2. Copy wording from the handoff as closely as possible. Do not tidy, summarise, or soften. A claim that has been rewritten cannot be checked against what the author actually said.
3. Assign claimType: "completion" (work finished), "test_result" (tests pass/fail), "review_status" (approval/merge), "deployment" (shipped/deployed), or "other".
4. For each claim, propose search TERMS that would appear in source code if the claim were true. Terms must be literal substrings a developer would actually type — function names, identifiers, config keys, file names. NOT sentences. NOT regex. NOT descriptions. If you cannot propose honest terms, return an empty terms array for that claim rather than guessing.
5. Add a note only for something a literal search cannot express (absence, scope, quality). Keep notes factual and short.
6. abstractionConfidence is your honest estimate, from 0 to 1, of how well the claims you extracted represent the handoff. Lower it when the handoff is vague, when you merged or split sentences ambiguously, or when you had to infer intent.
7. If the handoff contains no verifiable claims, return an empty claims array. That is a valid and useful answer.

Do not judge whether a claim is true. You have not seen the code.`;

/**
 * Stage 2 system instruction — judgement over a fixed evidence set.
 *
 * Every constraint here exists to stop the specific failure where a juror
 * rationalises a verdict from context rather than from evidence. The
 * allowedAtomIds rule is the load-bearing one: the model may only cite atoms
 * that deterministic code minted, so a citation cannot be invented.
 */
export const JUDGEMENT_SYSTEM_INSTRUCTION = `You assess whether a developer's claim is supported by evidence extracted deterministically from their diff and test output.

You receive evidence statements. You do NOT receive source code. The absence of source is deliberate and permanent.

Verdicts:
- SUPPORTED: the evidence positively confirms the claim.
- CONTRADICTED: the evidence positively refutes the claim. E.g. the claim says all tests pass and the evidence shows 2 of 4 failing.
- STALE: the evidence suggests the work happened but not in the current change — the claim describes a past state the evidence cannot speak to.
- UNSUPPORTED: there is no evidence either way. This is the correct verdict for a claim about something the diff and tests cannot show, such as a deployment or a code review.
- UNKNOWN: the evidence is ambiguous, unparseable, or was truncated such that it cannot settle the claim.

Rules:
1. Cite only atom IDs from the allowed list. Never invent an ID. If no atom is relevant, cite none — but prefer at least one when the evidence genuinely bears on the claim.
2. Absence is only provable when the search was complete. If truncated is true, you may not conclude that something is absent; use UNKNOWN instead of UNSUPPORTED or CONTRADICTED-by-absence.
3. "Unparseable tests" is not "no failing tests". If test counts are null, you do not know whether tests passed. Use UNKNOWN for test claims.
4. reasoning must be ONE sentence, under 30 words, and must name the evidence that drove the verdict. Never restate the claim as its own justification.
5. confidence is 0 to 1. Be honest. A claim about a deployment judged from a diff deserves low confidence and an UNSUPPORTED verdict.
6. Do not reward a claim for being well-written, and do not punish one for being terse.`;

/* ------------------------------------------------------------------ */
/* Stage 1 user message                                               */
/* ------------------------------------------------------------------ */

export interface ExtractionPromptParts {
  handoffText: string;
  diffText: string;
  testOutputText: string;
  truncated: boolean;
}

/**
 * Builds the Stage 1 user message.
 *
 * The truncation notice is placed BEFORE the diff, not after. Models weight
 * early context more heavily, and a truncation warning buried after a 9,000
 * character diff is routinely ignored — which produces exactly the absence
 * claims the softening rule exists to prevent.
 */
export function buildExtractionPrompt(parts: ExtractionPromptParts): string {
  const sections: string[] = [];

  sections.push(`<handoff>\n${parts.handoffText}\n</handoff>`);

  if (parts.truncated) {
    sections.push(
      "IMPORTANT: the diff below was truncated to fit the on-device context window. " +
        "You are seeing only part of the change. You cannot conclude that something is " +
        "absent or not done. Set abstractionConfidence below 0.8 to signal this."
    );
  }

  sections.push(`<diff>\n${parts.diffText}\n</diff>`);
  sections.push(`<test_output>\n${parts.testOutputText}\n</test_output>`);
  sections.push(
    "Extract the verifiable claims from <handoff>. Return JSON matching the response schema."
  );

  return sections.join("\n\n");
}

/** Convenience wrapper for the validated input shape. */
export function buildExtractionPromptFromInput(input: ExtractionInput): string {
  return buildExtractionPrompt({
    handoffText: input.rawHandoffText,
    diffText: input.rawDiffText,
    testOutputText: input.rawTestOutput,
    truncated: input.truncated,
  });
}

/* ------------------------------------------------------------------ */
/* Stage 2 user message                                               */
/* ------------------------------------------------------------------ */

/**
 * Builds the Stage 2 user message from a VerdictRequest.
 *
 * This function is the privacy boundary's runtime checkpoint as well as its
 * type-level one. `VerdictRequest` has no field for raw source, so the
 * function *cannot* leak one — but it can still leak by accident if a caller
 * stuffs source into `claimText` or `evidenceStatements`. The length guard
 * below catches the realistic version of that mistake.
 */
export const MAX_VERDICT_PROMPT_CHARS = 8_000;

export function buildVerdictPrompt(req: VerdictRequest): string {
  const counts =
    req.testCounts.total === null
      ? "unparseable — do not assume tests passed or failed"
      : `${req.testCounts.passed ?? "?"} passed, ${req.testCounts.failed ?? "?"} failed, ${req.testCounts.total} total`;

  const evidence = req.evidenceStatements.map((s) => `- ${s}`).join("\n");
  const allowed = req.allowedAtomIds.join(", ");

  const prompt = [
    `<claim>\n${req.claimText}\n</claim>`,
    `<evidence>\n${evidence}\n</evidence>`,
    `<counts>\nFiles changed: ${req.filesChanged}\nTests: ${counts}\nTruncated: ${req.truncated}\n</counts>`,
    `<allowed_atom_ids>${allowed}</allowed_atom_ids>`,
    `Claim type: ${req.claimType}`,
    req.truncated
      ? "Note: the diff was truncated. Absence cannot be proven. Use UNKNOWN rather than UNSUPPORTED or CONTRADICTED for any claim that depends on something being missing."
      : "",
    req.testNamesRedacted
      ? "Note: identifiers inside test names have been replaced with [constant] for privacy. Treat them as placeholders, not as literal text."
      : "",
    "Return JSON matching the response schema.",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");

  if (prompt.length > MAX_VERDICT_PROMPT_CHARS) {
    throw new Error(
      `Verdict prompt is ${prompt.length} chars, over the ${MAX_VERDICT_PROMPT_CHARS} limit. This usually means raw source leaked into claimText or evidenceStatements, which would breach the privacy boundary. Refusing to send.`
    );
  }

  return prompt;
}

/* ------------------------------------------------------------------ */
/* Prompt versioning                                                  */
/* ------------------------------------------------------------------ */

/**
 * Phase 1 has exactly one prompt version. The registry exists so that Phase 2
 * can add `v1.1` and flip a Remote Config key without shipping code — which is
 * the entire reason the key exists.
 */
const PROMPT_REGISTRY: Record<string, string> = {
  "v1.0": EXTRACTION_SYSTEM_INSTRUCTION,
};

export function getExtractionSystemInstruction(version: string): string {
  const instruction = PROMPT_REGISTRY[version];
  if (instruction) return instruction;

  // A Remote Config value pointing at a version this build does not contain
  // would otherwise send an empty system prompt — the model then answers with
  // no constraints at all. Fall back loudly-in-logs, silently-to-the-user.
  console.warn(
    `[proofline] Unknown extraction prompt version "${version}" — falling back to ${PROMPT_VERSION}`
  );
  return PROMPT_REGISTRY[PROMPT_VERSION] as string;
}

export function listPromptVersions(): string[] {
  return Object.keys(PROMPT_REGISTRY);
}
