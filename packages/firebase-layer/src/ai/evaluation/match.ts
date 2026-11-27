import type { AnnotationClaim } from "./dataset";

/**
 * String-similarity matching between extracted claims and ground truth.
 *
 * WHY NOT EXACT MATCH: two annotators reading the same handoff will not produce
 * byte-identical claim text, and neither will the model. Scoring exact equality
 * would measure wording luck and punish a correct extraction that normalises
 * punctuation. The spec calls for similarity "not exact match" from 2.6 onward;
 * doing it now costs nothing and makes the Phase 2 numbers comparable with the
 * ones Phase 6 will produce.
 *
 * WHY NOT EMBEDDINGS: this has to run offline in a dev script with no model
 * call and no network, and a similarity function that is itself a model would
 * make "the score dropped" undiagnosable. Token overlap is dumb, explainable,
 * and stable — which is what a regression metric needs.
 */

/** Words that carry no claim content and would inflate overlap. */
const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "i",
  "we",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "and",
  "or",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "as",
  "at",
  "by",
  "from",
  "so",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "should",
  "can",
  "could",
  "may",
  "might",
  "must",
  "my",
  "our",
  "all",
  "also",
  "just",
  "now",
  "then",
  "there",
  "here",
  "up",
  "out",
]);

/**
 * Crude stemmer.
 *
 * Not linguistically correct, but correctness is not the goal — CONSISTENCY is.
 * Both sides go through the same function, so "deploying" and "deployed" collide
 * without needing a dictionary, and the metric does not shift when a word list
 * is updated.
 */
function stem(word: string): string {
  for (const suffix of ["ing", "edly", "ed", "es", "s", "ly"]) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/** Content tokens, lowercased, stemmed, stopwords dropped. */
export function tokenize(text: string): Set<string> {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
  return new Set(raw.map(stem));
}

/**
 * Jaccard similarity over content tokens, 0..1.
 *
 * Symmetric on purpose: an extraction that adds six extra words and one that
 * omits six are equally different from the truth. Asymmetric measures were
 * tried and produce a metric that improves when the model gets more verbose.
 */
export function similarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / (ta.size + tb.size - shared);
}

/** Threshold above which an extracted claim is considered a match for a truth claim. */
export const MATCH_THRESHOLD = 0.5;

export interface MatchResult {
  /** Parallel to the predictions: index into `truth`, or null if unmatched. */
  predictionToTruth: (number | null)[];
  /** Parallel to `truth`: index into `predictions`, or null if missed. */
  truthToPrediction: (number | null)[];
  /** Similarity of each chosen pairing, for the debug log. */
  scores: number[];
}

/**
 * Greedy best-match, highest similarity first.
 *
 * Greedy rather than optimal (Hungarian) because the sets are small, the greedy
 * result on sets this size differs from optimal only in cases that are already
 * ambiguous, and an algorithm the reader cannot check by hand is a bad
 * instrument for a metric someone will argue about.
 */
export function matchClaims(predictions: string[], truth: AnnotationClaim[]): MatchResult {
  const candidates: { p: number; t: number; score: number }[] = [];

  for (let p = 0; p < predictions.length; p++) {
    for (let t = 0; t < truth.length; t++) {
      const score = similarity(predictions[p] as string, truth[t]?.text ?? "");
      if (score >= MATCH_THRESHOLD) candidates.push({ p, t, score });
    }
  }

  candidates.sort((x, y) => y.score - x.score);

  const predictionToTruth: (number | null)[] = predictions.map(() => null);
  const truthToPrediction: (number | null)[] = truth.map(() => null);
  const scores: number[] = [];

  for (const c of candidates) {
    if (predictionToTruth[c.p] !== null || truthToPrediction[c.t] !== null) continue;
    predictionToTruth[c.p] = c.t;
    truthToPrediction[c.t] = c.p;
    scores.push(c.score);
  }

  return { predictionToTruth, truthToPrediction, scores };
}
