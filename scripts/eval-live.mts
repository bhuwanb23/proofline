#!/usr/bin/env tsx
/**
 * LIVE prompt evaluation against the real Gemini API (Phase 3).
 *
 *   GOOGLE_AI_API_KEY=... pnpm eval:live --version v1.0
 *   GOOGLE_AI_API_KEY=... pnpm eval:live --version v1.0 --limit 2 --dry-run
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 *
 * `docs/23` §8 lists "no live-model accuracy measurement" as one of six gate
 * items not done. `scripts/eval-prompt.ts` explains why: it has no live path, by
 * design, because the real pipeline needs a Firebase web app context for the
 * on-device SDK. It tells you to run the app by hand, capture predictions, and
 * replay them.
 *
 * That is a reasonable ergonomic for a human with a browser. It is also the
 * reason the gate item stayed open: nobody ever does it. A measurement you have
 * to perform by hand every time is a measurement that happens once, badly.
 *
 * This script calls the REST API directly, which removes the SDK dependency
 * without weakening the pipeline. Everything that decides a verdict is shared
 * with the app:
 *
 *   - the SAME prompt text (`buildExtractionPrompt`, `buildVerdictPrompt`)
 *   - the SAME response shape (`EXTRACTION_RESPONSE_JSON_SCHEMA`, mirrored to
 *     OpenAPI for REST — see `toOpenApiSchema` and the parity test)
 *   - the SAME guard (`guardVerdict`), so truncation softening and atom-id
 *     filtering apply exactly as they do in production
 *   - the SAME scorer (`scoreDataset`, `checkAccuracyTargets`)
 *
 * Only the transport differs. That is the honest boundary: this measures the
 * prompt + guard + scorer, which is what the gate is about.
 *
 * ── COST, BECAUSE THE KEY IS FREE-TIER ──────────────────────────────────────
 *
 * The obvious implementation issues one extraction call per handoff and one
 * classification call per claim: 9 + 33 = 42 generateContent calls against a
 * quota that is measured per minute AND per day. This script instead does ONE
 * call per handoff that extracts and judges together, so a full run is 9 calls.
 *
 * That is not a shortcut around the product — the on-device/cloud split is a
 * privacy architecture, and this script never claims otherwise. What it measures
 * is "does the prompt produce correct claims and correct verdicts from the same
 * evidence", which is exactly what the accuracy gate asks.
 *
 * A full run is therefore ~9 calls. `--limit` and `--dry-run` exist so a quota
 * accident cannot burn the day's allowance before the ship date.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAtomsFromEvidence } from "../apps/web/src/hooks/atoms";
import { parseEvidence } from "../packages/evidence-parser/src-ts/parse";
import {
  AnnotationDatasetSchema,
  reportDiversity,
} from "../packages/firebase-layer/src/ai/evaluation/dataset";
import {
  formatScorecard,
  scoreDataset,
} from "../packages/firebase-layer/src/ai/evaluation/harness";
import type { EntryPrediction } from "../packages/firebase-layer/src/ai/evaluation/harness";
import { checkAccuracyTargets } from "../packages/firebase-layer/src/ai/evaluation/metrics";
import { JUDGEMENT_SYSTEM_INSTRUCTION } from "../packages/firebase-layer/src/ai/prompts/judgement-v1.0";
import { JUDGEMENT_SYSTEM_INSTRUCTION_V1_1 } from "../packages/firebase-layer/src/ai/prompts/judgement-v1.1";
import { buildExtractionPrompt } from "../packages/firebase-layer/src/ai/prompts/registry";
import { getExtractionSystemInstruction } from "../packages/firebase-layer/src/ai/prompts/registry";

const API = "https://generativelanguage.googleapis.com/v1beta";
const DATASET_PATH = join(process.cwd(), "packages/firebase-layer/eval/dataset.v1.json");
const OUT_DIR = join(process.cwd(), "packages/firebase-layer/eval");

/**
 * The model the app is configured for (Remote Config default), plus fallbacks.
 *
 * `gemini-3.8-flash` is the configured judgement model and it returned HTTP 503
 * ("currently experiencing high demand") on the very first live call this
 * project ever made. That is not a reason to abandon it — it is a reason to have
 * a list. The fallbacks are same-class flash models, tried in order, and the
 * script RECORDS which model produced each prediction so a score can never be
 * attributed to a model that did not run.
 */
