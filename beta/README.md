# The beta data pipeline

Four files matter, and three of them are never committed.

| file | committed? | why |
|---|---|---|
| `schema/events.md` | yes | the contract; what a valid event stream is |
| `schema/inputs.example.json` | yes | shape only, no real teams |
| `cohort.json` | **no** | team identifiers + real usage. Public repo. |
| `judgements.json` | **no** | verbatim human reasoning about real claims |
| `decision-record.md` | **yes** | the numbers and the decision, stripped of identity |

## Why the decision record is the committed artifact

A dashboard shows the current state of a mutable database. A decision record shows
the exact state the decision was made from, at a point in time, and can be attached
to the commit that shipped Phase 4. When somebody asks in eight months why Phase 4
happened, the answer is a file in the repo, not "check the analytics, if the
property still exists".

The record is generated, not edited. `pnpm beta:report` writes it; regenerating
from the same inputs produces the same file.

## Running it

```bash
# 1. Prove the pipeline works before any real data exists.
pnpm beta:seed
pnpm beta:report --cohort beta/cohort.synthetic.json \
                 --judgements beta/judgements.synthetic.json \
                 --out beta/decision-record.synthetic.md \
                 --label "SYNTHETIC smoke test"

# 2. Real data, weekly, from the event export.
pnpm beta:report --cohort beta/cohort.json \
                 --judgements beta/judgements.json \
                 --out beta/decision-record.md --label "Week 5 mid-point"
```

The seed command prints `*** THIS IS NOT BETA DATA ***` and writes files named
`.synthetic`. That naming is not decoration: a fake cohort that can be mistaken for
a real one ends up quoted in a README six months later.

## What the pipeline does NOT do

It does not recruit, interview, respond to feedback, or ship fixes. Those are the
work; this is the measuring stick. `docs/24` lists what only a human can do.
