# `#announcements` — weekly changelog template

Posted every Monday, all eight weeks. The format is fixed because a changelog that
changes shape every week is a changelog nobody reads.

---

## Week N — <dates>

**Shipped**
- <what actually got into production>. Two to four lines. If nothing shipped, write
  "Nothing — we spent the week on the export bug" and say why.

**Fixed**
- <bugs from `#bugs`, referenced by case>. Naming the case is how a team sees that
  reporting a bug did something.

**Known issues**
- <what's broken and when we expect it>. An honest known-issues list is worth more
  than a clean-looking changelog: a team that hits a listed bug doesn't lose trust, and
  a team that hits an unlisted one does.

**Feedback that changed something**
- <team name, unless declined> said <X>; we changed <Y>.

**Our week in numbers** ← the part that isn't in the spec, and the part that matters

| | |
|---|---|
| Bug reports received | 4 |
| Median time to first reply | 6.2 h |
| Replies past 48 h | **1** (case #b-017, replied at 51 h — see below) |
| Teams active this week | 34 / 50 |

> We missed the SLA once this week. `#b-017` came in Friday 19:40 local and got a reply
> Monday 09:10. That's 51 hours and it's on us. The report was a wrong SUPPORTED
> verdict on a stale diff, which is the kind we should be fastest on — the process fix
> is that trust-severity reports get a reply same-day regardless of when they land.

---

## Why publish our own misses

Two reasons and both are practical.

**A missed SLA that we report costs one line. A missed SLA that a team notices costs
trust.** By week six somebody will have kept a copy of the promise and counted. Getting
there first converts a broken commitment into evidence of candour.

**It makes the agreement symmetrical in public.** We ask for 50% feedback coverage and
3 handoffs a week. Every Monday we show our own hit rate first. An agreement where one
side's numbers are private is not an agreement — it's a usage report.
