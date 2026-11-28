/**
 * The beta application screening form (spec 3.1.2).
 *
 * Principle 2: recruit for feedback quality, not headcount. The form is the only
 * thing standing between "50 teams" and "50 teams who will tell us nothing", so the
 * scoring is code rather than a person's judgement in an inbox. Coding it also makes
 * the filter auditable: if Wave 3 retention is bad, the first question is whether
 * the filter held.
 *
 * THE SCORING IS THE SPEC'S, INCLUDING THE PART THAT IS UNCOMFORTABLE
 *
 * Five criteria, 0–5. Accept at 4–5, waitlist at 3, decline below 3. That means a
 * team that has every operational signal (right size, right CI, right role) but
 * cannot name a specific handoff failure is declined. That is the correct call and
 * it is not obvious, so it is spelled out here: a team that cannot remember the pain
 * is a team that will not feel the value, and will churn politely.
 */

export interface Application {
  teamId: string;
  /** Q1: how many developers on the team. */
  teamSize: number;
  /** Q2: PRs merged per week across the team. */
  prsPerWeek: number;
  /** Q3: CI system. */
  ci: "github_actions" | "circleci" | "jenkins" | "other" | "none";
  /** Q4: host. Bitbucket is flagged — no diff import yet (see below). */
  host: "github" | "gitlab" | "bitbucket";
  /** Q5: the specific failure they remember. The most important signal. */
  failureStory: string;
  /** Q6: channel, for tracking which recruitment channel works. */
  channel: string;
  /** Q7: role. */
  role: "tech_lead" | "senior_engineer" | "engineering_manager" | "cto" | "junior";
}

export interface ScreeningResult {
  score: number;
  maxScore: 5;
  decision: "accept" | "waitlist" | "decline";
  /** One line per criterion, so a decline can be explained. */
  reasons: { criterion: string; passed: boolean; detail: string }[];
  /**
   * Non-scoring warnings. A warning never changes the score; it changes what
   * onboarding has to say. Kept separate so "flagged" is never confused with
   * "rejected" — that distinction is where filters become unfair.
   */
  warnings: string[];
}

/**
 * A failure story counts only if it is SPECIFIC.
 *
 * The form asks for 2–3 sentences minimum. Length alone is a bad proxy — someone
 * can write three vague sentences — so the check requires a minimum length AND at
 * least one concrete marker: a named thing (a module, PR, feature), a number, or a
 * consequence. Absent all of those, the answer is "it's just annoying sometimes",
 * which is a team that has not felt the problem hard enough to change behaviour.
 */
export function hasSpecificFailureStory(story: string): boolean {
  const trimmed = story.trim();
  /*
   * 25 characters, not 40. A test caught the original number rejecting "We rolled
   * back a release because of it." — 39 characters, and as specific a statement of
   * felt pain as the form is going to get. The length gate exists only to reject
   * "no" and "dunno"; the CONCRETE-MARKER check below is what does the real work,
   * so the length floor should be as low as it can be without admitting one word.
   */
  if (trimmed.length < 25) return false;

  // Rough it is, and rough is right: this gates a human review, it does not replace
  // one. Cheap-and-wrong in the permissive direction costs an hour of reading; in
  // the strict direction it silently drops a good team.
  const concrete =
    /\b(PR|pull request|branch|merge|ticket|issue|story|sprint)\b/i.test(trimmed) ||
    /\b[a-z0-9_/-]+\.(ts|js|py|go|rs|java|rb|php|cs)\b/i.test(trimmed) ||
    /\b\d+\b/.test(trimmed) ||
    /\b(broke|failed|regression|outage|rework|rewrote|rolled back|hotfix|incident)\b/i.test(
      trimmed
    );

  return concrete;
}

