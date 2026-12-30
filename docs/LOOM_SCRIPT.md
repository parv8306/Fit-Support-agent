# Loom walkthrough: exact steps and script (about 6 minutes)

## What the Loom must show (from the brief)

| The brief asks for | Where it happens below |
|---|---|
| One normal run, end to end | Scene 2 (G05, return inside window) |
| One edge case | Scene 3 (G04, return on an RTO order; G15, conflicting policy) |
| One failure and what you changed | Scene 5 (held-out H06 bug + fix) |
| Your prompts | Scene 7 (`src/llm/prompts.js`) |
| Your iteration | Scene 5 (56% → 87.5%), Scene 4 (rules → AI mode) |
| How you verified the output | Scene 6 (bad drafts, calibration, AI judge, tests) |
| AI chat / coding-agent session link | Say it in Scene 7 and paste it in the README |

**Length:** 5–7 minutes. Aim for 6. One natural take with small stumbles is fine.

---

## Before you hit record (10 minutes of setup)

1. In a terminal inside the project folder, run `npm start`. Leave it running.
2. Open **http://localhost:5050** in Chrome. Zoom the page to **110%** (Ctrl and +).
3. Use **light mode** (moon/sun button, top right). It reads better on video.
4. In the left panel, set **Agent mode → Rules (offline, deterministic)**. Every example then answers instantly. You'll switch to AI mode once, in Scene 4.
5. Warm up AI mode once so the first call isn't slow on camera: switch Agent mode to **LLM-assisted**, run any example, then switch back to **Rules**.
6. Open VS Code with these files in tabs, in this order:
   - `src/decision/decide.js`, scrolled to line ~249 (the comment "Fix for held-out case H06")
   - `test/agent.test.js`, scrolled to line ~71 (the H06 regression test)
   - `src/llm/prompts.js`, at the top
7. Have a second terminal ready with `npm test` typed but not run.
8. Close other tabs and notifications. In Loom, pick **Screen + Camera** (camera optional) and **Full screen**.

---

## The script

Text in quotes is what you **say**. Lines starting with ▶ are what you **click**.

### Scene 1 — The problem (0:00 – 0:40)
▶ Start on the Review console's empty state.

> "Hi, I'm [your name]. This is my submission for the D2C Support and Returns Agent.
> A support inbox for an Indian D2C brand is mostly the same five questions: where's my order, can I return it, where's my refund, it's damaged, cancel it. The danger with an AI agent isn't that it's slow, it's that it's **confidently wrong**: it invents a return window, promises a refund, or treats an RTO like a customer return.
> I used **FitCheck**, a streetwear store I built earlier, as the brand. The brief allows an invented brand, so the policy and orders are fictional and clearly labelled. FitCheck isn't on Shopify, so I treat it as a Shopify D2C brand. That's assumption A1a in my assumptions doc."

▶ Point at the pink banner.

> "One rule shapes everything: the system **only drafts**. It can't send, refund, cancel or edit anything. A person approves every reply."

### Scene 2 — Normal run, end to end (0:40 – 1:50)
▶ Test inbox → **Golden** → click **G05 "Return inside window"**.

> "Here's a normal case. The customer wants to return a t-shirt from order FC-1004."

▶ Point at the top card, left to right.

> "The agent decided **Answer**, and here's why: delivered one day ago, inside the 7-day window, and the item is eligible. It shows the intent, that the order was found, and that this test case's expected result matches: decision, intent and policy all ticked."

▶ Point at the citation chips in the draft.

> "Every claim in the draft carries a source tag. `Order FC-1004` means it came from the order record. `RET-01` means it came from the returns policy."

▶ Click **Customer view**.

> "The customer never sees the tags."

▶ Scroll to Verified facts / Assumptions / Missing information.

> "The brief asks to keep facts, assumptions and missing information separate, so they get three separate boxes."

▶ Scroll to Policy evidence.

> "This is the exact policy text used, with its source, URL and the date it was collected."

▶ Scroll to Validation → open **Claim-by-claim**.

> "Before I see the draft, a fact-checker in code extracts every number, date, amount and promise and checks it against the policy text and the order. If anything is unsupported, the draft fails."

▶ Scroll up → click **Approve draft**.

> "I approve it. Send stays locked; a human sends it from the helpdesk."

