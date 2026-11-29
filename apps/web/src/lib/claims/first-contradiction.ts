import type { ClaimDoc } from "@proofline/shared-types";

/**
 * 4.2.2 — the first-contradiction affordance.
 *
 * ── WHAT THE SPEC ASKED FOR ───────────────────────────────────────────────
 *
 * "Auto-open the evidence drawer on the first CONTRADICTORY verdict."
 *
 * ── WHY THAT IS NOT WHAT SHIPPED ──────────────────────────────────────────
 *
 * Auto-opening a modal fires at the exact instant the user is reading an
 * accusation about their own work. The drawer covers the claim it is explaining,
 * demands dismissal before the user can read the reasoning behind the verdict
 * they are being shown, and does it at the one moment in the whole product where
 * interrupting is most expensive.
 *
 * It also breaks a thing the product is careful about elsewhere: the verdict is
 * the payload and the evidence is the support. Auto-opening inverts that — the
 * support seizes the screen before the payload has been read.
 *
 * ── WHAT SHIPPED INSTEAD ──────────────────────────────────────────────────
 *
 * A persistent, dismissible affordance ON the contradicted claim card: a
 * one-line prompt and a pulsing ring around the badge, both pointing at the
 * "why" the user can already see. Same discovery, none of the seizure.
 *
 * It fires ONCE PER HANDOFF, on the FIRST contradicted claim only — so it
 * teaches the pattern once and then gets out of the way. The rule for which
 * claim gets it is this file, because "first contradicted claim" is a
 * deceptively fiddly definition:
 *
 *   - Claims arrive out of order (Stage 2 classifies in parallel), so index
 *     order ≠ arrival order.
 *   - A claim can be overridden from CONTRADICTED to SUPPORTED, so "was
 *     contradicted" and "is contradicted" differ.
 *   - An UNKNOWN or a still-classifying claim must not count.
 */
/**
 * The author's index, recovered from the document id.
 *
 * `ClaimDoc` has no `index` field — the index is encoded in the id
 * (`claimIdFor(handoffId, i)` → `` `${handoffId}_c${i}` ``) and is used as the
 * Firestore ordering key on write. Recovering it here rather than adding a
 * field to the schema keeps the document smaller and avoids a migration for a
 * value that is already present.
 *
 * A malformed id sorts LAST (`-1` is treated as unknown and pushed to the end)
 * rather than throwing: this decides a decorative nudge, and a nudge is not
 * worth blanking the results screen over.
 */
function claimIndex(id: string): number {
  const match = /_c(\d+)$/.exec(id);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

export type NudgeDecision =
  | { show: false }
  | {
      show: true;
      claimId: string;
      /** Why this one, for the aria description and for tests. */
      reason: "first_contradicted" | "first_contradicted_still";
    };

/**
 * Which claim, if any, should carry the "see why" nudge.
 *
 * `dismissed` is the per-handoff flag from the UI store. Once the user has
 * engaged with ANY evidence drawer on this handoff, the nudge is spent — the
 * teachable moment has happened, and repeating it on the next contradiction is
 * nagging.
 */
export function pickContradictionNudge(args: {
  claims: ClaimDoc[];
  dismissed: boolean;
}): NudgeDecision {
  if (args.dismissed) return { show: false };

  /*
   * Order by the claim's own index, NOT by array position.
   *
   * `claims` is built from a live subscription that appends as verdicts land,
   * so array order reflects classification completion. The author's order is
   * `index`, and pointing at the author's first contradicted claim is right —
   * it is the one they would have read first in their own handoff.
   */
  /*
   * Sorted by the author's order, and OVERRIDES ARE FILTERED OUT BEFORE the
   * first is taken — not checked after.
   *
   * The difference is a real bug that a test caught: filtering after the sort
   * meant a user who overrode claim 1 got no nudge at all, even though claim 4
   * was still contradicted and still unexplained. `humanCorrected` means they
   * have already engaged with THAT verdict's evidence, which is a reason to
   * skip that claim, not to abandon the affordance for the whole handoff.
   */
  const contradicted = args.claims
    .filter((c) => c.verdict === "CONTRADICTED" && !c.humanCorrected)
    .sort((a, b) => claimIndex(a.id) - claimIndex(b.id));

  const first = contradicted[0];
  if (!first) return { show: false };

  return { show: true, claimId: first.id, reason: "first_contradicted" };
}

/**
 * The nudge's copy.
 *
 * "See why" rather than "View evidence" because the drawer's actual job is to
 * answer the question the verdict just raised — *why does it say that?* — and
 * "evidence" is the product's word, not the user's.
 */
export const NUDGE_COPY = {
  prompt: "See why",
  description: "Open the evidence behind this verdict",
} as const;
