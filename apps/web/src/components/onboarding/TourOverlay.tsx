import { AnimatePresence, motion } from "motion/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { OnboardingBeat } from "../../lib/onboarding/state";
import { TOUR_CLOSER, TOUR_TARGETS } from "../../lib/onboarding/tour";

/**
 * Step 3 of 3 — a coach-mark overlay anchored to a real element.
 *
 * WHY NOT A LIBRARY
 *
 * Every onboarding library available for React does the same three things:
 * measure a target, position a tooltip, and trap focus. The measurement is
 * twenty lines with `getBoundingClientRect`. Adding a dependency that ships 30 kB
 * and its own styling system, to a bundle already carrying Firebase, for twenty
 * lines of arithmetic, is a bad trade — and it would be one more thing whose
 * behaviour changes under us between minor versions.
 *
 * WHAT IS GENUINELY HARD, AND HANDLED BELOW
 *
 * 1. The target may not exist when the overlay mounts (claims still classifying).
 * 2. The target moves (the list reflows as verdicts land).
 * 3. The target can scroll out of view.
 * 4. The overlay covers the thing it points at if the card is small.
 */

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Anything taller than this is treated as a whole panel, and the card goes inside. */
const LARGE_TARGET_PX = 320;

export function TourOverlay({
  beat,
  onNext,
  onSkip,
  onFoundAnchors,
}: {
  beat: OnboardingBeat;
  onNext: () => void;
  onSkip: () => void;
  /** Reports which anchors exist right now, so the caller can filter the queue. */
  onFoundAnchors: (anchors: Set<string>) => void;
}) {
  const [rect, setRect] = useState<Rect | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [cardSize, setCardSize] = useState({ width: 0, height: 0 });

  const target = beat in TOUR_TARGETS ? TOUR_TARGETS[beat as keyof typeof TOUR_TARGETS] : null;

  const measure = useCallback(() => {
    if (!target) return;
    const present = new Set<string>();
    for (const el of Array.from(document.querySelectorAll("[data-onboarding]"))) {
      const name = el.getAttribute("data-onboarding");
      if (name) present.add(name);
    }
    onFoundAnchors(present);

    const el =
      document.querySelector(`[data-onboarding="${target.anchor}"]`) ??
      (target.fallbackAnchor
        ? document.querySelector(`[data-onboarding="${target.fallbackAnchor}"]`)
        : null);

    if (!(el instanceof HTMLElement)) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [target, onFoundAnchors]);

  /*
   * Measure on mount AND on any layout change.
   *
   * A ResizeObserver on <body> catches the reflow that happens when a claim card
   * grows as its verdict arrives — the exact moment the target moves under the
   * overlay. A one-shot measurement would leave the arrow pointing at where the
   * badge used to be.
   */
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(document.body);
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  /*
   * Measure the card itself, so `computePosition` can keep it on screen.
   *
   * OBSERVE THE ELEMENT, DO NOT GUESS AT DEPENDENCIES.
   *
   * Two earlier attempts listed dependencies — first `[beat]`, then
   * `[target?.title, target?.body]` — and the exhaustive-deps rule rejected both,
   * correctly: the effect body never reads either value, so listing them is a
   * claim about the data flow that is not true.
   *
   * The underlying need is real (the card's height changes with its copy, and a
   * stale height runs the card off the bottom of a small viewport), but the
   * RIGHT way to express "this element's size changed" is a ResizeObserver on
   * that element. It also catches reflows no dependency list would have covered:
   * a webfont landing, a viewport rotation, a zoom change.
   */
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      setCardSize({ width: r.width, height: r.height });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const position = computePosition(rect, cardSize);

  return (
    <AnimatePresence>
      {target ? (
        <motion.div
          data-testid="onboarding-tour"
          data-beat={beat}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-40"
          /*
           * The scrim is a full-screen translucent layer, but it must NOT block
           * interaction with the target. A user who wants to click the badge the
           * tour is describing should be able to — the overlay is a guide, not a
           * lock, and blocking clicks is the thing that makes people skip tours.
           */
          style={{ background: "rgba(2, 6, 23, 0.55)" }}
        >
          {rect ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute rounded-xl ring-2 ring-sky-400/70 transition-all duration-200"
              style={{
                top: rect.top - 6,
                left: rect.left - 6,
                width: rect.width + 12,
                height: rect.height + 12,
                boxShadow: "0 0 0 9999px rgba(2, 6, 23, 0.35)",
              }}
            />
          ) : null}

          <motion.div
            ref={cardRef}
            // biome-ignore lint/a11y/useSemanticElements: a coach mark is a labelled region, not a dialog — it must not trap focus or take modal semantics.
            role="dialog"
            aria-modal="false"
            aria-labelledby="tour-title"
            title={target.title}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className="absolute w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-white/12 bg-slate-900 p-4 shadow-2xl"
            style={position}
          >
            <p className="text-[13px] font-medium text-slate-100">{target.title}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-slate-400">{target.body}</p>
            <div className="mt-3 flex items-center justify-between">
              <button
                type="button"
                data-testid="tour-skip"
                onClick={onSkip}
                className="text-[11px] text-slate-500 underline decoration-dotted underline-offset-2 hover:text-slate-400"
              >
                Skip tour
              </button>
              <button
                type="button"
                data-testid="tour-next"
                onClick={onNext}
                className="rounded-md bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-white transition hover:bg-sky-400"
              >
                Next →
              </button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * Place the card near the target without covering it.
 *
 * Below by default; above when there is more room there; inside the bottom edge
 * for a target taller than the viewport. The last case is not hypothetical —
 * `tour-source` points at a badge row inside a card that can be tall.
 */
function computePosition(
  rect: Rect | null,
  card: { width: number; height: number }
): { top: number; left: number } {
  const MARGIN = 12;
  const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
  const vh = typeof window === "undefined" ? 768 : window.innerHeight;
  const cardW = card.width || 340;
  const cardH = card.height || 150;

  if (!rect) {
    return { top: vh / 2 - cardH / 2, left: vw / 2 - cardW / 2 };
  }

  // Clamp horizontally so the card never runs off the side.
  const left = Math.max(MARGIN, Math.min(rect.left, vw - cardW - MARGIN));

  const spaceBelow = vh - (rect.top + rect.height);
  const spaceAbove = rect.top;

  if (rect.height > LARGE_TARGET_PX) {
    /*
     * Tall target (a whole card, or a panel): place the coach mark INSIDE it,
     * anchored to the bottom edge. Trying to sit below a 400px card puts the
     * card off-screen on a laptop.
     */
    return { top: Math.max(MARGIN, rect.top + rect.height - cardH - MARGIN), left };
  }

  const top =
    spaceBelow >= cardH + MARGIN
      ? rect.top + rect.height + MARGIN
      : spaceAbove >= cardH + MARGIN
        ? rect.top - cardH - MARGIN
        : vh - cardH - MARGIN;

  return { top: Math.max(MARGIN, top), left };
}

/**
 * The final message, after all four overlays.
 *
 * Deliberately NOT a fifth coach mark. The tour pointed at things inside the
 * results; this points away from them, and framing it as the same kind of
 * overlay would make it skippable in the same reflex.
 */
export function TourCloser({ onStart }: { onStart: () => void }) {
  return (
    <motion.div
      data-testid="onboarding-closer"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mt-6 rounded-xl border border-sky-500/25 bg-sky-500/5 p-5"
    >
      <p className="text-sm font-medium text-slate-100">{TOUR_CLOSER.heading}</p>
      <p className="mt-1.5 text-[13px] leading-relaxed text-slate-400">{TOUR_CLOSER.body}</p>
      <button
        type="button"
        data-testid="onboarding-closer-cta"
        onClick={onStart}
        className="mt-3 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-400"
      >
        {TOUR_CLOSER.cta}
      </button>
    </motion.div>
  );
}
