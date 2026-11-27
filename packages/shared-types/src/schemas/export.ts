import { z } from "zod";

const IsoDate = z.string().datetime();

/**
 * A generated corrected handoff.
 *
 * The Markdown is produced by a pure function (`packages/core`), not by a
 * model, so an export is reproducible: the same claims and verdicts always
 * yield byte-identical Markdown. That matters for the benchmark in
 * docs/02-strategy.md — a diff of two exports is a meaningful test failure.
 */
export const ExportSchema = z.object({
  id: z.string().min(1),
  handoffId: z.string().min(1),
  markdown: z.string().min(1),
  claimCount: z.number().int().nonnegative(),
  supportedCount: z.number().int().nonnegative(),
  contradictedCount: z.number().int().nonnegative(),
  /** Claims a human overrode before export. */
  correctedCount: z.number().int().nonnegative().default(0),
  createdAt: IsoDate,
});

export type ExportDoc = z.infer<typeof ExportSchema>;
