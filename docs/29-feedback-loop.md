# 29 — The Feedback Loop (Phase 3.3.1)

> Status: **shipped in code, not yet exercised against a live backend.**
> Every claim below is about what the code does when it runs, not about what a
> user has already experienced. See §7 for what that distinction costs.

A verification product that is wrong 12% of the time and never hears about it is
wrong 12% of the time forever. This document covers the two channels that carry
that signal back: a per-verdict 👍/👎 that costs the user one click, and a
persistent feedback button that costs them thirty seconds.

---

## 1. Why two channels and not one

The two questions are different, and collapsing them produces a form nobody
fills in.

| | Per-verdict 👍/👎 | Header "Send feedback" |
|---|---|---|
| Trigger | The user just read the verdict | The user has something to say |
| Effort | One click | A dialog, a type, a paragraph |
| Scope | This claim, this verdict | Anything: a bug, a gap, a bad day |
| Destination | The claim document + Analytics | Firestore → Discord |
| Follow-up | None | A human, in the beta channel |

The per-verdict widget exists because it sits at the exact moment the user
noticed something was wrong — which is the only moment they will reliably tell
us. The header button exists for everything that does not fit in a verdict.

---

## 2. What one 👍 or 👎 actually writes

A 👍 writes one thing and shows one message: *"Thanks for the feedback."* Then it
is over. No dialog, no "anything else?", no NPS follow-up. Friction here is not
an inconvenience, it is a sampling bias: the users most annoyed by a pop-up are
the ones whose 👎 we most need.

A 👎 opens a follow-up **inline**, in the same place, with four reasons:

- `verdict_incorrect` — the verdict was wrong
- `evidence_insufficient` — the evidence didn't support it
- `claim_extraction` — the claim itself was misread
- `other` — something else, as one optional sentence

The third one is doing real work. A 👎 on a claim that was wrongly extracted is
**not** a judgement failure, and averaging the two together hides which half of
the pipeline is broken. They are reported separately (§4) and must never be
summed into a single "accuracy" number.

### The stored shape

```ts
claims/{claimId}.userFeedback = {
  sentiment: "positive" | "negative",
  reason:    NegativeReason | null,   // null iff positive
  detail:    string | null,           // ≤ 1,000 chars, blank → null
  at:        ISO-8601 string,
}
```

One object, not four top-level fields. The reason is mechanical: the Firestore
rule for this write path permits **exactly one changed key** (`userFeedback`), so
four fields would be four keys and every feedback write would be denied.

### The third write

A 👎 also creates a document in the `feedback` collection, the same one the
header form writes to. The claim field is a *state* — "this claim was rated" —
and is what the widget reads to render its sent state. The collection entry is an
*event* — an append-only log that Discord relays and a human reads. Storing only
one of them would either lose the analytics cut or lose the ability to show the
user what they said.

---

## 3. The rules, and why they are shaped that way

`firebase/firestore.rules` treats `claims/{id}` updates as **three disjoint
writers**:

1. **The verdict path** — unchanged from Phase 2. Writes `verdict`,
   `verdictSource`, `verdictReasoning`, `humanCorrected`, `originalVerdict`.
2. **The feedback path** — writes `userFeedback` and nothing else.
3. **Denied** — a write matching neither shape.

The two are deliberately not merged into one permissive allowlist. If they were,
a feedback write could smuggle in a verdict: `{userFeedback: ..., verdict:
"SUPPORTED"}` would pass a combined rule, and the "human correction" audit trail
would become forgeable from the feedback widget.

The shape checks are written as **`!=` implications** rather than `==` conjunctions:

```
request.resource.data.sentiment != 'positive' || (reason == null && detail == null)
request.resource.data.sentiment != 'negative' || reason != null
```

This is not stylistic. Written as `sentiment == 'positive' && reason == null`,
the conjunction already excludes any non-`positive` sentiment, so a `null`
sentiment is rejected by the conjunction and the **enum is never evaluated**. The
test passes, the rule looks correct, and the sentiment field is dead. The
implication form makes the enum the thing that rejects `null`. This was found by
mutation testing (§6) and would not have been found any other way.

### The feedback collection

`match /feedback/{feedbackId}`: **read is false, even to the author.**

Firestore `list` operations leak existence and count. A user who can list
`feedback` can count how many reports have been filed and roughly when. The write
is create-only; update and delete are denied, so the log is append-only from the
client's perspective. `createdAt` must equal `request.time` (no backdating),
`status` must be `"new"` at birth (the triage state belongs to us, not the
client), and the message is bounded at 1–4,000 characters.

