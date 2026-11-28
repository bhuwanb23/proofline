# Gemini Nano Not Available

## What you see

> Cloud Processing in cloud — on-device model unavailable. Code context is not stored.

or, during processing:

> On-device model unavailable — using cloud

## What it means

Extraction fell back to the cloud. **In this state your raw diff and raw test
output are sent to the API**, because the cloud extraction path runs the same
prompt over the same input. See [Why On-Device?](../concepts/on-device.md) — this
is stated plainly there and it is the honest description of the shipped behaviour.

The verdicts are still produced. The counts are still deterministic and local. Only
the reading of your prose is remote.

## Common causes, in order

| cause | check |
|---|---|
| **Not a supported browser** | Gemini Nano is a Chrome feature. Chrome 127+ typically. Not Firefox, not Safari. |
| **Not enough disk** | The model is a multi-hundred-MB download. |
| **Download declined or blocked** | If you dismissed the download prompt, the model won't initialise. |
| **Hardware not eligible** | Chrome gates the model on OS, GPU and RAM. |
| **Cold cache + slow network** | The first run can take a while. A background tab is throttled and may time out (30s init deadline). |
| **Timed out** | You'll see `init_timeout` rather than `not_supported` — retry with the tab focused. |

Two different reasons are recorded separately on purpose: `not_supported` (the
hardware or browser can't) and `init_timeout` (it started but didn't finish). The
fix is different for each.

## If you need on-device and don't have it

For code you cannot send to a third party:

- run in Chrome with Nano available, and **confirm the routing badge reads
  On-Device before pasting**
- if Nano is genuinely unavailable, do not paste proprietary code —
  the earlier warning is real, not decorative

This is the sharpest limitation in the product. It is documented rather than
smoothed over because a privacy claim that is only usually true is worse than a
narrower claim that always is.
