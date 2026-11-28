# Proofline Beta — Discord server

**Built to 3.1.5. Channel names come from the spec, with three corrections noted in §4.**

---

## 1. Channel structure

```
PROFLINE BETA
│
├── START HERE  (read-only)
│   ├── #welcome            what this is, the agreement, how to get access
│   ├── #announcements      weekly changelog, known issues        [read-only]
│   └── #roadmap            what's next, what we learned          [read-only]
│
├── SUPPORT
│   ├── #bugs               bug reports, template enforced
│   └── #feedback           feature requests, impressions, complaints
│
├── TEAM
│   ├── #show-us-your-results   interesting verdicts, screenshots
│   └── #general                water cooler
│
└── PRIVATE
    ├── #findings     ← NOT in the spec. Read §4.1.      [team only]
    └── #triage       ← NOT in the spec. Read §4.2.      [team only]
```

Every team also gets a **private channel** (`#team-acme`) at onboarding — see §3.

---

## 2. Channel definitions

| channel | purpose | who posts | who reads |
|---|---|---|---|
| `#welcome` | The one message that explains everything: what Proofline is, the agreement, the access flow, where to start. Pinned and never edited after week 1. | team | everyone |
| `#announcements` | Weekly changelog every Monday. New features, known issues, and **our own SLA numbers** — including weeks we missed. Read-only so it stays scannable. | team | everyone |
| `#roadmap` | What's being built next and what we learned this week. Read-only; discussion happens in the linked `#feedback` thread. | team | everyone |
| `#bugs` | Bug reports. Template enforced by Discord's built-in form. | everyone | team daily |
| `#feedback` | Everything that isn't a bug. Impressions, friction, "this is confusing", feature asks. | everyone | team daily |
| `#show-us-your-results` | Screenshots of verdicts that were interesting — a real contradiction caught, a STALE flag that saved a bad merge. Becomes the case-study pile. | everyone | everyone |
| `#general` | Water cooler. Off-topic allowed; it is what makes people come back. | everyone | everyone |

### The `#bugs` template

Discord's built-in form validation enforces these four fields, so a report cannot be
filed without them:

1. **Steps to reproduce** — what you pasted, in what order
2. **Expected** — what you thought would happen
3. **Actual** — what happened
4. **Browser and OS**

Plus one optional: **the handoff, if you can share it** (redacted is fine).

---

## 3. Per-team private channels

Not in the spec. It is the single highest-leverage addition.

Each team gets `#team-<name>` with them, the founding team, and nobody else. Why:

- **Feedback quality goes up when an audience is small.** People will write "honestly
  this verdict felt wrong and I didn't trust it" in a three-person channel and will not
  write it in a room with fifty other engineers.
- **The 48-hour promise becomes observable.** A bug report in `#bugs` is one of forty.
  A report in `#team-acme` has a timestamp and an owner.
- **Interviews are easier to schedule.** The channel is already a relationship.

Community norms live in the public channels; a team's actual difficulties stay private.

---

## 4. Three corrections to the spec

### 4.1 There is no private place for findings — and there must be

The spec has six public channels and no team-only space. That reads as transparency
and is actually a trap: **the most useful findings cannot be said in public.**

"Proofline told us the auth change was verified and it wasn't — we're not sure we can
trust this" is the single most valuable sentence a beta team will ever write, and it
will not be written where the other forty-nine teams can see it. Nor should it be.

`#findings` (team-only) is where the uncomfortable observations go. What gets
published in `#roadmap` is the *synthesised* version — "three teams reported
trust-breaking verdicts on auth changes this week" — not the team that said it.

### 4.2 The posting cadence has no failure state

"Daily: respond to `#bugs` and `#feedback`. Weekly: post a changelog." This describes
a system in which nothing responds when the response doesn't happen. Week 5 arrives,
shipping is busy, two bug reports sit for 40 hours, and there is no mechanism that
notices — because the mechanism was a line in a document.

`#triage` (team-only) is where each bug report is logged within the day it arrives,
with the report timestamp and our reply timestamp. That log is the only reason the
48-hour clause in the agreement is a commitment rather than a hope. It is a two-line
habit that costs about ninety seconds a day, and costs three days of credibility if
skipped.

### 4.3 `#announcements` should publish our own numbers

The spec says "weekly changelog, new features, known issues." Add one more line: the
week's **response SLA** — reports received, median hours to reply, and breaches by
name.

This is uncomfortable, which is why it works. A beta team that can see we answered
every report in a median of six hours extends trust when a bug takes a week to fix. A
team that has been told "we respond within 48 hours" and cannot verify it is extending
faith, and faith runs out in week five.

It also makes the agreement symmetric in public. We ask them to hit 50% feedback
coverage; we show them our own hit rate first.

---

## 5. Why Discord, and where the spec's reasoning is thin

The spec's four reasons: free history, community feel, developers are already there,
role management. All true. Two it does not mention:

**Search across a beta is the archive.** At week 8, "what did people complain about in
week 2" is a search query, not a document. Discord's search is mediocre but present;
Slack's free tier is not.

**Threads.** A fifty-person server where every bug report spawns four replies turns
into a wall. Threads keep `#bugs` a list of reports and nothing else.

The real cost, stated honestly: **Discord is bad at archiving.** It is a chat room, and
chats decay. So anything that becomes a decision gets copied into
`beta/decision-record.md` or an issue — the channel is where the conversation happens,
not where it is kept. That is a deliberate division and it must be enforced, or week 8
means scrolling.

---

## 6. Onboarding message (pin in `#welcome`)

> **Welcome to the Proofline beta.**
>
> You're one of fifty engineering teams testing whether AI can verify the claims in a
> handoff against the actual diff and test output — and whether that's a habit worth
> keeping.
>
> **Start here:**
> 1. Read the Beta Agreement (link). It's two short columns: what we commit to, what
>    we ask of you. It's not a contract.
> 2. Your private channel is `#team-<name>`. That's you, and us, nobody else. Anything
>    awkward goes there.
> 3. Run your first real handoff this week. Don't use the demo first — the demo is
>    clean, your handoffs aren't, and clean inputs tell you nothing.
>
> **What we'll do:** reply to every bug within 48 hours, post a changelog every
> Monday, and publish our own response times in `#announcements` — including the weeks
> we miss.
>
> **What we ask:** three real handoffs a week, 👍/👎 on half the verdicts you see, one
> 20-minute call a month, and the NPS survey at week 8.
>
> **What matters most:** if you stop wanting to use it, say so. "This isn't fitting
> into our week" is the most useful message you can send us, and it's more useful than
> a bug report. We would rather hear it in week two than notice it in week six.

---

## 7. Setup checklist (Week 1, before the first invite)

- [ ] Server created; roles: `@Beta team`, `@Wave 1`, `@Wave 2`, `@Wave 3`
- [ ] Six public channels per §2; `#announcements` and `#roadmap` set read-only
- [ ] `#bugs` form with the four required fields
- [ ] `#findings` and `#triage` created, team-only
- [ ] `#welcome` pinned message posted (§6)
- [ ] Per-team channels created as teams are accepted, not before
- [ ] A `#triage` entry exists for every report — first check is Sunday of week 1
- [ ] Calendar reminder: **every Monday, changelog + SLA numbers**, for 8 weeks
