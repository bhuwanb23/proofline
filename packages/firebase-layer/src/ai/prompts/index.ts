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
