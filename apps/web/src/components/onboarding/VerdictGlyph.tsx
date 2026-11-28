/**
 * Inline SVG glyphs for the onboarding screen.
 *
 * WHY NOT EMOJI
 *
 * 3.2.1 specifies 👋 ✅ ❌ 🟡. They render beautifully on macOS and Windows and
 * as EMPTY BOXES on a Linux container with no emoji font — which is exactly what
 * the Playwright screenshots showed, and exactly what a meaningful fraction of
 * beta teams (Linux desktops, CI browsers, stripped-down Docker images) would
 * see on their first screen.
 *
 * The failure mode is not cosmetic. The entire step-1 explanation is "✅ SUPPORTED
 * / ❌ CONTRADICTED / 🟡 UNSUPPORTED"; if the marks are invisible the three lines
 * become three identical rows of plain text, and the colour language the tour
 * then teaches has nothing to attach to.
 *
 * The app already refuses to signal a verdict by colour alone (see
 * `VerdictBadge` — every badge carries an icon AND a word) for colour-blind
 * readers. This is the same principle one layer down: do not depend on a font
 * being installed.
 *
 * The glyphs mirror the badge icons so step 1 and step 3 agree visually.
 */

export function CheckGlyph({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="8"
        cy="8"
        r="7"
        className="fill-emerald-500/20 stroke-emerald-400/60"
        strokeWidth="1"
      />
      <path
        d="M4.8 8.2l2.1 2.1 4.3-4.4"
        className="stroke-emerald-300"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CrossGlyph({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="7" className="fill-rose-500/20 stroke-rose-400/60" strokeWidth="1" />
      <path
        d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"
        className="stroke-rose-300"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function DotGlyph({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="8"
        cy="8"
        r="7"
        className="fill-amber-500/20 stroke-amber-400/60"
        strokeWidth="1"
      />
      <circle cx="8" cy="8" r="2.4" className="fill-amber-300" />
    </svg>
  );
}

/**
 * The wave, for the heading.
 *
 * Drawn rather than typed, for the same reason. It is a single path with a
 * rotation, which is cheaper than shipping a webfont subset for one character.
 */
export function WaveGlyph({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M7.5 10.5V6.2a1.3 1.3 0 012.6 0v4.3M10.1 10.2V4.9a1.3 1.3 0 012.6 0v5.3M12.7 10.4V6.1a1.3 1.3 0 012.6 0v4.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        className="text-amber-300"
      />
      <path
        d="M15.3 10.6V8.4a1.3 1.3 0 012.6 0v5.4a6.2 6.2 0 01-6.2 6.2h-1a5 5 0 01-4.2-2.3l-2.4-3.6a1.3 1.3 0 012-1.6l1.4 1.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-amber-300"
      />
    </svg>
  );
}
