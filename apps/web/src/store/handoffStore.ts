import type {
  ClaimDoc,
  EscalationReason,
  InferenceSourceValue,
  InputIssue,
  NanoSnapshot,
  Verdict,
} from "@proofline/shared-types";
import { create } from "zustand";

/**
 * The active verification run.
 *
 * In-flight progress lives HERE and not in Firestore. A persisted "extracting"
 * status goes stale the moment a tab closes, and the next reader cannot tell a
 * dead run from a live one (deviation D-25).
 *
 * `nanoAvailable` is tracked separately from `extractionSource` because they
 * answer different questions: "could this machine run on-device?" versus "did
 * this particular run go to the device?". Collapsing them is how a UI ends up
 * showing an On-Device badge on a cloud run.
 */

export type ProcessingStep =
  | "idle"
  | "creating_handoff"
  | "initializing_model"
  | "extracting"
  | "parsing_evidence"
  | "writing_claims"
  | "classifying"
  | "complete"
  | "error";

export interface StepLog {
  step: ProcessingStep;
  label: string;
  startedAt: number;
  finishedAt: number | null;
  status: "pending" | "active" | "done" | "failed" | "skipped";
  detail: string | null;
}

interface HandoffState {
  handoffId: string | null;
  step: ProcessingStep;
  steps: StepLog[];

  /** 0..1 from initializeDeviceModel. */
  modelInitProgress: number;
  modelInitMessage: string;
  nanoAvailable: boolean | null;
  /** Phase 2.1.1 — the full device story, not just a boolean. */
  nano: NanoSnapshot | null;

  /* --- Phase 2 diagnostics surfaced in the evidence drawer -------- */
  /** Advisory input notes from `validateInputs`. Never block a run. */
  parseAdvisory: InputIssue[];
  /** Which parser produced the evidence, and how long it took. */
  parserEngine: {
    engine: "wasm" | "typescript";
    durationMs: number;
    fallbackReason: string | null;
  } | null;

  claims: ClaimDoc[];
  extractionSource: InferenceSourceValue | null;
  truncated: boolean;
  escalationReason: EscalationReason | null;
  lowConfidence: boolean;

  error: string | null;

  setHandoffId: (id: string) => void;
  setStep: (step: ProcessingStep) => void;
  beginStep: (step: ProcessingStep, label: string) => void;
  finishStep: (step: ProcessingStep, detail?: string) => void;
  failStep: (step: ProcessingStep, detail: string) => void;
  setModelProgress: (progress: number, message: string) => void;
  setNanoAvailable: (available: boolean) => void;
  setNanoState: (nano: NanoSnapshot) => void;
  setParseAdvisory: (advisory: InputIssue[]) => void;
  setParserEngine: (engine: {
    engine: "wasm" | "typescript";
    durationMs: number;
    fallbackReason: string | null;
  }) => void;
  setExtraction: (params: {
    extractionSource: InferenceSourceValue;
    truncated: boolean;
    escalationReason: EscalationReason | null;
    lowConfidence: boolean;
  }) => void;
  setClaims: (claims: ClaimDoc[]) => void;
  mergeClaim: (claim: ClaimDoc) => void;
  setError: (error: string) => void;
  reset: () => void;
}

const initial = {
  handoffId: null,
  step: "idle" as ProcessingStep,
  steps: [] as StepLog[],
  modelInitProgress: 0,
  modelInitMessage: "",
  nanoAvailable: null,
  nano: null,
  parseAdvisory: [] as InputIssue[],
  parserEngine: null,
  claims: [] as ClaimDoc[],
  extractionSource: null,
  truncated: false,
  escalationReason: null,
  lowConfidence: false,
  error: null,
};

export const useHandoffStore = create<HandoffState>((set) => ({
  ...initial,

  setHandoffId: (handoffId) => set({ handoffId }),
  setStep: (step) => set({ step }),

  beginStep: (step, label) =>
    set((s) => ({
      step,
      steps: [
        ...s.steps.map((entry) =>
          entry.status === "active"
            ? { ...entry, status: "done" as const, finishedAt: Date.now() }
            : entry
        ),
        { step, label, startedAt: Date.now(), finishedAt: null, status: "active", detail: null },
      ],
    })),

  finishStep: (step, detail) =>
    set((s) => ({
      steps: s.steps.map((entry) =>
        entry.step === step && entry.status === "active"
          ? { ...entry, status: "done", finishedAt: Date.now(), detail: detail ?? entry.detail }
          : entry
      ),
    })),

  failStep: (step, detail) =>
    set((s) => ({
      steps: s.steps.map((entry) =>
        entry.step === step && entry.status === "active"
          ? { ...entry, status: "failed", finishedAt: Date.now(), detail }
          : entry
      ),
    })),

  setModelProgress: (modelInitProgress, modelInitMessage) =>
    set({ modelInitProgress, modelInitMessage }),
  setNanoAvailable: (nanoAvailable) => set({ nanoAvailable }),
  setNanoState: (nano) => set({ nano }),
  setParseAdvisory: (parseAdvisory) => set({ parseAdvisory }),
  setParserEngine: (parserEngine) => set({ parserEngine }),

  setExtraction: ({ extractionSource, truncated, escalationReason, lowConfidence }) =>
    set({ extractionSource, truncated, escalationReason, lowConfidence }),

  setClaims: (claims) => set({ claims }),

  mergeClaim: (claim) =>
    set((s) => ({
      claims: s.claims.some((c) => c.id === claim.id)
        ? s.claims.map((c) => (c.id === claim.id ? claim : c))
        : [...s.claims, claim],
    })),

  setError: (error) => set({ error, step: "error" }),

  reset: () => set({ ...initial }),
}));

/** True once every claim has a verdict. */
export function selectAllClassified(state: HandoffState): boolean {
  return state.claims.length > 0 && state.claims.every((claim) => claim.verdict !== null);
}

/** Counts for the summary strip. */
export function selectVerdictCounts(claims: ClaimDoc[]): Record<Verdict, number> {
  const counts: Record<Verdict, number> = {
    SUPPORTED: 0,
    CONTRADICTED: 0,
    STALE: 0,
    UNSUPPORTED: 0,
    UNKNOWN: 0,
  };
  for (const claim of claims) {
    if (claim.verdict) counts[claim.verdict] += 1;
  }
  return counts;
}
