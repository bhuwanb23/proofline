import type { SampleVerdictCoverage } from "./sample";
import type { OnboardingBeat } from "./state";

/**
 * Which tour overlays can actually be shown.
 *
 * THE PROBLEM THIS SOLVES
 *
 * The spec's step 3 is four overlays pointing at: a CONTRADICTED badge, the
 * [↗ View] button, the source badges, and the override control.
 *
 * Every one of those targets is conditional:
 *
 *   - CONTRADICTED only appears if the model reached that verdict. On a
 *     different handoff, or after a prompt change, there may be none.
 *   - The source badges only appear once claims are classified.
 *   - The override control only exists inside the evidence drawer, which cannot
 *     be open when the overlay is pointing at the button that opens it.
 *
 * A tour that assumes all four produces the worst possible first experience:
 * a tooltip with an arrow pointing at empty space, reading "Red means the
 * evidence contradicts what the handoff claims" next to nothing at all.
 *
 * So targets are resolved against the DOM at the moment the beat is reached, and
 * a beat whose target is missing is skipped silently. Silent is deliberate — a
 * "this step was skipped" notice draws attention to the absence.
 */

/** Something a beat points at. Separated from the beat so it can be tested without a DOM. */
export interface TourTarget {
  /** `data-onboarding` attribute value to look up. */
  anchor: string;
  title: string;
  body: string;
  /** Falls back to this anchor when the preferred one is absent. */
  fallbackAnchor?: string;
}

/**
 * The step-3 overlays, in order, with the copy from 3.2.1.
 *
 * Anchors rather than CSS selectors: a selector couples onboarding to markup and
 * breaks silently on any refactor, while `data-onboarding="verdict-contradicted"`
 * fails to appear and is skipped — the correct behaviour for a guide.
 */
export const TOUR_TARGETS: Record<
  "tour-verdict" | "tour-drawer" | "tour-source" | "tour-override",
  TourTarget
> = {
  "tour-verdict": {
    anchor: "verdict-contradicted",
    /*
     * Fall back to ANY verdict badge. On a handoff with no contradictions the
     * point of the overlay — "this colour means this thing" — still lands,
     * pointing at whatever verdict exists.
     */
    fallbackAnchor: "verdict-any",
    title: "These are your verdict badges",
    body: "Red means the evidence contradicts what the handoff claims.",
  },
  "tour-drawer": {
    anchor: "view-evidence",
    title: "Click any claim to see why",
    body: "Open the evidence drawer to see exactly what justified this verdict.",
  },
  "tour-source": {
    anchor: "source-badges",
    title: "The source badges show where AI ran",
    body: "On-Device: your code stayed local. Cloud: only abstracted summaries were sent.",
  },
  "tour-override": {
    anchor: "override-control",
    /*
     * The override lives inside the drawer, which `tour-drawer` tells them to
     * open. If the drawer is not open when this beat arrives, pointing at a
     * hidden control is worse than skipping — so the anchor is only satisfied
     * while the drawer is genuinely on screen.
     */
    title: "You can override any verdict",
    body: "If you disagree, correct it. Your correction is what trains the benchmark.",
  },
};

export interface ResolveInput {
  /** Anchors present in the DOM right now. */
  present: ReadonlySet<string>;
  verdicts: SampleVerdictCoverage;
  /** True when the evidence drawer is open. */
  drawerOpen: boolean;
}

/**
 * The queue, filtered to beats whose target exists.
 *
 * `tour-override` is additionally gated on `drawerOpen`, because an anchor can be
 * in the DOM and still be scrolled out of view behind a closed drawer.
 */
export function resolveTourQueue(input: ResolveInput): OnboardingBeat[] {
  const out: OnboardingBeat[] = [];
  const canShow = (anchor: string, fallback?: string): boolean =>
    input.present.has(anchor) || (fallback !== undefined && input.present.has(fallback));

  const verdictTarget = TOUR_TARGETS["tour-verdict"];
  /*
   * The verdict overlay additionally requires that SOME verdict rendered. A
   * badge element can exist while every claim is still classifying (the card
   * renders a spinner in the same slot), and pointing at a spinner while saying
   * "red means contradicted" teaches nothing.
   */
  const anyVerdict =
    input.verdicts.contradicted ||
    input.verdicts.unsupported ||
    input.verdicts.supported ||
    input.verdicts.unknown ||
    input.verdicts.stale;

  if (anyVerdict && canShow(verdictTarget.anchor, verdictTarget.fallbackAnchor)) {
    out.push("tour-verdict");
  }
  if (canShow(TOUR_TARGETS["tour-drawer"].anchor)) out.push("tour-drawer");
  if (canShow(TOUR_TARGETS["tour-source"].anchor)) out.push("tour-source");
  if (input.drawerOpen && canShow(TOUR_TARGETS["tour-override"].anchor)) {
    out.push("tour-override");
  }

  /*
   * `tour-override` without a reachable `tour-drawer` is unreachable in practice:
   * the drawer only opens from the button the previous overlay points at. If the
   * button is missing but the drawer happens to be open (a resumed session), the
   * step is still valid, and the check above already handles it.
   */
  return out;
}

/**
 * The processing hints (step 2), which have no DOM target at all.
 *
 * They attach to the step currently active in the processing stepper rather than
 * to an element, so they can always be shown — but only while that step is the
 * active one. Showing the "Rust-powered parser" tooltip during model download
 * would be a tooltip about the wrong thing, which is how tooltips become noise.
 */
export const PROCESSING_HINTS: Record<
  "hint-device" | "hint-parser",
  { forStep: string; title: string; body: string }
> = {
  "hint-device": {
    forStep: "initializing_model",
    title: "On-Device Processing",
    body: "Gemini Nano is running directly in your browser. Your git diff and test output never leave your computer during this step.",
  },
  "hint-parser": {
    forStep: "parsing_evidence",
    title: "Rust-Powered Evidence Parser",
    body: "A compiled Rust module (running as WebAssembly) is counting the actual test results. This number is deterministic — the AI never invents test counts.",
  },
};

/**
 * Which hint, if any, should be visible for the current pipeline step.
 *
 * Returns null when neither applies. The first run may never reach
 * `parsing_evidence` if the model fails, and in that case no parser hint is
 * shown — correct, and the reason this returns a value rather than being a
 * boolean pair of flags somewhere in the store.
 */
export function hintForStep(
  step: string,
  seen: readonly OnboardingBeat[]
): { beat: "hint-device" | "hint-parser"; title: string; body: string } | null {
  for (const beat of ["hint-device", "hint-parser"] as const) {
    const hint = PROCESSING_HINTS[beat];
    if (hint.forStep === step && !seen.includes(beat)) return { beat, ...hint };
  }
  return null;
}

/**
 * The closing call to action, after all four overlays.
 *
 * 3.2.1 ends with "Now try it with your own handoff →". That is the whole point
 * of the sample — it is a rehearsal, and the real aha moment needs their diff.
 */
export const TOUR_CLOSER = {
  heading: "That was the sample. Now do it with a real one.",
  body: "The sample is always going to look convincing. The real test is a handoff you actually wrote, where you know what the diff should say.",
  cta: "Verify my own handoff →",
} as const;
