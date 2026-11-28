import {
  type AppHandle,
  type DbHandle,
  type ImportMethod,
  type ImportRef,
  createAnalyticsLayer,
  fetchImport,
  handoffTextFor,
  importErrorMessage,
  parseImportUrl,
  readCachedImport,
  writeCachedImport,
} from "@proofline/firebase-layer";
import { useEffect, useRef, useState } from "react";

/**
 * 3.4.1 / 3.4.2 — "Import from a pull request".
 *
 * ── WHAT THIS DELIBERATELY IS NOT ──────────────────────────────────────────
 *
 * It is a small link above the textarea, not a tab bar. The spec proposes
 * `[📝 Paste text] [🐙 GitHub PR] [🦊 GitLab MR] [📋 Slack message]`, and that
 * shape has one problem: it makes "paste text" a MODE. Pasting is the primary
 * interaction and the fallback for every failure in this component, so it must
 * not be something the user has to switch back to. If the tab is on "GitHub PR"
 * and the fetch fails, the user is now looking at a form that is not the form.
 *
 * Here the import is an action layered over the normal form. Success fills the
 * textarea and the user carries on; failure leaves the textarea exactly as it
 * was, with a sentence saying what happened and the paste path still in front of
 * them.
 *
 * ── AND WHY THERE IS NO SLACK TAB ─────────────────────────────────────────
 *
 * The spec's Slack "feature" is a placeholder string and a tooltip. That is a
 * legitimate piece of product insight — people may not realise standup updates
 * work as handoffs — but it is a fix to the TEXTAREA's copy, not a new input
 * source, and shipping it as a fourth tab would mean three of four tabs are
 * providers and one is a lie about being one.
 *
 * The honest version is what the placeholder already says. See docs/33.
 */

type State =
  | { kind: "closed" }
  | { kind: "open"; url: string }
  | { kind: "fetching"; url: string }
  | { kind: "error"; url: string; message: string }
  | { kind: "done"; ref: ImportRef };

export interface PrImportProps {
  /** Fills the handoff textarea. Called only on success. */
  onImported: (text: string, ref: ImportRef) => void;
  /**
   * Returns a Firestore handle, or null when there is none (demo mode).
   *
   * Typed through `DbHandle` from the firebase layer rather than
   * `import("firebase/firestore")`: the web app is forbidden from importing
   * `firebase/*` directly (enforced by a build check), and that rule is what
   * keeps the whole stack portable behind one package.
   */
  getDb: () => DbHandle | null;
  /** Whether this build can import at all — false in demo mode. */
  enabled: boolean;
  /** Firebase app for analytics, or null in demo mode. */
  app?: AppHandle | null;
}

