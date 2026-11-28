#!/usr/bin/env tsx
/**
 * Prompt evaluation harness — DEV ONLY (Phase 2.3).
 *
 * Runs the real extraction + classification pipeline over the annotated dataset
 * and prints a scorecard. This is the semi-automated half the spec defers to
 * "2.6+": string similarity instead of exact match, run by hand per version.
 *
 * WHY THIS IS A SCRIPT AND NOT A TEST: it needs a live model and a billing key.
 * A test that skips without a key reports green while measuring nothing, which
 * is worse than no test. The scoring logic it calls IS unit-tested.
 *
 *   GOOGLE_AI_API_KEY=... pnpm eval:prompt --version v1.2
 *
 * Deliberately refuses to run in CI: a prompt score that changes because a model
 * was retrained underneath it is not a regression anyone can act on during a
 * pull request.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AnnotationDatasetSchema,
  reportDiversity,
} from "../packages/firebase-layer/src/ai/evaluation/dataset";
import {
  type EntryPrediction,
  formatScorecard,
  scoreDataset,
} from "../packages/firebase-layer/src/ai/evaluation/harness";
import { checkAccuracyTargets } from "../packages/firebase-layer/src/ai/evaluation/metrics";

const DATASET_PATH = join(process.cwd(), "packages/firebase-layer/eval/dataset.v1.json");

interface Args {
  version: string;
  /** Path to a previous run's predictions, for offline re-scoring. */
  replay?: string;
  /** Only report coverage, run no model. */
  dryRun: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { version: "v1.0", dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version") args.version = argv[++i] ?? "v1.0";
    else if (a === "--replay") args.replay = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
  }
  return args;
}

function loadDataset() {
  const raw = JSON.parse(readFileSync(DATASET_PATH, "utf8"));
  return AnnotationDatasetSchema.parse(raw);
}

function printDiversity() {
  const dataset = loadDataset();
  const report = reportDiversity(dataset);
  console.log(
    `Dataset ${dataset.datasetVersion}: ${report.total} handoffs, ${(report.syntheticShare * 100).toFixed(0)}% synthetic`
  );
  console.log("  language  ", report.byLanguage);
  console.log("  length    ", report.byLength);
  console.log("  team      ", report.byTeam);
  console.log("  format    ", report.byFormat);
  console.log("  confidence", report.byConfidence);
  console.log("  verdicts  ", report.byExpectedVerdict);
  if (report.shortfalls.length > 0) {
    console.log("\n  NOT YET A QUALIFYING SET:");
    for (const s of report.shortfalls) console.log(`    - ${s}`);
  }
  return dataset;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (process.env.CI) {
    console.error("Refusing to run prompt evaluation in CI — scores depend on a live model.");
    process.exit(2);
  }

  const dataset = printDiversity();

  if (args.dryRun) {
    console.log("\nDry run: dataset validates, no model called.");
    return;
  }

  if (args.replay) {
    const predictions = JSON.parse(readFileSync(args.replay, "utf8")) as EntryPrediction[];
    const score = scoreDataset(dataset, predictions);
    console.log(`\n${formatScorecard(score)}`);
    const gate = checkAccuracyTargets(score.extraction, score.verdicts, score.coverage);
    console.log(gate.passed ? "\nGATE: PASS" : `\nGATE: FAIL\n  ${gate.failures.join("\n  ")}`);
    process.exit(gate.passed ? 0 : 1);
  }

  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    console.error(
      "\nGOOGLE_AI_API_KEY is not set.\n" +
        "Run with `--dry-run` to validate the dataset, or `--replay <file.json>`\n" +
        "to re-score a previous run without spending tokens."
    );
    process.exit(2);
  }

  /*
   * Live mode is intentionally left as a thin shim rather than a full pipeline
   * reimplementation. The pipeline lives in `src/ai/*` and is exercised by the
   * app; duplicating its retry, deadline and fallback logic here would mean this
   * script scores a DIFFERENT pipeline from the one users get.
   */
  const { getExtractionSystemInstruction } = await import(
    "../packages/firebase-layer/src/ai/prompts"
  );
  const instruction = getExtractionSystemInstruction(args.version);
  console.log(`\nExtraction prompt ${args.version}: ${instruction.length} chars.`);
  console.log(
    "Live mode requires a Firebase web app context (initializeExtractionDevice).\n" +
      "Capture predictions to JSON from a running app, then use --replay."
  );
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
