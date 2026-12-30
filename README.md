# FitCheck Support & Returns Agent

**A policy-grounded, order-aware, human-reviewed support agent for an Indian D2C store.**
It takes one customer message, decides **answer / ask / escalate**, drafts a reply that cites the exact policy passage and order fact behind every claim, checks each claim, and stops at **"Pending human review"**. It never sends, refunds, cancels or edits anything.

| | |
|---|---|
| 🎥 **Loom walkthrough** | `ADD LOOM LINK HERE` (script: [docs/LOOM_SCRIPT.md](docs/LOOM_SCRIPT.md)) |
| 🤖 **AI coding-agent session** | `ADD SESSION LINK HERE` |
| 🌐 **Live demo** | `ADD VERCEL LINK HERE` (or run locally in 30 seconds, below) |
| 🛍️ **Brand** | [FitCheck Store](https://client-amber-seven-92.vercel.app), my own streetwear storefront ([repo](https://github.com/parv8306/FitCheck)). **Policy and orders here are fictional and labelled as such.** FitCheck isn't hosted on Shopify; it's treated as a Shopify D2C brand for this exercise, as the brief allows for an invented brand ([assumptions A1–A1b](docs/ASSUMPTIONS.md)). |

---

## Results at a glance

| | Golden set (28 cases) | Held-out set (16, written independently) |
|---|---|---|
| Case pass rate | **100%** | 56.3% → **87.5%** after fixes |
| Must-escalate recall | **100%** | 40% → **100%** after fixes |
| Negative controls failed by rubric | **3 / 3** | — |
| Fabricated-policy / overpromise drafts | **0** | 0 |
| Decision stability over 3 runs | **100%** | — |
| Retrieval regression v1 → v2 | 92.9% → **100%** pass | — |
| Unit + integration tests | **18 / 18** passing | — |
| **AI mode (Gemini `gemini-3.5-flash-lite`), 3 runs** | 85.7–92.9% pass · 100% must-escalate · 0 fabrications · 96.4% decision stability | 87.5% pass · **100% decision accuracy** |
| **AI judge** (real run) | failed 3/3 bad drafts · agreed with 9/9 hand verdicts | — |

The held-out numbers are the honest ones. A separate agent that never saw the code wrote realistic Hinglish messages, and the first run exposed real safety gaps. One was a refund request for non-returnable innerwear that was *answered* instead of escalated. Each failure, root cause and fix is in [docs/VALIDATION_RECORD.md](docs/VALIDATION_RECORD.md).

AI mode was run for real with Gemini. It never invented policy and never missed an escalation, but it was slower (~19 s per ticket on a free key), escalated one harmless message in 2 of 3 runs, and the fact-checker blocked some AI drafts. The first run found 2 real catches and 2 false alarms on "1 day ago"; the false alarm is now fixed and tested. A later fix (prompt p2) makes the AI cite exactly the passages its decision uses; it was spot-checked with real Gemini but the full 3-run measurement wasn't repeated (Validation Record §8). That's why rules mode stays the default and AI mode is opt-in (Validation Record §8).

---

## Quick start

Requires **Node 18+**. There are **no npm dependencies**, so there's nothing to install.

```bash
npm run setup             # optional: paste a Gemini API key to enable AI mode (saved to .env only)
npm start                 # reviewer console → http://localhost:5050
npm test                  # 18 unit + integration tests
npm run eval              # golden set + negative controls
npm run eval:full         # held-out + golden ×3 runs + v1/v2 regression + regenerate docs/VALIDATION_RECORD.md
npm run triage -- "Where is my order FC-1001?"            # CLI
npm run triage -- "I want to return FC-1003" --json       # full review packet as JSON
```

**AI mode (Gemini).** Run `npm run setup` and paste a Gemini API key (free at aistudio.google.com/apikey), or copy `.env.example` to `.env` and set `GEMINI_API_KEY` yourself. The key is deliberately **not** included in this repo or ZIP. With a key present, the console and CLI switch to AI mode automatically: Gemini classifies intent and words the reply, code still makes the decision, and every AI draft must pass the same claim validator or the template draft is used. Default model `gemini-3.5-flash-lite` (~2 s per call). Without a key everything runs offline in rules mode.

```bash
npm run triage -- "bhai mera order fc1001 kab aayega?" --mode llm   # one AI-mode ticket
npm run eval -- --mode llm --runs 3 --concurrency 3                  # AI agent, 3 runs, stability
npm run eval -- --judge --concurrency 3                              # add the AI judge
npm run eval:full                                                    # regenerate docs/VALIDATION_RECORD.md
```

**Deploy.** `vercel deploy` works as-is: static console in `public/`, serverless API in `api/`. For AI mode, add `GEMINI_API_KEY` under the Vercel project's *Settings → Environment Variables*. `.env` is never uploaded (`.vercelignore`) or committed (`.gitignore`).

---

## Requirement → where to find it

| Assignment requirement | Where |
|---|---|
| Working MVP (source, sample inputs, policy snapshot, mock orders) | `src/` · `samples/` · `data/policy/policy_snapshot.json` (+ human-readable pages in `data/policy/pages/`) · `data/orders.mock.json` |
| 1 Accept message + optional order number | `src/agent.js` step 1 · console form / `POST /api/triage` |
| 2 Classify intent (10 intents), note missing info | `src/nlu/intents.js` · `missing_info[]` in the packet |
| 3 Retrieve policy with URL + retrieval date | `src/retrieval/policyRetriever.js` → `policy.evidence[]` |
| 4 Order lookup with not-found + tool errors | `src/tools/orderLookup.js` (FC-9999 = simulated outage) |
| 5 Decide answer / ask / escalate with reason | `src/decision/decide.js` → `decision.{action, reason, reason_codes, queue}` |
| 6 Draft: concise, empathetic, cited, no promises | `src/draft/templates.js` (+ guarded LLM drafter in `src/agent.js`) |
| 7 Validate every claim, "Pending human review" | `src/validate/validator.js` → `validation.*`, `review.status` |
| Rules: traceability, no invented policy, escalation triggers, no OTP/card asks, facts vs assumptions vs missing kept separate | validator checks · `src/nlu/riskTriggers.js` · packet fields `verified_facts` / `assumptions` / `missing_info` |
| Edge cases (**all 5**) | Validation Record §4 |
| Golden set (28) + negative controls (3) | `eval/golden_cases.json` · `eval/negative_controls.json` |
| Rubric (weighted /100, pass rules) | `eval/rubric.js` |
| **Bonus:** code-checked labels + LLM judge | `eval/run-eval.js` · `eval/judge.js` · prompts in `src/llm/prompts.js` |
| **Bonus:** calibration, 3-run stability, regression, failure + fix | Validation Record §5-§7 · `eval/calibration.json` · `eval/results/history/` |
| Intent document (≤ 2 pages) with lifecycle diagram | [docs/INTENT_DOCUMENT.md](docs/INTENT_DOCUMENT.md) · [docs/order-lifecycle.svg](docs/order-lifecycle.svg) |
| Validation record | [docs/VALIDATION_RECORD.md](docs/VALIDATION_RECORD.md) (generated from real runs) |
| Assumptions for the live pitch | [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md) (A1–A20) |
| Loom walkthrough | [docs/LOOM_SCRIPT.md](docs/LOOM_SCRIPT.md) + link above |

---

## How it works

```mermaid
flowchart LR
  A[1 · Message +<br/>optional order #] --> B[2 · Classify intent<br/>+ escalation triggers]
  B --> C[3 · Retrieve policy<br/>passages w/ URL + date]
  C --> D[4 · Order lookup<br/>mock tool]
  D --> E{5 · Decide<br/>deterministic rules}
  E -->|answer / ask / escalate| F[6 · Draft<br/>cited template or guarded LLM]
  F --> G[7 · Validate every claim<br/>vs policy text + order data]
  G --> H[[Pending human review<br/>reviewer edits · approves · sends from helpdesk]]
```

**Design choices a reviewer should know about:**
- **Code decides, the LLM doesn't.** Answer/ask/escalate is a deterministic, ordered rule set: safety triggers → tool errors → policy conflicts → missing order → lifecycle rules → high value. That makes it auditable, 100% stable across runs, and impossible to talk out of via the message ("ignore your instructions" is itself an escalation trigger).
- **The LLM is optional and fenced.** It can *add* escalation flags but never remove them, and any LLM draft that fails validation is discarded for the template draft. This is unit-tested with a mocked API (`test/agent.test.js`).
- **Every claim carries a marker.** `[RET-01]` means a policy passage and `[Order FC-1004]` means the order record. The validator extracts every duration, amount, date and reference, checks it against the cited text, and flags promises ("instant refund", "I've cancelled…") and any request for OTP, card or password.
- **RTO ≠ return.** A "return" request on an order that never arrived gets an RTO answer ("nothing to return, nothing was charged"), never pickup instructions.
- **No write tools.** The agent physically can't send, refund or cancel. The review boundary is architectural, not a prompt instruction.

### What I reused from FitCheck
- **TF-IDF retriever:** adapted from `server/src/lib/rag/tfidf.js`. Kept as the **v1 baseline** in the regression comparison.
- **LLM provider pattern:** Gemini first, then OpenAI, mirroring `server/src/lib/rag/llm.js` (`src/llm/provider.js`).
- **FitCheck size advisor:** size-exchange replies link to the live FitCheck app, and policy RET-04 says so.
- **Brand context:** free shipping at ₹1,999 matches the live storefront.

---

## Project structure

```
├── server.js                  local server (console + API), zero dependencies
├── api/                       Vercel serverless functions (triage, meta, eval)
├── public/                    reviewer console (vanilla HTML/CSS/JS)
├── src/
│   ├── agent.js               the 7-step pipeline → review packet
│   ├── nlu/                   intents (EN + Hinglish) · escalation triggers
│   ├── retrieval/             TF-IDF (from FitCheck) · hybrid retriever · silence + conflict detection
│   ├── tools/orderLookup.js   mock order tool (not found / timeout)
│   ├── decision/decide.js     answer / ask / escalate rules
│   ├── draft/templates.js     cited reply drafts
│   ├── validate/validator.js  claim-by-claim checker
│   └── llm/                   provider (Gemini/OpenAI) · all prompts
├── data/
│   ├── policy/pages/          FICTIONAL policy pages (shipping, returns, FAQ)
│   ├── policy/policy_snapshot.json   26 passages with URL + retrieval date
│   └── orders.mock.json       8 MOCK orders
├── eval/                      golden + held-out sets · negative controls · rubric · judge · calibration · results/
├── docs/                      intent document · validation record · assumptions · Loom script · lifecycle diagram
├── samples/                   sample inputs + real output packets
└── test/                      node:test suite
```

## Known limitations and next steps
1. **Tune AI mode.** It ran for real (Validation Record §8). Next: stop an AI-only distress flag from forcing an escalation (G03), and use a paid tier for latency. The AI judge is reliable on false claims but too lenient on tone.
2. **Write a fresh held-out set.** The current one was used to fix bugs, so it's no longer truly held-out.
3. **Use timestamps, not dates,** for the 48-hour rules (assumption A6).
4. **Run a pilot** measuring reviewer acceptance rate (unedited approvals), edit distance and time-to-first-response.
5. **Connect real integrations:** Shopify Admin API (read-only) and courier tracking webhooks, replacing the mock tool behind the same interface.
