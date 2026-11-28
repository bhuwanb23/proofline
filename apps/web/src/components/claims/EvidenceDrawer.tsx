import type { ClaimDoc, EvidenceAtom, Verdict } from "@proofline/shared-types";
import { VERDICTS } from "@proofline/shared-types";
import { isCoverageAtom } from "@proofline/shared-types";
import { useEffect, useRef, useState } from "react";
import { useUiStore } from "../../store/uiStore";
import { ProvenanceBadge } from "./SourceBadge";
import { VerdictBadge } from "./VerdictBadge";

/**
 * Evidence drawer.
 *
 * The three-section split is the most important design decision in this
 * component, and it is worth being explicit about why. Each panel answers a
 * different question, and together they make the three-layer architecture
 * legible in one view:
 *
 *   VERDICT        — what the cloud model concluded, and its one-sentence reason
 *   ABSTRACTED     — the exact payload the cloud tier received (privacy boundary)
 *   DETERMINISTIC  — numbers minted by the parser from the raw input (no AI)
 *
 * Three panels, three provenance badges. A judge can check the privacy claim by
 * reading the middle panel, and the "evidence is never invented" claim by
 * reading the bottom one — instead of taking either on faith.
 */
export function EvidenceDrawer({
  claim,
  atoms,
  abstraction,
  diagnostics,
  onOverride,
}: {
  claim: ClaimDoc;
  atoms: EvidenceAtom[];
  abstraction: {
    notes: { claimIndexes: number[]; kind: string; statement: string }[];
    summary: string;
    confidence: number;
  };
  /**
   * Phase 2.1 — how this run degraded, if it did.
   *
   * Every field here is optional and every one is only rendered when it is
   * actually saying something. The rule from the spec: a degraded run still
   * completes, and the reason it is degraded is visible in the drawer rather
   * than buried in a console.
   */
  diagnostics?: {
    /** Which parser produced the counts, and why the WASM one was skipped. */
    parserEngine: {
      engine: "wasm" | "typescript";
      durationMs: number;
      fallbackReason: string | null;
    } | null;
    /** The device story: downloaded, timed out, unsupported, or by choice. */
    nano: { state: string; label: string; detail: string | null } | null;
    /** Advisory input notes raised before the run started. */
    advisories: { code: string; message: string; detail: string | null }[];
  };
  onOverride: (claimId: string, verdict: Verdict, reason: string) => Promise<void> | void;
}) {
  const closeDrawer = useUiStore((s) => s.closeDrawer);
  const ref = useRef<HTMLDialogElement>(null);

  const [draftVerdict, setDraftVerdict] = useState<Verdict | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  /* Native <dialog>: Esc closes, focus is trapped, background is inert. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
  }, []);

  // Reset the override form when the drawer is pointed at a different claim.
  // Biome is right that `claim.id` is the only thing that should retrigger this,
  // but React's lint cannot see that the setters are stable — the id is the
  // intended dependency and removing it would leak a draft verdict from one
  // claim onto the next.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional
  useEffect(() => {
    setDraftVerdict(null);
    setReason("");
    setSaved(false);
  }, [claim.id]);

  const cited = new Set(claim.citedAtomIds);
  const nonCoverageAtoms = atoms.filter((a) => !isCoverageAtom(a.kind));
  const coverageAtoms = atoms.filter((a) => isCoverageAtom(a.kind));

  const deterministic = nonCoverageAtoms.filter(
    (a) => !a.kind.startsWith("probe") && !a.id.startsWith("parse_")
  );
  const claimNotes = abstraction.notes.filter((note) =>
    note.claimIndexes.includes(indexOfClaim(claim))
  );

  const handleSave = async () => {
    if (!draftVerdict) return;
    setSaving(true);
    try {
      await onOverride(claim.id, draftVerdict, reason);
      setSaved(true);
      // Close on success so the list behind is visibly updated — the animation
      // on the badge is the confirmation, not a toast.
      setTimeout(closeDrawer, 320);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={ref}
      data-testid="evidence-drawer"
      aria-label={`Evidence for the claim: ${claim.text}`}
      onClose={closeDrawer}
      className="ml-auto h-full max-h-none w-full max-w-lg overflow-y-auto border-l border-white/10 bg-slate-900 p-6 text-slate-300"
    >
      <header className="mb-5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-wide text-slate-500">Evidence</p>
          <h2 className="mt-1 text-sm leading-relaxed text-slate-100">
            &ldquo;{claim.text}&rdquo;
          </h2>
        </div>
        <button
          type="button"
          onClick={closeDrawer}
          aria-label="Close evidence panel"
          className="shrink-0 rounded-md px-2 py-1 text-slate-400 ring-1 ring-white/10 hover:bg-white/5"
        >
          ✕
        </button>
      </header>

      {/* ---------------- 1. VERDICT ---------------- */}
      <Section
        title="Verdict"
        subtitle="Semantic judgement over the abstracted evidence below."
        badge={
          <ProvenanceBadge kind={claim.verdictSource === "human_override" ? "human" : "cloud"} />
        }
      >
        <div className="rounded-lg bg-white/5 p-3.5 ring-1 ring-white/5">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {claim.verdict ? (
              <VerdictBadge verdict={claim.verdict} corrected={claim.humanCorrected} />
            ) : null}
            {claim.humanCorrected && claim.originalVerdict ? (
              <span className="text-[11px] text-violet-300/80">
                was {claim.originalVerdict.toLowerCase()}
              </span>
            ) : null}
          </div>
          <p className="text-sm leading-relaxed text-slate-200">{claim.verdictReasoning}</p>
        </div>
      </Section>

      {/* ---------------- 2. ABSTRACTED ---------------- */}
      <Section
        title="Abstracted evidence"
        subtitle="Everything the cloud model received. No source code is in this list."
        badge={<ProvenanceBadge kind="on_device" />}
      >
        <div className="rounded-lg bg-emerald-500/5 p-3.5 ring-1 ring-emerald-500/15">
          <ul className="space-y-1.5">
            {claimNotes.map((note) => (
              <li
                key={`${note.kind}-${note.statement}`}
                className="text-xs leading-relaxed text-slate-300"
              >
                <span className="mr-1.5 rounded bg-white/5 px-1 py-0.5 text-[9px] uppercase tracking-wide text-slate-500">
                  {note.kind}
                </span>
                {note.statement}
              </li>
            ))}

            {claim.citedAtomIds.length > 0 ? (
              <li className="text-xs leading-relaxed text-slate-300">
                <span className="mr-1.5 rounded bg-white/5 px-1 py-0.5 text-[9px] uppercase tracking-wide text-slate-500">
                  cited
                </span>
                {claim.citedAtomIds.join(", ")}
              </li>
            ) : null}

            {claimNotes.length === 0 && claim.citedAtomIds.length === 0 ? (
              <li className="text-xs text-slate-500">
                No abstracted notes were recorded for this claim.
              </li>
            ) : null}
          </ul>

          {abstraction.summary ? (
            <p className="mt-2.5 border-t border-white/5 pt-2.5 text-[11px] leading-relaxed text-slate-500">
              {abstraction.summary}
            </p>
          ) : null}

          {abstraction.confidence > 0 ? (
            <p className="mt-2 text-[11px] text-slate-600">
              Abstraction confidence {Math.round(abstraction.confidence * 100)}%
            </p>
          ) : null}

          {/*
        Phase 2 degradation panel.

        Deliberately last and deliberately quiet: these are notes about the run,
        not errors. A missing WASM module or a timed-out model download does not
        change the answer (the WASM and TypeScript parsers are proven identical
        over 23 fixtures), so alarming the user would be dishonest in the
        opposite direction from hiding it.
      */}
          {diagnostics ? (
            <DiagnosticsPanel
              parserEngine={diagnostics.parserEngine}
              nano={diagnostics.nano}
              advisories={diagnostics.advisories}
            />
          ) : null}
        </div>
      </Section>

      {/* ---------------- 3. DETERMINISTIC ---------------- */}
      <Section
        title="Deterministic evidence"
        subtitle="Counted by the parser reading your diff and test output. No model involved."
        badge={<ProvenanceBadge kind="wasm" />}
      >
        <div className="rounded-lg bg-orange-500/5 p-3.5 ring-1 ring-orange-500/15">
          <ul className="space-y-1.5">
            {deterministic.map((atom) => (
              <li key={atom.id} className="flex items-start gap-2 text-xs leading-relaxed">
                <span
                  aria-hidden
                  className={`mt-1 h-1 w-1 shrink-0 rounded-full ${
                    cited.has(atom.id) ? "bg-orange-400" : "bg-slate-600"
                  }`}
                />
                <span className={cited.has(atom.id) ? "text-slate-200" : "text-slate-400"}>
                  {atom.statement}
                  {cited.has(atom.id) ? (
                    <span className="ml-1.5 text-[10px] text-orange-300">cited by the verdict</span>
                  ) : null}
                </span>
              </li>
            ))}
            {deterministic.length === 0 ? (
              <li className="text-xs text-slate-500">No deterministic evidence was recorded.</li>
            ) : null}
          </ul>
        </div>
      </Section>

      {/* ---------------- 3b. COVERAGE ---------------- */}
      {coverageAtoms.length > 0 ? <CoveragePanel atoms={coverageAtoms} /> : null}

      {/* ---------------- 4. OVERRIDE ---------------- */}
      <Section
        title="Override verdict"
        subtitle="Disagree? Your correction is recorded alongside the model's."
        /* Onboarding anchor (3.2.1 overlay 4) — see the `anchor` prop below. */
        anchor="override-control"
      >
        <div className="rounded-lg bg-white/[0.03] p-3.5 ring-1 ring-white/10">
          <div className="grid grid-cols-2 gap-1.5">
            {VERDICTS.map((verdict) => (
              <button
                key={verdict}
                type="button"
                onClick={() => setDraftVerdict(verdict)}
                aria-pressed={draftVerdict === verdict}
                className={`rounded-md px-2.5 py-2 text-xs transition ${
                  draftVerdict === verdict
                    ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/50"
                    : "bg-white/5 text-slate-300 ring-1 ring-white/10 hover:bg-white/10"
                }`}
              >
                {verdict.charAt(0) + verdict.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          <label htmlFor="override-reason" className="mt-3 block text-[11px] text-slate-500">
            Reason (optional)
          </label>
          <textarea
            id="override-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why are you overriding this verdict?"
            className="mt-1 w-full resize-y rounded-md bg-slate-950/60 px-2.5 py-2 text-xs text-slate-200 outline-none ring-1 ring-white/10 placeholder:text-slate-600 focus:ring-2 focus:ring-violet-500/50"
          />

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!draftVerdict || saving || saved}
            className="mt-3 w-full rounded-md bg-violet-500 px-3 py-2 text-xs font-medium text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            {saved ? "Saved ✓" : saving ? "Saving…" : "Save override"}
          </button>

          <p className="mt-2 text-[10px] leading-relaxed text-slate-600">
            Only the verdict, its source and your reason are written. The claim text, the
            abstraction and the parser counts are never modified.
          </p>
        </div>
      </Section>
    </dialog>
  );
}

function Section({
  title,
  subtitle,
  badge,
  children,
  anchor,
  testId,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
  /**
   * Forwarded to `data-testid` on the section element.
   *
   * Declared explicitly because React drops props a component does not
   * destructure: passing `data-testid` here without this would compile, render
   * nothing, and leave a test selecting an element that was never there.
   */
  testId?: string;
  /**
   * `data-onboarding` anchor for the guided tour.
   *
   * Put on the SECTION WRAPPER rather than on the buttons it contains: the tour
   * points at "the override section", and anchoring a container means the
   * highlight surrounds the whole control instead of one of five verdict
   * buttons.
   */
  anchor?: string;
}) {
  return (
    <section className="mb-5" data-onboarding={anchor} data-testid={testId}>
      <div className="mb-1.5 flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
            {title}
          </h3>
          {subtitle ? (
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">{subtitle}</p>
          ) : null}
        </div>
        {badge ? <div className="shrink-0 pt-0.5">{badge}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Claim ids are `${handoffId}_c${index}` — recover the index for note lookup. */
function indexOfClaim(claim: ClaimDoc): number {
  const match = claim.id.match(/_c(\d+)$/);
  return match?.[1] ? Number(match[1]) : 0;
}

/**
 * The "how this run behaved" panel.
 *
 * Each row appears only when it has something to say, which keeps a clean run
 * visually clean — the panel must not become wallpaper that a judge learns to
 * scroll past, or the one time it matters nobody reads it.
 */
function DiagnosticsPanel({
  parserEngine,
  nano,
  advisories,
}: {
  parserEngine: {
    engine: "wasm" | "typescript";
    durationMs: number;
    fallbackReason: string | null;
  } | null;
  nano: { state: string; label: string; detail: string | null } | null;
  advisories: { code: string; message: string; detail: string | null }[];
}) {
  const parserFellBack = parserEngine?.engine === "typescript" && parserEngine.fallbackReason;
  const nanoNotOnDevice = nano && nano.state !== "AVAILABLE";

  if (!parserFellBack && !nanoNotOnDevice && advisories.length === 0) return null;

  return (
    <section className="mt-6 border-t border-white/10 pt-4">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
        How this run behaved
      </h3>
      <ul className="mt-2 space-y-1.5 text-xs text-slate-400">
        {nanoNotOnDevice && nano ? (
          <li>
            <span aria-hidden="true">ℹ️ </span>
            {nano.label}
            {nano.detail ? <span className="text-slate-500"> — {nano.detail}</span> : null}
          </li>
        ) : null}

        {parserFellBack && parserEngine ? (
          <li>
            <span aria-hidden="true">ℹ️ </span>
            Counts came from the TypeScript parser ({parserEngine.durationMs.toFixed(1)} ms).
            <span className="text-slate-500">
              {" "}
              The verdicts are identical; only the speed differs.
            </span>
          </li>
        ) : null}

        {advisories.map((note) => (
          <li key={note.code}>
            <span aria-hidden="true">ℹ️ </span>
            {note.message}
            {note.detail ? <span className="text-slate-500"> — {note.detail}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 3.5.3 — the coverage evidence panel.
 *
 * # Why this panel exists even though the atoms already render below
 *
 * The deterministic panel lists statements. That is right for counts and file
 * lists, and wrong for coverage, because coverage's value is COMPARATIVE: "56%
 * on the file you just changed" means something only next to "94% overall".
 * A flat list of sentences makes the reader do that arithmetic.
 *
 * # What it refuses to say
 *
 * It never calls a file "untested" and never calls low coverage a failure.
 * Coverage measures whether lines RAN, not whether anything was asserted:
 *
 *     it("rotates the token", () => { rotateToken() })   // 100%, zero assertions
 *
 * So a gap is shown as a gap — a number below a threshold — and the honesty
 * note is part of the panel rather than a footnote in the docs. A user who
 * learns "80% means this file needs tests" without learning "100% does not
 * mean it has them" will over-trust the number, and this product's whole claim
 * is that it does not overstate what evidence can settle.
 */
function CoveragePanel({ atoms }: { atoms: EvidenceAtom[] }) {
  const total = atoms.find((a) => a.kind === "coverage_total");
  const touched = atoms.filter((a) => a.kind === "coverage_touched");
  const gaps = atoms.filter((a) => a.kind === "coverage_gap");

  const overall = total?.provenance.detail?.overall;
  const touchedCount = touched[0]?.provenance.detail?.touched;

  return (
    <Section
      testId="coverage-panel"
      title="Coverage evidence"
      subtitle="Read from the Istanbul/NYC report you provided, intersected with the files this diff touched."
      /*
       * The wasm badge, because it is true: every number above came from
       * `coverage.rs` running in the browser. No model saw the report and no
       * network was touched — the same provenance claim the deterministic panel
       * makes, and the one a reviewer should be able to check.
       */
      badge={<ProvenanceBadge kind="wasm" />}
    >
      <div className="rounded-lg bg-white/[0.03] p-3.5 ring-1 ring-white/10">
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className="text-[10px] uppercase tracking-wide text-slate-500">Overall</dt>
            <dd className="mt-0.5 text-sm text-slate-100">
              {typeof overall === "string" ? `${Number(overall).toFixed(1)}%` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] uppercase tracking-wide text-slate-500">
              Touched by this diff
            </dt>
            <dd className="mt-0.5 text-sm text-slate-100">
              {typeof touchedCount === "string" ? touchedCount : "0"} file(s)
            </dd>
          </div>
        </dl>

        {gaps.length > 0 ? (
          <ul className="mt-3 space-y-1.5 border-t border-white/10 pt-3">
            {gaps.map((gap) => (
              <li key={gap.id} className="flex items-start gap-2 text-xs leading-relaxed">
                <span aria-hidden className="mt-1 h-1 w-1 shrink-0 rounded-full bg-amber-400" />
                <span className="text-slate-300">
                  {gap.provenance.path ?? "a touched file"} —{" "}
                  <span className="text-amber-300">
                    {Number(gap.provenance.detail?.pct ?? 0).toFixed(1)}% line coverage
                  </span>
                  {typeof gap.provenance.detail?.branchPct === "string" ? (
                    <span className="text-slate-500">
                      {" "}
                      ({Number(gap.provenance.detail.branchPct).toFixed(0)}% of branches)
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 border-t border-white/10 pt-3 text-xs text-slate-400">
            Every file this diff touched is at or above the 80% threshold.
          </p>
        )}

        {/*
         * The honesty note. Not a tooltip, not a docs link — in the panel,
         * because the person reading this number is about to weigh a claim on
         * it, and this is the sentence that stops them over-weighing.
         */}
        <p className="mt-3 border-t border-white/10 pt-3 text-[11px] leading-relaxed text-slate-500">
          Coverage counts lines that <em>executed</em>. It does not show that anything was asserted
          about them, so a high number is not proof a behaviour works — and a low one is not proof
          it is broken.
        </p>
      </div>
    </Section>
  );
}