`teamId` is optional and is a **hint, never an authorisation boundary**. It
arrives from the client and is not verified against anything; the rules bound its
length and nothing else.

---

## 4. Analysis, and what it can and cannot tell you

`packages/beta-metrics/src/verdict-feedback.ts` computes thumbs-down rate per
verdict, per inference source, per claim type, negative counts by reason, and the
free text. `thumbsDownRate` returns **`null` at zero denominator**, not `0`.

That distinction is load-bearing. A claim type with no ratings has an *unknown*
satisfaction rate. Reporting it as 0% would make new claim types look like
catastrophes and would encourage removing them from the analysis to fix the
chart — which is how a product talks itself into a worse one.

### The rule that must not be broken

**A 👎 is a satisfaction signal. `JudgedClaim` is ground truth. Never mix them.**

A 👎 on a *correct* verdict is legitimate: the user may have wanted a different
answer, or may be rating how the verdict was explained. If 👎 data were folded
into the accuracy metric, a drop in satisfaction would read as a drop in
correctness, and the team would go hunting for a model regression that does not
exist. The live eval (docs/23) is the accuracy signal. This is the satisfaction
signal. They are reported side by side and never combined.

Likewise, on-device vs cloud thumbs-down rates are **not a controlled
comparison** — the two populations are not randomly assigned, since the fallback
fires exactly when the cloud is unreachable.

---

## 5. The header form → Discord

The write is Firestore, not a webhook call from the browser. The client has no
webhook URL and no ability to reach Discord; a `onFeedbackCreated` Cloud Function
reads the new document and posts it.

- The webhook URL is a **secret** (`defineSecret("DISCORD_WEBHOOK_URL")`), not an
  env var and never in the bundle. A leaked webhook URL lets anyone post anything
  into the team channel.
- The Firestore write is the **source of truth**. The function treats a failed
  post as a warning, not an error: a Discord outage must not lose a bug report,
  and the document is still there when the outage ends.
- User text is fenced in a code block with every ``` neutralised, and
  `allowed_mentions: {parse: []}` kills all pings. A user pasting a message that
  starts with `@everyone` must not be able to notify the entire server.
- The uid appears in a spoiler footer, truncated to 8 characters.

**There is no rate limit on the feedback collection.** The 20/hour limiter that
protects verifications is a `rateLimits` document written by the *Cloud
Function*, and no function writes one on feedback — so the collection currently
accepts unlimited creates from any signed-in user.

This is a deliberate open gap rather than an oversight, and it is recorded here
rather than quietly omitted because a "feedback spam" incident is exactly the
kind of thing that looks like it came from nowhere. The reasoning: the channel is
behind email verification and a beta invite, the abuse cost is low (a Discord
message), and the fix belongs in the same place the verification limiter lives
rather than as a fourth bespoke mechanism in the rules. **Before public launch
this needs a limiter**, and until it has one, the Discord channel should be read
with the assumption that it can be flooded by a single determined account.

---

## 6. How this was tested, and the one thing that was not

- **Rules:** 59 emulator tests, 33 of them for the feedback paths.
- **Mutation testing:** 8 deliberately broken variants of the rules; all 8 caught.
  The first version caught 7 — the escapee was a `null` sentiment (see §3), which
  is precisely the class of bug that reads as passing.
- **Discord payload:** 15 tests, including fence-escape and ping-suppression.
- **Event contract:** 3 tests pinning the exact Analytics names.
- **Client contract:** 6 tests pinning the reason set, the required-reason rule,
  and the 1,000-character cap.

**Not tested: the widget's rendering.** The repo has no jsdom, and the E2E suite
deliberately runs with an absent Firebase config, so no verdict ever renders
there. Clicking the thumbs is therefore verified by reading the code, not by a
test. Adding a DOM harness to assert that a `<button>` fires `onClick` would test
React; what actually breaks is the data contract, and that is covered above.

---

## 7. What is honest to say about this

The infrastructure is complete and green. It has **never run against a live
backend** — no Firestore project is deployed, so no 👎 has travelled the full
path from click to Discord message.

That means: the rules are proven against the emulator, not against production
IAM; the Cloud Function is proven against a fake webhook, not a real channel; and
the whole flow is proven in pieces, never end to end. If the beta starts before a
Firestore project exists, every one of these paths is dead code with tests.

This is worth stating plainly rather than letting a green test count imply
otherwise. **Coverage is not evidence.**