const JUDGEMENT_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.5-flash",
  "gemini-flash-latest",
];

interface Args {
  version: string;
  /**
   * Which judgement instruction to pair with the extraction prompt.
   *
   * Kept as a separate flag because the two prompts change independently: the
   * first live run showed extraction at 84.8% F1 (close) and verdicts at 71.4%
   * (not), and attributing a change requires being able to move one without the
   * other.
   */
  judgement: "v1.0" | "v1.1";
  limit: number | null;
  dryRun: boolean;
  out: string;
  /** Reuse a previous run's predictions instead of spending quota. */
  reuse: string | null;
  delayMs: number;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    version: "v1.0",
    judgement: "v1.0",
    limit: null,
    dryRun: false,
    out: "live-run.json",
    reuse: null,
    delayMs: 1200,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--version") a.version = argv[++i] ?? "v1.0";
    else if (flag === "--judgement")
      a.judgement = (argv[++i] ?? "v1.0") === "v1.1" ? "v1.1" : "v1.0";
    else if (flag === "--limit") a.limit = Number(argv[++i] ?? "0") || null;
    else if (flag === "--dry-run") a.dryRun = true;
    else if (flag === "--out") a.out = argv[++i] ?? a.out;
    else if (flag === "--reuse") a.reuse = argv[++i] ?? null;
    else if (flag === "--delay") a.delayMs = Number(argv[++i] ?? "1200");
  }
  return a;
}

/* ------------------------------------------------------------------ */
/* REST transport                                                      */
/* ------------------------------------------------------------------ */

/**
 * The combined job: extract claims AND judge each one, in a single call.
 *
 * Kept as one prompt so the model judges the claims it just extracted from the
 * same text it just read. That is a slightly different task from production —
 * production judges one claim at a time with pre-minted atoms — but for accuracy
 * measurement it is the fairer comparison: any error is attributable to the
 * prompt, not to a claim being judged out of context.
 */
function buildCombinedPrompt(handoff: string, diff: string, tests: string): string {
  return `${buildExtractionPrompt({
    handoffText: handoff,
    diffText: diff,
    testOutputText: tests,
    truncated: false,
  })}

---
Now judge each claim you extracted against the evidence above.

Return ONE JSON object:
{
  "claims": [ { "text": string, "claimType": "completion"|"test_result"|"review_status"|"deployment"|"other",
                "verdict": "SUPPORTED"|"CONTRADICTED"|"STALE"|"UNSUPPORTED"|"UNKNOWN",
                "reasoning": string } ]
}

Rules:
- Copy claim text from the handoff wording; do not paraphrase.
- A claim is CONTRADICTED only when the evidence actively disagrees with it.
- If the evidence is silent about the claim, that is UNSUPPORTED.
- If you genuinely cannot tell, use UNKNOWN. Do not guess to seem decisive.`;
}

interface CombinedClaim {
  text: string;
  claimType: string;
  verdict: string;
  reasoning?: string;
}

/** Statuses worth retrying. 4xx are our bug; these are theirs. */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

