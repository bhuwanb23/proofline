/**
 * @proofline/ui
 *
 * Presentational components only. No data fetching, no Firebase, no business
 * logic — so the same components can later render in a side panel, a mobile
 * shell, or a marketing screenshot without dragging logic along.
 *
 * Phase 0 ships one component: the two badges the entire product pitch rests
 * on. Building them first forces the vocabulary to be right before any screen
 * depends on it.
 */

export * from "./tokens";
export * from "./VerdictBadge";
export * from "./RoutingBadge";
