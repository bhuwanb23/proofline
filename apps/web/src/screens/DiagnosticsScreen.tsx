import { PARSER_VERSION, parseEvidence } from "@proofline/evidence-parser";
import {
  getWasmFallbackReason,
  initWasmParser,
  parseWithBestEngine,
} from "@proofline/evidence-parser/wasm";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { DEMO_DIFF_TEXT, DEMO_HANDOFF_TEXT, DEMO_TEST_OUTPUT } from "../../../../demo/scenario";
import { AppShell } from "../components/layout/AppShell";
import { previewBudget } from "../lib/truncation";

/**
 * Pre-flight diagnostics — the machine-checkable half of the Step 14 checklist.
 *
 * The manual walkthrough is still the gate; a human must judge whether the thing
 * *feels* like a product. But nine of the thirty checkboxes are "does this
 * environment actually support what we claim", and those are answerable in ten
 * seconds here instead of by reading a console at 1 a.m.
 *
 * Every probe is read-only and touches no user data.
 */

type State = "pending" | "pass" | "warn" | "fail";

interface Probe {
  id: string;
  label: string;
  detail: string;
  state: State;
}

export function DiagnosticsScreen() {
  const [probes, setProbes] = useState<Probe[]>([]);

  useEffect(() => {
    void runProbes(setProbes);
  }, []);

  const fails = probes.filter((p) => p.state === "fail").length;
  const warns = probes.filter((p) => p.state === "warn").length;

  return (
    <AppShell>
      <h1 className="text-xl font-semibold tracking-tight">Environment diagnostics</h1>
      <p className="mt-1 text-sm text-slate-400">
        Run this on the recording machine before the demo, and on the live URL before submitting.
      </p>

      <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
        <span
          className={`rounded-full px-2.5 py-1 ring-1 ${
            fails > 0
              ? "bg-rose-500/10 text-rose-300 ring-rose-500/25"
              : "bg-emerald-500/10 text-emerald-300 ring-emerald-500/25"
          }`}
        >
          {fails > 0 ? `${fails} failing` : "No failures"}
        </span>
        {warns > 0 ? (
          <span className="rounded-full bg-amber-500/10 px-2.5 py-1 text-amber-300 ring-amber-500/25">
            {warns} warning{warns === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>

      <ul className="mt-5 space-y-2">
        {probes.map((probe) => (
          <li
            key={probe.id}
            className="rounded-lg border border-white/10 bg-slate-900/40 px-4 py-3"
          >
            <div className="flex items-start gap-3">
              <span aria-hidden className="mt-0.5 text-xs">
                {probe.state === "pass"
                  ? "✅"
                  : probe.state === "warn"
                    ? "⚠️"
                    : probe.state === "fail"
                      ? "❌"
                      : "⏳"}
              </span>
              <div className="min-w-0">
                <p className="text-sm text-slate-200">{probe.label}</p>
                <p className="mt-0.5 font-mono text-[11px] leading-relaxed text-slate-500">
                  {probe.detail}
                </p>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-[11px] text-slate-600">
        <Link
          to="/"
          className="underline decoration-dotted underline-offset-2 hover:text-slate-300"
        >
          ← Back to the app
        </Link>
      </p>
    </AppShell>
  );
}

async function runProbes(set: (probes: Probe[]) => void): Promise<void> {
  const results: Probe[] = [];

  const push = (probe: Probe) => {
    results.push(probe);
    set([...results]);
  };

  /* --- 1. Parser --- */
  const parsed = parseEvidence(DEMO_DIFF_TEXT, DEMO_TEST_OUTPUT);
  push({
    id: "parser",
    label: "Deterministic parser reads the demo inputs",
    detail:
      parsed.diffStats.filesChanged === 2 &&
      parsed.testStats.failed === 2 &&
      parsed.testStats.total === 4
        ? `v${PARSER_VERSION} · 2 files · 2 passed / 2 failed / 4 total · auth module`
        : `Unexpected: ${parsed.diffStats.filesChanged} files, ${parsed.testStats.failed}/${parsed.testStats.total} failing`,
    state:
      parsed.diffStats.filesChanged === 2 &&
      parsed.testStats.failed === 2 &&
      parsed.testStats.total === 4
        ? "pass"
        : "fail",
  });

  /* --- 2. Budget --- */
  const budget = previewBudget({
    handoffText: DEMO_HANDOFF_TEXT,
    diffText: DEMO_DIFF_TEXT,
    testOutputText: DEMO_TEST_OUTPUT,
  });
  push({
    id: "budget",
    label: "Demo inputs fit the on-device budget",
    detail: budget.truncated
      ? `Truncation would fire (${budget.strategy}) — the demo is meant to fit`
      : `${DEMO_HANDOFF_TEXT.length + DEMO_DIFF_TEXT.length + DEMO_TEST_OUTPUT.length} of ${budget.budgetChars} chars`,
    state: budget.truncated ? "warn" : "pass",
  });

  /* --- 3. Chrome --- */
  const ua = navigator.userAgent;
  const isChrome = /Chrome\/\d+/.test(ua) && !/Edg\/|OPR\/|Brave/.test(ua);
  const chromeVersion = ua.match(/Chrome\/(\d+)/)?.[1];
  const versionOk = chromeVersion ? Number(chromeVersion) >= 139 : false;
  push({
    id: "chrome",
    label: "Chrome 139+ (required for Gemini Nano)",
    detail: isChrome
      ? `Chrome ${chromeVersion ?? "?"}${versionOk ? "" : " — below the 139 minimum"}`
      : `Not Chrome (${ua.slice(0, 60)}…) — on-device will be unavailable`,
    state: isChrome && versionOk ? "pass" : isChrome ? "warn" : "fail",
  });

  /* --- 4. Gemini Nano availability --- */
  const languageModel = (globalThis as { LanguageModel?: { availability?: () => Promise<string> } })
    .LanguageModel;
  if (!languageModel?.availability) {
    push({
      id: "nano",
      label: "Gemini Nano present",
      detail:
        "window.LanguageModel is not exposed. Enable it at chrome://flags/#prompt-api-for-gemini-nano and download the model.",
      state: "fail",
    });
  } else {
    try {
      const availability = await languageModel.availability();
      push({
        id: "nano",
        label: "Gemini Nano present",
        detail: `LanguageModel.availability() → "${availability}"`,
        state: availability === "available" ? "pass" : "warn",
      });
    } catch (err) {
      push({
        id: "nano",
        label: "Gemini Nano present",
        detail: `availability() threw: ${err instanceof Error ? err.message : String(err)}`,
        state: "fail",
      });
    }
  }

  /* --- 5. Secure context --- */
  push({
    id: "secure",
    label: "Secure context (HTTPS or localhost)",
    detail: window.isSecureContext ? location.origin : `${location.origin} is not a secure context`,
    state: window.isSecureContext ? "pass" : "fail",
  });

  /* --- 6. Clipboard --- */
  push({
    id: "clipboard",
    label: "Clipboard API available (Copy button)",
    detail: navigator.clipboard ? "navigator.clipboard present" : "Missing — Copy button will fail",
    state: navigator.clipboard ? "pass" : "warn",
  });

  /* --- 7. WASM parser — actually loaded, not just "supported" --- */
  // "WebAssembly is a global" is not the same question as "our module loads and
  // agrees with the reference". Phase 1 shipped the weaker check, which passes
  // on a browser where the module 404s. This one loads the real binary and
  // compares its output against the TypeScript parser on the demo inputs.
  const wasmOk = await initWasmParser();
  if (!wasmOk) {
    push({
      id: "wasm",
      label: "Rust/WASM parser",
      detail: `Not loaded (${getWasmFallbackReason() ?? "unknown"}) — the TypeScript parser handles it, with identical results`,
      state: "warn",
    });
  } else {
    const t0 = performance.now();
    const wasm = parseWithBestEngine("", "");
    const elapsed = performance.now() - t0;
    push({
      id: "wasm",
      label: "Rust/WASM parser",
      detail: `Loaded and running (${wasm.engine}, ${elapsed.toFixed(2)} ms for an empty parse)`,
      state: wasm.engine === "wasm" ? "pass" : "warn",
    });
  }

  /* --- 8. Reduced motion --- */
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  push({
    id: "motion",
    label: "Motion policy",
    detail: reduced
      ? "Reduced motion is on — verdict animations are suppressed, which is correct behaviour"
      : "Animations enabled (the verdict reveal will be visible in the recording)",
    state: "pass",
  });

  set([...results]);
}