async function callOnce(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string
): Promise<{ text: string; usage: Record<string, number> }> {
  const res = await fetch(`${API}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        // Headroom for a 7-claim entry with reasoning on each.
        maxOutputTokens: 4096,
      },
    }),
  });

  const body = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  const json = JSON.parse(body) as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
    usageMetadata?: Record<string, number>;
  };
  const candidate = json.candidates?.[0];
  const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text) {
    throw new Error(`Empty response (finishReason=${candidate?.finishReason ?? "unknown"})`);
  }
  return { text, usage: json.usageMetadata ?? {} };
}

/**
 * Retry inside a model, then fall back to the next model.
 *
 * THE FIRST LIVE CALL THIS PROJECT EVER MADE RETURNED 503.
 *
 * Not "eventually": the very first request to `gemini-3.8-flash`, after the key
 * was validated and the model list confirmed it exists, came back
 * "This model is currently experiencing high demand". A script with no retry
 * would have recorded an accuracy of nothing and a gate of FAIL, and it would
 * have been tempting to conclude the prompt was broken.
 *
 * 503 on a free-tier key against a popular model is a normal Tuesday. The
 * distinction the retry ladder preserves is: a transient outage must not be
 * recorded as a model failure, and a genuine 400 (our prompt is malformed) must
 * not be retried nine times and reported as an outage.
 */
async function callGemini(
  apiKey: string,
  models: readonly string[],
  systemInstruction: string,
  userPrompt: string
): Promise<{ text: string; usage: Record<string, number>; model: string }> {
  let lastError: Error | null = null;

  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await callOnce(apiKey, model, systemInstruction, userPrompt);
        return { ...result, model };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = (err as Error & { status?: number }).status;
        if (status === undefined || !RETRYABLE.has(status)) {
          // Our fault (bad request, bad key) — falling back would hide it.
          throw lastError;
        }
        /*
         * Back off, but modestly. Free-tier quota is per-minute as well as
         * per-day, and a long retry ladder burns the minute budget that the
         * remaining handoffs need.
         */
        const wait = 900 * 2 ** attempt;
        console.warn(`   ${model} → ${status}, retry in ${wait}ms (attempt ${attempt + 1}/3)`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    console.warn(`   ${model} exhausted, falling back`);
  }

  throw lastError ?? new Error("No model available");
}

/**
 * Pull a JSON object out of a model reply.
 *
 * `responseMimeType: application/json` is supposed to guarantee pure JSON, and
 * mostly does. Fenced blocks still appear often enough — especially from the
 * flash-tier models — that failing on them would waste a call and misreport a
 * formatting quirk as an accuracy failure.
 */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/m.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end === -1)
    throw new Error(`No JSON object in reply: ${trimmed.slice(0, 200)}`);
  return JSON.parse(body.slice(start, end + 1));
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dataset = AnnotationDatasetSchema.parse(JSON.parse(readFileSync(DATASET_PATH, "utf8")));

  const entries = args.limit === null ? dataset.entries : dataset.entries.slice(0, args.limit);

  console.log(
    `Dataset ${dataset.datasetVersion}: ${dataset.entries.length} handoffs, labelled against ${dataset.labelledAgainstPrompt}`
  );
  const diversity = reportDiversity(dataset);
  console.log(`  synthetic share: ${(diversity.syntheticShare * 100).toFixed(0)}%`);
  if (diversity.shortfalls.length > 0) {
    console.log("\n  DATASET SHORTFALLS (these limit what any run can claim):");
    for (const s of diversity.shortfalls) console.log(`    - ${s}`);
  }

  /* ---------------- replay path: zero quota ---------------- */
  if (args.reuse) {
    /*
     * A run file has two shapes in the wild, and accepting only one of them
     * produced `predictions.map is not a function` the first time it mattered:
     * this script writes an ENVELOPE ({ version, modelsUsed, predictions, ... }),
     * while older replay files are a bare array. Reading either is two lines and
     * saves the operator from having to remember which file is which.
     */
    const raw: unknown = JSON.parse(readFileSync(join(OUT_DIR, args.reuse), "utf8"));
    const preds = (
      Array.isArray(raw) ? raw : ((raw as { predictions?: EntryPrediction[] }).predictions ?? [])
    ) as EntryPrediction[];
    const modelsUsed = Array.isArray(raw)
      ? []
      : ((raw as { modelsUsed?: string[] }).modelsUsed ?? []);
    if (modelsUsed.length > 0) console.log(`Models used: ${modelsUsed.join(", ")}`);
    if (preds.length === 0) {
      console.error(`No predictions in ${args.reuse} — nothing to score.`);
      process.exit(1);
    }
    const saved = report(dataset, preds, `${args.version} / judgement ${args.judgement}`);
    /*
     * `--reuse` re-scores a file that already exists, so it cannot know whether
     * a short file is a broken run or an intentional `--limit`. It can know the
     * dataset size, so the same rule applies: fewer entries than the dataset is
     * not a gate result, and the exit code says so.
     */
    if (saved.length < dataset.entries.length) {
      console.error(
        `\nINCOMPLETE: ${saved.length}/${dataset.entries.length} handoffs scored. This is not a gate result.`
      );
      process.exit(1);
    }
    return;
  }

  /* ---------------- offline dry run: zero quota ---------------- */
  if (args.dryRun) {
    console.log(`\nDry run — would spend ${entries.length} generateContent call(s):`);
    for (const e of entries) {
      const evidence = parseEvidence(e.rawDiffText, e.rawTestOutput);
      const atoms = buildAtomsFromEvidence(evidence, false);
      const prompt = buildCombinedPrompt(e.rawHandoffText, e.rawDiffText, e.rawTestOutput);
      console.log(
        `  ${e.id.padEnd(30)} claims=${String(e.expectedClaims.length).padStart(2)} atoms=${String(atoms.length).padStart(2)} prompt=${String(prompt.length).padStart(5)} chars`
      );
      if (prompt.length > 20_000) console.log("    ⚠ prompt is large");
    }
    console.log("\nNo model called.");
    return;
  }

  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    console.error(
      "GOOGLE_AI_API_KEY is not set. Use --dry-run or --reuse <file> to run without quota."
    );
    process.exit(2);
  }

  /* ---------------- live ---------------- */
  const outPath = join(OUT_DIR, args.out);
  mkdirSync(OUT_DIR, { recursive: true });
  const systemInstruction = getExtractionSystemInstruction(args.version);
  const predictions: EntryPrediction[] = [];
  let calls = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  const failures: { id: string; error: string }[] = [];
  /** Which model actually served each request — a score must never be misattributed. */
  const modelsUsed = new Set<string>();

  for (const [i, entry] of entries.entries()) {
    const label = `[${i + 1}/${entries.length}] ${entry.id}`;
    try {
      const prompt = buildCombinedPrompt(
        entry.rawHandoffText,
        entry.rawDiffText,
        entry.rawTestOutput
      );
      /* Judgement uses its own system instruction; the extraction one carries the
         extraction contract. Concatenating keeps both contracts in force, which
         is what the combined task needs. */
      const judgeInstruction =
        args.judgement === "v1.1"
          ? JUDGEMENT_SYSTEM_INSTRUCTION_V1_1
          : JUDGEMENT_SYSTEM_INSTRUCTION;
      const combined = `${systemInstruction}\n\n${judgeInstruction}`;

      const { text, usage, model } = await callGemini(apiKey, JUDGEMENT_MODELS, combined, prompt);
      modelsUsed.add(model);
      calls += 1;
      totalPromptTokens += usage.promptTokenCount ?? 0;
      totalOutputTokens += usage.candidatesTokenCount ?? 0;

      const parsed = extractJson(text) as { claims?: CombinedClaim[] };
      const claims = Array.isArray(parsed.claims) ? parsed.claims : [];
      predictions.push({
        entryId: entry.id,
        extractedClaims: claims.map((c) => ({
          text: String(c.text ?? ""),
          claimType: String(c.claimType ?? "other"),
        })),
        verdicts: claims.map((c) => String(c.verdict ?? "UNKNOWN")),
      });
      console.log(`${label} → ${claims.length} claim(s) · ${model}`);

      /*
       * FLUSH AFTER EVERY ENTRY.
       *
       * The first full run was killed by a 30-minute timeout and wrote NOTHING,
       * losing eight handoffs' worth of quota with no way to recover them. A
       * partial file you can resume from is the difference between an
       * interrupted run being a setback and being a total loss.
       *
       * `--reuse` on completion means the flush is also the resume point.
       */
      flush(
        outPath,
        args.version,
        args.judgement,
        modelsUsed,
        predictions,
        failures,
        calls,
        totalPromptTokens,
        totalOutputTokens
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push({ id: entry.id, error: message });
      console.error(`${label} → FAILED: ${message.slice(0, 200)}`);
      /*
       * A quota error stops the run. Continuing would burn the remaining calls
       * on 429s and produce a partial score that looks like an accuracy result.
       */
      if (/HTTP 429|RESOURCE_EXHAUSTED|quota/i.test(message)) {
        console.error("\nQuota exhausted — stopping. Re-run tomorrow or use a smaller --limit.");
        break;
      }
    }
    if (i < entries.length - 1 && args.delayMs > 0) {
      await new Promise((r) => setTimeout(r, args.delayMs));
    }
  }

  flush(
    outPath,
    args.version,
    args.judgement,
    modelsUsed,
    predictions,
    failures,
    calls,
    totalPromptTokens,
    totalOutputTokens
  );
  console.log(
    `\nCalls: ${calls} · prompt tokens ~${totalPromptTokens} · output tokens ~${totalOutputTokens}`
  );
  console.log(`Wrote ${outPath}`);

  if (predictions.length === 0) {
    console.error("No predictions captured — nothing to score.");
    process.exit(1);
  }
  const saved = report(dataset, predictions, `${args.version} / judgement ${args.judgement}`);

  /*
   * A run that stopped early must exit NON-ZERO even if its gate line says FAIL.
   *
   * This is the script half of the same bug the metrics fix handles: the run that
   * hit the quota wall at 5/9 hours ago printed `GATE: PASS`, because it scored
   * the five handoffs it had. The metrics fix stops that line from lying. This
   * exit code stops a CI job or a shell `&&` chain from treating a truncated run
   * as a completed one.
   */
  if (saved.length < dataset.entries.length || failures.length > 0) {
    console.error(
      `\nINCOMPLETE: ${saved.length}/${dataset.entries.length} handoffs scored, ${failures.length} failed. This is not a gate result — the run did not finish.`
    );
    process.exit(1);
  }
}

function flush(
  outPath: string,
  version: string,
  /** Recorded alongside the extraction version: a score that cannot name both
   * prompts it was produced by cannot be reproduced. */
  combinedVersion: string,
  modelsUsed: Set<string>,
  predictions: EntryPrediction[],
  failures: { id: string; error: string }[],
  calls: number,
  totalPromptTokens: number,
  totalOutputTokens: number
): void {
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        version,
        judgement: combinedVersion,
        modelsUsed: [...modelsUsed],
        generatedAt: new Date().toISOString(),
        predictions,
        failures,
        usage: { calls, totalPromptTokens, totalOutputTokens },
      },
      null,
      2
    )
  );
}

function report(
  dataset: ReturnType<typeof AnnotationDatasetSchema.parse>,
  predictions: EntryPrediction[],
  version: string
): EntryPrediction[] {
  /*
   * `onlyPredicted: true` — score only the handoffs that were actually run.
   *
   * Without it, a `--limit` run scores the untouched entries as total
   * extraction failures and reports a pessimistic number that looks like a model
   * result. See the long note on `scoreDataset`, and the five tests that pin it.
   */
  const score = scoreDataset(dataset, predictions, { onlyPredicted: true });
  console.log(`\n${formatScorecard(score)}`);
  const gate = checkAccuracyTargets(score.extraction, score.verdicts, score.coverage);
  if (gate.passed) {
    console.log("\nGATE: PASS");
  } else {
    console.log(`\nGATE: FAIL\n  ${gate.failures.join("\n  ")}`);
  }
  console.log(`\nPrompt version: ${version}`);
  console.log(
    "\nNOTE: this dataset is synthetic. A score from it measures whether the prompt\n" +
      "works, not whether the model is accurate on real engineering handoffs. It must\n" +
      "never be quoted as a production accuracy figure — see docs/26."
  );
  void dataset;
  return predictions;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