export function screen(application: Application): ScreeningResult {
  const reasons: ScreeningResult["reasons"] = [];
  const warnings: string[] = [];
  let score = 0;

  /* Q1 — team size. Built for 3–15; useful to 50. */
  const sizeOk = application.teamSize >= 3 && application.teamSize <= 50;
  if (sizeOk) score += 1;
  reasons.push({
    criterion: "team_size",
    passed: sizeOk,
    detail: `${application.teamSize} developer(s); ICP is 3–50 (primary 5–15).`,
  });

  /* Q2 — enough handoffs to form a habit. */
  const prsOk = application.prsPerWeek >= 5;
  if (prsOk) score += 1;
  reasons.push({
    criterion: "pr_volume",
    passed: prsOk,
    detail: `${application.prsPerWeek} PRs/week; 5+ needed for repeat usage rather than a one-off try.`,
  });

  /* Q3 — CI producing parseable test output. */
  const ciOk = application.ci === "github_actions" || application.ci === "circleci";
  if (ciOk) score += 1;
  else if (application.ci === "jenkins" || application.ci === "other") {
    warnings.push(
      `CI is "${application.ci}": test output is present but format support is best for GitHub Actions and CircleCI. Expect a "no_test_counts" advisory on first runs.`
    );
  } else if (application.ci === "none") {
    warnings.push(
      "No CI: the test-output input — one of the two evidence sources — will be absent."
    );
  }
  reasons.push({
    criterion: "ci",
    passed: ciOk,
    detail: `CI is ${application.ci}; GitHub Actions and CircleCI are the fully supported formats.`,
  });

  /* Q4 — the failure story. The most important signal. */
  const storyOk = hasSpecificFailureStory(application.failureStory);
  if (storyOk) score += 1;
  reasons.push({
    criterion: "specific_failure",
    passed: storyOk,
    detail: storyOk
      ? "Described a specific, concrete handoff failure — they have felt the problem."
      : "No specific failure described — they are curious, not pained.",
  });

  /* Q5 — role. */
  const roleOk =
    application.role === "tech_lead" ||
    application.role === "senior_engineer" ||
    application.role === "engineering_manager";
  if (roleOk) score += 1;
  if (application.role === "cto") {
    warnings.push(
      "CTO: makes adoption decisions but does not do handoffs day to day — pair with a tech lead if possible."
    );
  }
  if (application.role === "junior") {
    warnings.push(
      "Junior engineer: outside the primary ICP — often cannot introduce a tool to their team."
    );
  }
  reasons.push({
    criterion: "role",
    passed: roleOk,
    detail: `Role is ${application.role}; ICP is tech lead, senior engineer or engineering manager.`,
  });

  /* Host is a warning, never a score: it is a capability question, not an ICP one. */
  if (application.host === "bitbucket") {
    warnings.push(
      "Bitbucket: no native diff import yet. The user can paste `git diff` output, but onboarding must say so explicitly or the first five minutes are wasted."
    );
  }

  const decision: ScreeningResult["decision"] =
    score >= 4 ? "accept" : score === 3 ? "waitlist" : "decline";

  return { score, maxScore: 5, decision, reasons, warnings };
}

/**
 * Scores a whole applicant list and groups it.
 *
 * Exists so the composition of a wave is a calculation rather than a feeling. The
 * spec's 10 / 20 / 20 split is a target; if 30% of applicants decline-screen, Wave
 * 3 cannot be filled from the funnel and recruitment needs another channel — better
 * to know that in week 2 than week 6.
 */
export function screenAll(applications: Application[]): {
  accepted: ScreeningResult[];
  waitlisted: ScreeningResult[];
  declined: ScreeningResult[];
  byChannel: Record<string, { applied: number; accepted: number; acceptRate: number }>;
} {
  const accepted: ScreeningResult[] = [];
  const waitlisted: ScreeningResult[] = [];
  const declined: ScreeningResult[] = [];

  const channelCounts = new Map<string, { applied: number; accepted: number }>();

  applications.forEach((app, i) => {
    const result = screen(app);
    const bucket =
      result.decision === "accept"
        ? accepted
        : result.decision === "waitlist"
          ? waitlisted
          : declined;
    bucket.push(result);

    const c = channelCounts.get(app.channel) ?? { applied: 0, accepted: 0 };
    c.applied += 1;
    if (result.decision === "accept") c.accepted += 1;
    channelCounts.set(app.channel, c);

    void i;
  });

  const byChannel: Record<string, { applied: number; accepted: number; acceptRate: number }> = {};
  for (const [channel, c] of channelCounts) {
    byChannel[channel] = { ...c, acceptRate: c.applied === 0 ? 0 : c.accepted / c.applied };
  }

  return { accepted, waitlisted, declined, byChannel };
}
