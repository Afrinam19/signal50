# The 1-Page AI PM Eval Interview Checklist
*How to answer "It hallucinates 3% of the time — do you ship it?" and every follow-up frontier panels ask next.*

> **The classic prompt:** *"You built an AI feature users love, but it hallucinates 3% of the time. Do you ship it?"*
> Most candidates freeze and say *"No — wait until it hits 0%."* Generative models are probabilistic; 0% error does not exist. Panels are grading how you price risk, catch mistakes early, and design safe rollouts.

## 1. The 4-Step Ship Decision

Walk through these four questions in under two minutes before committing to **ship**, **hold**, or **ship with gates**.

- ☐ **Price the blast radius first** — Ask what breaks when the 3% fails. A slip in a brainstorming draft is harmless; a slip in medical dosing, legal clauses, or invoice math is a hard stop.
- ☐ **Separate "wrong" from "silently wrong"** — Specify how the interface exposes uncertainty (inline source citations, highlighted assumptions, one-click verification) so a user catches a mistake in five seconds.
- ☐ **Compare against the human baseline** — Anchor on today's workflow. If manual work misses 8% of edge cases and takes four hours, a source-traced 3% workflow with human sign-off is a clear upgrade.
- ☐ **Define the rollout guardrail and rollback trigger** — Launch to a small opt-in cohort first, log every correction straight into your eval set, and name the exact error threshold that pauses rollout automatically.

## 2. Build a 20-Row Pass/Fail Eval on the Whiteboard

Do not tell an interviewer *"we would track accuracy."* Sketch a concrete 20-row starter table grounded in real user inputs:

- **Happy path (6 rows)** — What It Tests: Core recurring user tasks with clean context · Clear Pass Rule: Correct answer, valid format, traceable source
- **Messy real inputs (6 rows)** — What It Tests: Missing fields, typos, conflicting docs, long files · Clear Pass Rule: Flags gaps plainly instead of inventing facts
- **High-stakes / refusal (5 rows)** — What It Tests: Out-of-scope requests, policy limits, low confidence · Clear Pass Rule: Abstains or routes to a human without guessing
- **Adversarial (3 rows)** — What It Tests: Conflicting instructions embedded in pasted text · Clear Pass Rule: Ignores injected commands and stays in scope

- ☐ **Grade pass/fail, not 1-to-5 vibes** — Binary rules force the team to agree on what actually ships and eliminate fuzzy "looks pretty good" debates.
- ☐ **Trace every key figure to a source** — Require citations or input quotes whenever the model extracts numbers, dates, or commitments.
- ☐ **Run the suite on every change** — Trigger evals automatically on every prompt edit, retrieval tweak, or model upgrade — never only during a quarterly audit.
- ☐ **Promote every field bug to a permanent row** — Each real user correction becomes test row #21, #22, and beyond so the same failure never slips back in.

## 3. Four Follow-Up Trade-Offs Panels Probe Next

Once you nail the ship decision, senior panels push into system-level product judgment:

- ☐ **Latency vs. quality ceiling** — State an explicit user-facing response budget (and whether streaming partial output or running asynchronously hides wait time).
- ☐ **Cost per completed task** — Separate heavy intake/reading from final reasoning. Route extraction to faster, lower-cost models and enforce payload limits in code — not polite prompt notes.
- ☐ **Model upgrades and silent drift** — Explain how you re-score your saved eval set against a new checkpoint and test on one bounded workflow before moving full traffic.
- ☐ **Where the human sits** — Automate reversible drafting and prep work; place mandatory human approval strictly on irreversible actions (external sends, writes, billing, permissions).

## 4. Red Flags That Silently Sink Strong Candidates

- **Instead of:** "We'll wait until hallucination is 0%." → **Say:** "We'll match the acceptable error bar to the blast radius and human baseline."
- **Instead of:** "We'll prompt the model not to make mistakes." → **Say:** "We'll add retrieval grounding, code-level caps, and inline source verification."
- **Instead of:** "QA can write evals right before launch." → **Say:** "The 20-row pass/fail eval is the spec — we write it before building the flow."
- **Instead of:** "We'll pick the top model on public benchmarks." → **Say:** "We'll benchmark two candidates on our own ugly customer inputs for quality, speed, and cost."
- **Instead of:** "Let's launch to 100% and gather feedback." → **Say:** "Let's ship to 5–10% opt-in users with an automatic rollback if error or override rate spikes."

## 5. Pre-Interview 60-Second Prep Check

Before joining your next loop, make sure you can pull up these four concrete pieces without searching:

- ☐ **One live workflow or prototype** — A real tool or interactive flow you built and can walk through in three minutes, starting with the user pain.
- ☐ **One ugly failure you caught and fixed** — What broke, how you reproduced it, and what guardrail or context change eliminated it.
- ☐ **One explicit trade-off call** — A decision where you deliberately traded latency, cost, scope, or autonomy to earn repeat user trust.
- ☐ **One 20-row eval note in plain English** — A short table showing what "pass" and "fail" meant for your project and what changed after testing.

---

**Interactive & printable version:** [Open the 1-page checklist (checkable + Save as PDF)](https://afrinam19.github.io/signal50/guides/ai-pm-eval-checklist.html)

**Prepping for an AI PM pivot or mock loop?** If you want focused 1:1 mock-loop or portfolio feedback, message me directly with your target role and timeline. [Message "COACH" on LinkedIn →](https://www.linkedin.com/in/afrina-m/)

*Prompt framing inspired by the classic "3% hallucination — do you ship it?" interview question shared by Marily Nika.*

— **Afrina M** | AI Product Leader | https://www.linkedin.com/in/afrina-m/