### Scene 3 — Edge cases (1:50 – 2:50)
▶ Click **G04 "Status mismatch: return asked on a mid-RTO order"**.

> "Now the trap the brief warns about. This customer asks to **return** order FC-1003. But that order was **never delivered**: three failed attempts, and it's going back to the warehouse. That's an RTO, not a return.
> So the agent doesn't send pickup instructions. It says there's nothing to return, and since it was cash on delivery, nothing was charged."

▶ Click the **Policy & orders** tab and point at the diagram.

> "This lifecycle diagram is how the agent thinks: green is a customer return, red is RTO, and yellow always goes to a person."

▶ Back to **Review console** → click **G15 "Conflicting policy"**.

> "Second edge case: the FAQ says sale items are refundable, but the returns policy says exchange only. The agent flags the conflict, shows both passages, picks neither, and escalates to the policy owner."

### Scene 4 — AI mode (2:50 – 3:30)
▶ Set **Agent mode → LLM-assisted**. Type in the message box: `bhai mera order fc1001 kab aayega? 5 din ho gaye` → **Run agent**.

> "Everything so far ran on rules, offline. With a Gemini key, the AI classifies the message and writes the reply, here in Hinglish. **But code still makes the decision.** The AI can add an escalation flag, never remove one, and its draft has to pass the same fact-checker. If it fails, the safe template is used instead."

▶ Point at "source: llm (gemini)" and "All claims verified". Then set Agent mode back to **Rules**.

### Scene 5 — A failure and what I changed (3:30 – 4:45)
▶ Click the **Evaluation** tab.

> "The golden set passes 100%, but I wrote those cases myself, so that number proves little. So I had a separate agent that never saw my code write 16 realistic messages, mostly Hinglish with typos."

▶ Point at the Held-out cards ("was 56.3% before fixes", "was 40%").

> "The first run: **56% pass**, and only **40% of must-escalate cases** were escalated. The worst one was H06: a customer asked for a refund on boxers, which are non-returnable, and the agent **answered** instead of escalating."

▶ Switch to VS Code → `decide.js` at the H06 comment.

> "The root cause was a rule-ordering hole: a refund request on a delivered order skipped the return-eligibility checks. Now it runs the same window and non-returnable checks."

▶ Switch to `test/agent.test.js` at the H06 test.

> "And I added a regression test so it can't come back."

▶ Back to the browser, Evaluation tab.

> "After the fixes: **87.5% pass, 100% must-escalate recall**. I left two failures visible rather than overfit to 16 messages."

▶ Scroll to **AI mode: real Gemini runs** → **Regression: rules mode → AI mode**.

> "I also treated the model change as a regression test. In AI mode, it never invented policy and never missed an escalation, but it dropped to 92.9% and was much slower. In one case it called a worried-but-calm customer 'distressed' and escalated. That's safe but unnecessary, which is why rules mode is the default."

### Scene 6 — How I verified the output (4:45 – 5:35)
▶ Scroll to **Negative controls**.

> "To prove the grader works, I wrote three deliberately bad drafts: an invented 15-day window, an instant-refund promise, and a correct answer that ignores a chargeback threat. The rubric fails all three."

▶ Scroll to **Rubric calibration**.

> "I scored drafts by hand and compared them with the automatic rubric. Where they disagreed, I fixed the scorer."

▶ Scroll to **AI judge**.

> "Then an AI judge scored the drafts. It failed all three bad drafts and agreed with all nine of my hand verdicts, though it's too generous on tone."

▶ Switch to the terminal → run `npm test`.

> "And 18 automated tests, including mocked-AI tests that prove a hallucinated AI draft gets rejected."

### Scene 7 — Prompts and close (5:35 – 6:15)
▶ Open `src/llm/prompts.js`.

> "These are my three prompts: classifier, drafter and judge. The judge is told to check claims against evidence and **not** to reward fluent writing."

▶ Back to the browser.

> "Next steps: fix the over-escalation and the fact-checker's false alarms, write a fresh held-out set, and pilot it with real agents to measure how many drafts they approve unedited. My coding-agent session link is in the README. Thanks for watching."

▶ Stop recording.

---

## After recording
1. Copy the Loom link into the README's top table (`ADD LOOM LINK HERE`).
2. Add your AI session link there too (`ADD SESSION LINK HERE`).
3. Watch it once at 1.5× speed and check the audio and that the text on screen is readable.