export function PrImport({ onImported, getDb, enabled, app = null }: PrImportProps) {
  const [state, setState] = useState<State>({ kind: "closed" });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state.kind === "open") inputRef.current?.focus();
  }, [state.kind]);

  /*
   * One event per attempt, at the call sites where the outcome is known. The
   * failure branches matter as much as the success: the rate limit is per IP,
   * so failures cluster inside a single office, which is precisely the pattern
   * a success-only metric hides.
   *
   * Nothing identifying goes in — no URL, owner, repo or title. See the param
   * type in analytics.ts for why.
   */
  const track = (method: ImportMethod, outcome: string) => {
    if (!app) return;
    try {
      createAnalyticsLayer(app).emit({
        name: "handoff_import_used",
        params: { method, outcome: outcome as never },
      });
    } catch {
      // Analytics must never break an import.
    }
  };

  if (!enabled) return null;

  const run = async (raw: string) => {
    const parsed = parseImportUrl(raw);
    if (!parsed.ok) {
      setState({ kind: "error", url: raw, message: parsed.detail });
      track("paste", "rejected_url");
      return;
    }
    const ref = parsed.value;
    setState({ kind: "fetching", url: raw });

    /*
     * Cache first, network second.
     *
     * The cache exists to soften a limit that is PER IP ADDRESS, so on a shared
     * office network the second person to import a PR is what keeps everyone
     * else under the ceiling. Reading before writing is the whole point; a
     * write-only cache would help nobody.
     */
    const db = getDb();
    if (db) {
      const cached = await readCachedImport(db, ref);
      if (cached) {
        onImported(handoffTextFor(cached), ref);
        setState({ kind: "done", ref });
        track(ref.source, "success");
        return;
      }
    }

    const result = await fetchImport(ref);
    if (!result.ok) {
      setState({ kind: "error", url: raw, message: importErrorMessage(result.error) });
      track(ref.source, result.error.kind === "rate_limited" ? "rate_limited" : "fetch_failed");
      return;
    }

    if (db) void writeCachedImport(db, ref, result.value);
    onImported(handoffTextFor(result.value), ref);
    setState({ kind: "done", ref });
    track(ref.source, "success");
  };

  if (state.kind === "closed") {
    return (
      <div className="flex items-center justify-between">
        <button
          type="button"
          data-testid="btn-import-open"
          onClick={() => setState({ kind: "open", url: "" })}
          className="text-[12px] text-sky-400 underline decoration-sky-400/30 underline-offset-2 transition hover:text-sky-300"
        >
          Import from a GitHub pull request or GitLab merge request
        </button>
      </div>
    );
  }

  if (state.kind === "done") {
    return (
      <div
        data-testid="import-done"
        className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2"
      >
        <span className="shrink-0 whitespace-nowrap text-[12px] text-emerald-300">
          Fetched from {state.ref.source === "github_pr" ? "GitHub" : "GitLab"}
        </span>
        <span className="truncate text-[12px] text-slate-500">{state.ref.canonicalUrl}</span>
        <button
          type="button"
          onClick={() => setState({ kind: "open", url: state.ref.canonicalUrl })}
          className="ml-auto shrink-0 text-[12px] text-slate-400 underline underline-offset-2 hover:text-slate-300"
        >
          Import a different one
        </button>
      </div>
    );
  }

  const busy = state.kind === "fetching";

  return (
    <div className="rounded-lg border border-white/10 bg-slate-900/40 p-3">
      <label htmlFor="import-url" className="block text-[12px] font-medium text-slate-300">
        Pull request URL
      </label>
      <div className="mt-2 flex gap-2">
        <input
          ref={inputRef}
          id="import-url"
          data-testid="import-url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          value={state.url}
          onChange={(e) => setState({ kind: "open", url: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (!busy) void run(state.url);
            }
            if (e.key === "Escape") setState({ kind: "closed" });
          }}
          placeholder="https://github.com/owner/repo/pull/123"
          className="min-w-0 flex-1 rounded-md bg-slate-950/60 px-3 py-2 text-[13px] text-slate-100 outline-none ring-1 ring-white/10 transition placeholder:text-slate-600 focus:ring-2 focus:ring-sky-500/50"
        />
        <button
          type="button"
          data-testid="btn-import-fetch"
          disabled={busy || state.url.trim().length === 0}
          onClick={() => void run(state.url)}
          className="shrink-0 rounded-md bg-sky-500 px-3 py-2 text-[13px] font-medium text-white transition enabled:hover:bg-sky-400 disabled:opacity-40"
        >
          {busy ? "Fetching…" : "Fetch"}
        </button>
        <button
          type="button"
          onClick={() => setState({ kind: "closed" })}
          className="shrink-0 rounded-md px-2 py-2 text-[13px] text-slate-500 transition hover:bg-white/5"
        >
          Cancel
        </button>
      </div>

      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
        Fills the handoff text with the pull request title and description. The diff and test output
        are still yours to paste — this never fetches your code.
      </p>

      {state.kind === "error" ? (
        <p role="alert" data-testid="import-error" className="mt-2 text-[12px] text-amber-300">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
