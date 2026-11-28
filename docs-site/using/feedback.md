# Telling Us the Verdict Is Wrong

There are two ways to tell us something, and they are for different things.

---

## The thumbs under every verdict

Every claim card has a thumbs-up and a thumbs-down next to its verdict.

**Thumbs up** sends one signal — *this verdict was right* — and says thank you. That is
the whole interaction. No survey, no follow-up question, no "how likely are you
to recommend us". You clicked a thumb; we are not going to make you regret it.

**Thumbs down** is where it gets useful, so it asks one quick question — four reasons,
one optional sentence:

- **The verdict was incorrect** — it says SUPPORTED and the claim wasn't.
- **The evidence didn't support the verdict** — the right answer, reached from
  the wrong evidence.
- **The claim was extracted incorrectly** — Proofline misread the handoff, so the
  verdict is answering a question you didn't ask.
- **Something else** — with an optional sentence.

### Why the third one matters

Those four are not four flavours of "wrong". The third one is a **different bug in
a different half of the system**.

If Proofline misreads *"auth is done bar the refresh flow"* as a claim that auth
is complete, and then correctly grades that claim against a diff that shows a
missing refresh flow, it has done nothing wrong in the judgement step. The
verdict is right about the wrong question. That is an extraction problem, and
fixing the model's judgement would not touch it.

Picking the third one routes your report to the right half. Guessing between them
costs you nothing — pick the closest and move on.

### What happens to it

Your rating is stored on the claim, and a thumbs-down also files a report. The
free text is read by a person; the ratings are what tell us *which kinds of
verdict* to look at first. A claim type with a 30% thumbs-down rate gets read
before one with 2%.

Nothing is fed back into the model automatically. Your thumbs-up does not train
anything, and your thumbs-down does not change the verdict on screen. Changing the verdict
is what **Human Override** is for.

---

## The "Send feedback" button

Top right of every screen.

![the feedback dialog](/img/feedback-dialog.png)

Four types: **Bug**, **Feature request**, **Verdict accuracy issue**, **Other**.
Write what happened, submit.

The form also captures the screen you were on and your user id. Not your code,
not your handoff text, not your diff — the screen name, so that "the drawer won't
close" does not require a follow-up round trip to find out which drawer.

### Where it goes

To a private Discord channel that the team reads. Not to a ticket system that
nobody opens. Your message is posted with your name attached so you can be
answered directly, and the channel is where beta conversations happen generally —
so if you are in the beta Discord, you will see your own report land.

### What you get back

We commit to a reply within **48 hours**, and a fix or an explicit decision
within **two weeks**. If we decide not to fix something, we say so rather than
letting it sit in a channel looking unanswered. An unexplained silence is worse
than a "no".

---

## Which one should you use?

| you want to | use |
|---|---|
| say a verdict is wrong | thumbs down |
| say the *reason* a verdict is wrong | thumbs down → "something else" → type it |
| report a bug on the results screen | thumbs down if it's about a verdict, "Send feedback" for anything else |
| ask for a feature | "Send feedback" → Feature request |
| tell us the whole thing is unusable | "Send feedback", and please say so bluntly |

If you are unsure, use the button. It always reaches a person. The thumbs are a
signal; the button is a conversation.
