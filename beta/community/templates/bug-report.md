# `#bugs` report template

Discord form fields, all four required. The wording matters: it asks for a
reproduction, not a diagnosis, because teams diagnose wrong and then we chase the
wrong bug.

---

**What did you paste?**
The handoff, the diff, and the test output — in the order you pasted them. Redacted is
fine; "from a real PR, can share privately" is fine. What matters is whether it was a
real one or the demo.

**What did you expect?**
One line.

**What happened instead?**
One line. If it's easier to say "the verdict was wrong" than to describe the screen,
say that — a wrong verdict is the most interesting bug this product can have.

**Browser and OS**
Chrome/Firefox/Safari + macOS/Linux/Windows.

**Can we see the handoff?**
Optional. Paste it, or say "ask me in `#team-<name>`".

---

## Triage note (team only, in `#triage`)

```
case:      <link>
reported:  2026-03-09T14:22Z
replied:   2026-03-09T16:05Z   ← fill in the moment you reply, not at end of day
hours:     1.8
severity:  trust | friction | cosmetic
verdict:   fixed | scheduled | won't fix (why)
```

**`trust` severity means the verdict was wrong in a way that could hide a real
problem.** Those are the ones that end betas. Everything else can wait a week; a
trust-severity bug should interrupt whatever is being built.
