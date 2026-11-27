/**
 * Derived TypeScript types. Never hand-written — always `z.infer` of a schema,
 * so compile-time types and runtime validation cannot drift apart.
 */

export type {
  ClaimDoc,
  ClaimType,
  InferenceSourceValue,
  RoutingBadge,
  Verdict,
  VerdictSource,
} from "../schemas/claim";

export type { EvidenceAtom, EvidenceKind, EvidenceResult } from "../schemas/evidence";

export type {
  EscalationReason,
  ExtractionInput,
  ExtractionResponse,
  ExtractedClaim,
  ProposedProbe,
  VerdictRequest,
  VerdictResponse,
} from "../schemas/ai";

export type { HandoffDoc, HandoffInput, HandoffStatus, PipelineInput } from "../schemas/handoff";

export type { ExportDoc } from "../schemas/export";

export type { RemoteConfigKey, RemoteConfigValues } from "../remote-config";
