/**
 * Public surface of the prompt package.
 *
 * Everything outside `src/ai` imports from `./prompts` and gets this file —
 * which is what keeps the version files an implementation detail. A caller can
 * ask for an instruction by version string, but cannot reach in and grab one
 * particular constant and pin the code to it.
 */

export type { ExtractionPromptParts } from "./registry";
export {
  buildExtractionPrompt,
  buildExtractionPromptFromInput,
  buildVerdictPrompt,
  DEFAULT_EXTRACTION_VERSION,
  EXTRACTION_PROMPTS,
  getExtractionSystemInstruction,
  listPromptVersions,
  MAX_VERDICT_PROMPT_CHARS,
} from "./registry";
export { JUDGEMENT_VERSION } from "./judgement-v1.0";
export { JUDGEMENT_SYSTEM_INSTRUCTION } from "./judgement-v1.0";
/*
 * Judgement v1.1 — absence ownership, failure signal, question framing.
 *
 * Exported as a SEPARATE symbol rather than replacing the v1.0 one, so a caller
 * must choose. The app still runs v1.0 until the measurement says v1.1 is
 * better; a silent swap of a constant named `..._SYSTEM_INSTRUCTION` is how a
 * prompt change ships without anyone deciding to ship it.
 */
export { JUDGEMENT_VERSION_1_1 } from "./judgement-v1.1";
export { JUDGEMENT_SYSTEM_INSTRUCTION_V1_1 } from "./judgement-v1.1";
