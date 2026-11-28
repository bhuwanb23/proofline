/**
 * @proofline/shared-types
 *
 * The single source of truth for every data shape in the project: the
 * deterministic parser's output, both AI tiers' request/response contracts,
 * Firestore documents, and Remote Config keys.
 *
 * Rules for this package:
 *   - Schemas are the source; types are `z.infer` derivatives. Never both.
 *   - No Firebase, no React, no DOM. Importable from any shell, including a
 *     future Android or iOS adapter.
 *   - This package is where the privacy boundary is *enforced*: the cloud
 *     request schema has no field capable of carrying source code.
 */

export * from "./schemas/claim";
export * from "./schemas/evidence";
export * from "./schemas/ai";
export * from "./schemas/handoff";
export * from "./schemas/export";
export * from "./remote-config";
export * from "./schemas/budget";
export * from "./budget";
export * from "./errors";
export * from "./nano";
export * from "./validate-input";
export * from "./types";
export * from "./schemas/nps";
