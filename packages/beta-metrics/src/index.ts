export * from "./agreement.js";
/**
 * @proofline/beta-metrics — Phase 3's measurement instrument.
 *
 * Pure functions from an event stream to the four beta metrics, and from those to
 * the go/no-go decision. No Firebase, no I/O, no clock reads: every function takes
 * its data and its time as arguments, so a cohort can be replayed and the numbers
 * do not move.
 *
 * The point of separating this from the app is that the DECISION must be
 * reproducible. If the go/no-go lives in a dashboard query, then the decision is
 * whatever the query said on the day someone looked.
 */
export * from "./events.js";
export * from "./metrics.js";
export * from "./accuracy.js";
export * from "./decision.js";
export * from "./screening.js";
export * from "./verdict-feedback.js";
export * from "./override-rate.js";
export * from "./phase3-gate.js";
export * from "./segmentation.js";
export * from "./pmf-gate.js";
export * from "./aha.js";
export * from "./weekly-summary.js";
export * from "./escalation-thresholds.js";
export * from "./failure-taxonomy.js";
export * from "./golden-set.js";
export * from "./pmf-measurement.js";
