import {
  callGenerateExport,
  getDb,
  getFirebaseApp,
  subscribeToClaims,
  subscribeToHandoff,
} from "@proofline/firebase-layer";
import type { ClaimDoc, HandoffDoc } from "@proofline/shared-types";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AppShell } from "../components/layout/AppShell";
import { buildReportMarkdown, claimsToReportClaims } from "../lib/export";

/**
 * Export screen.
 *
 * The Markdown is generated locally and shown immediately; a server-generated
 * copy is requested opportunistically and replaces it if it arrives. That
 * ordering is deliberate — see `lib/export.ts`. Cloud Functions need Blaze
 * billing, and a demo that dead-ends on the final click because a billing plan
 * is missing is a demo that fails for a reason unrelated to the product.
 */
export function ExportScreen() {
  const { handoffId } = useParams<{ handoffId: string }>();
  const navigate = useNavigate();
  const [handoff, setHandoff] = useState<HandoffDoc | null>(null);
  const [claims, setClaims] = useState<ClaimDoc[]>([]);
  const [serverMarkdown, setServerMarkdown] = useState<string | null>(null);
  const [serverStatus, setServerStatus] = useState<"idle" | "trying" | "ok" | "unavailable">(
    "idle"
  );
  const [copied, setCopied] = useState(false);

  const app = useMemo(() => getFirebaseApp(), []);
  const db = useMemo(() => getDb(app), [app]);

  useEffect(() => {
    if (!handoffId) return;
    const u1 = subscribeToHandoff(db, handoffId, setHandoff, () => undefined);
    const u2 = subscribeToClaims(db, handoffId, setClaims, () => undefined);
    return () => {
      u1();
      u2();
    };
  }, [db, handoffId]);

  const localMarkdown = useMemo(() => {
    if (!handoff) return "";
    return buildReportMarkdown(
      { title: handoff.title, createdAt: handoff.createdAt, claimCount: claims.length },
      claimsToReportClaims(claims)
    );
  }, [handoff, claims]);

  /* Opportunistic server export. Failure is expected on a Spark plan. */
  useEffect(() => {
    if (!handoffId || !handoff || claims.length === 0) return;
    let cancelled = false;

    (async () => {
      setServerStatus("trying");
      const result = await callGenerateExport(app, handoffId);
      if (cancelled) return;
      if (result && typeof result.markdown === "string") {
        setServerMarkdown(result.markdown);
        setServerStatus("ok");
      } else {
        setServerStatus("unavailable");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [app, handoffId, handoff, claims.length]);

  const markdown = serverMarkdown ?? localMarkdown;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  };

  const handleDownload = () => {
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `handoff-verification-${handoffId ?? "report"}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const corrected = claims.filter((c) => c.humanCorrected).length;

  return (
    <AppShell>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Corrected handoff</h1>
          <p className="mt-1 text-sm text-slate-400">
            {claims.length} claim{claims.length === 1 ? "" : "s"} verified
            {corrected > 0 ? ` · ${corrected} corrected by you` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="rounded-lg px-4 py-2 text-sm text-slate-200 ring-1 ring-white/10 transition hover:bg-white/5"
          >
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-400"
          >
            Download .md
          </button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="rounded-full bg-white/5 px-2.5 py-1 text-slate-400 ring-1 ring-white/10">
          {serverStatus === "ok"
            ? "Authoritative copy generated server-side"
            : serverStatus === "unavailable"
              ? "Generated in this browser — server export unavailable"
              : "Generating…"}
        </span>
        {serverStatus === "unavailable" ? (
          <span className="text-slate-500">
            Cloud Functions require the Blaze plan. The report below is complete and correct; it
            simply was not countersigned by the server.
          </span>
        ) : null}
      </div>

      <div className="rounded-xl border border-white/10 bg-slate-900/40">
        <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap p-5 font-mono text-[12px] leading-relaxed text-slate-300">
          {markdown || "Loading…"}
        </pre>
      </div>

      <button
        type="button"
        onClick={() => navigate(`/verify/${handoffId}`)}
        className="mt-4 text-[11px] text-slate-500 underline decoration-dotted underline-offset-2 hover:text-slate-300"
      >
        ← Back to claims
      </button>
    </AppShell>
  );
}
