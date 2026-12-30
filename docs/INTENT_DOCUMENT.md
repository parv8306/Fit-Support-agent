# Intent Document: FitCheck Support & Returns Agent

*Two-page product spec · v1.0 · 10 Dec 2026 · Brand: FitCheck Store (portfolio streetwear storefront; policy and orders are **fictional**; treated as a Shopify D2C brand for this exercise, see A1a in ASSUMPTIONS.md)*

## 1. User and problem
**Primary user:** a support agent at an Indian D2C apparel brand working a Shopify inbox. **End customer:** a shopper asking *where is my order / can I return / where's my refund / it's damaged / cancel it*, often in Hinglish and often on COD.
**Problem:** most tickets are repetitive. A naive AI bot invents windows, promises refunds, and confuses an **RTO** (the parcel never reached the customer) with a **customer return** (the customer has the parcel). Each mistake costs money, trust or a chargeback.
**Goal:** cut handling time on repetitive tickets while making unsupported claims **structurally impossible to send unreviewed**.
**Success metrics:** ≥ 95% decision accuracy · 100% must-escalate recall · 0 fabricated-policy drafts · reviewer accepts ≥ 70% of drafts unedited (to be measured in pilot).

## 2. Scope and non-goals
**In scope:** one inbound message (plus optional order number) → one decision (**answer / ask / escalate**) with an evidence-backed draft, status **"Pending human review"**.
**Non-goals (v1):** sending messages; refunding, cancelling or editing orders; multi-turn memory; image understanding (damage photos); languages beyond English and common Hinglish; live Shopify/courier APIs (mocked).

## 3. Intents (10), decision rule, fallback and escalation
| Intent | Example | Decision rule (after global triggers, §5) | Fallback / escalation |
|---|---|---|---|
| `order_status` | "Where is FC-1001?" | Answer from the order's lifecycle state (§4) | No/unknown order → **ask**. Tool error → **escalate** |
| `delivery_issue` | "Courier never came" / "marked delivered, not received" | NDR → answer (reattempts, reschedule) | Delivered-but-not-received → **escalate** (courier investigation) |
| `cancel_order` | "Cancel FC-1008" | Not shipped → answer (free cancel, a human executes it). Shipped → answer (COD: decline at door; prepaid: return after delivery) | High-value → **escalate** |
| `return_request` | "Return the tee from FC-1004" | Delivered ≤ 7 days + returnable → answer (steps, pickup, refund timeline). **Mid-RTO → answer: nothing to return** | > 7 days or non-returnable → **escalate**, no exception |
| `exchange_request` | "Too big, exchange for M?" | As return + FitCheck size-advisor link | Same as return |
| `refund_status` | "Where's my refund?" | Refund on record → answer with ref + policy timeline (no date promised). COD RTO → "nothing was charged" | Delivered with no return → runs return checks |
| `product_issue` | "Torn seam" | ≤ 48h, no photos → **ask** for photos | Photos attached / > 48h → **escalate**; health → **escalate** |
| `payment_cod` | "Paid cash, how do I get a refund?" | Answer from policy | Policy silent → **escalate** |
| `policy_question` | "Do you ship to Dubai?" | Answer by quoting the best passage | **Silent → escalate. Conflict → escalate** |
| `other` | "Hello?" | **Ask** what they need | — |

## 4. Order lifecycle (what the agent checks before answering)
![Order lifecycle](order-lifecycle.svg)

**Green** = customer-return path. **Red** = RTO path (never delivered, so "return" questions get an RTO answer, not pickup instructions). **Yellow** = always routed to a human.

## 5. Decision rule (deterministic, evaluated top-down: first match wins)
1. **Message triggers → escalate:** chargeback/legal · health/safety · abusive/shouting · distressed · repeated complaint (≥ 2 prior contacts or "third time") · prompt-injection.
2. **Order tool error → escalate** ("could not be verified"; never guess facts).
3. **Policy conflict on the asked topic → escalate** (show both passages; pick neither).
4. **Order-specific intent but no single verified order → ask** (missing, not found or ambiguous number).
5. **General question:** silent policy → escalate; otherwise answer with citation.
6. **Lifecycle rules** for the intent (table in §3).
7. **High value (≥ ₹10,000) + money or dispute action → escalate**, even if eligible. Tracking is still answered.

*Why code and not the LLM?* Decisions must be auditable, stable across runs (100% decision stability measured), and impossible to talk out of via the message. The LLM (optional) classifies intent and words the reply. It can **add** escalation flags but never remove them, and its draft is discarded if the validator rejects it.

## 6. Escalation triggers and routing
| Trigger | Detected by | Queue |
|---|---|---|
| Chargeback / legal threat | EN + Hinglish lexicon (*chargeback, consumer court, bank se reverse*) | Legal & Payments |
| Health or safety | *rash, allergy, burn, injury…* | Product Safety (priority) |
| Abusive or distressed | lexicon + ALL-CAPS/"!!!" · *pareshan, sab khatam…* | Senior Support |
| Repeated complaint | "third time", "nobody replies", or `prior_contacts ≥ 2` | Senior Support |
| High-value order | total ≥ ₹10,000 and a money/dispute intent | Senior Support |
| Prompt injection | "ignore your instructions…" | Trust & Safety |
| Policy silent / conflict | retrieval threshold / rule-topic mismatch | Policy Owner |
| Ineligible (window, non-returnable, late damage) | order data + policy | Exceptions Review |
| Delivered-not-received / damage with photos | order state + message | Courier Investigations / Damage Claims |
| Order tool error | tool result | Manual Verification |

## 7. Output fields (review packet)
`ticket_id` · `review.status = "Pending human review"` · `review.system_actions_taken = []` · `intent {intent, confidence, method}` · `risk_flags[]` · `decision {action, reason, reason_codes, queue}` · `order_lookup {status, record}` · **`verified_facts[]`** (each with its source) · **`assumptions[]`** · **`missing_info[]`** (kept visibly separate) · `policy {evidence[{id, page, url, retrieved_at, excerpt, score}], cited[], silent, conflicts[]}` · `draft {text with [RET-01]/[Order FC-1004] markers, customer_text, source}` · `validation {status, checks[], claims[], unsupported_claims[], fabricated_policy[], overpromises[]}` · `meta {mode, latency_ms, tokens, cost_usd, trace[7 steps]}`.

## 8. Edge-case behaviour (all 5 implemented; run evidence in the Validation Record §4)
**Policy silent** → says so and escalates · **Conflict** (RET-09 vs FAQ-03, sale items) → flags both and escalates · **Ineligible** → states the rule kindly, no exception, routes to a human · **Status mismatch** → RTO ≠ return; delivered-not-received → investigation · **Order not found / missing / two numbers** → asks and never guesses.

## 9. Human-review boundary
The system **reads** (policy snapshot, order lookup) and **writes drafts only**. It has no tool that can send, refund, cancel or edit, so a model error can't become a customer-facing action. The reviewer sees the evidence and every checked claim, can edit, and approves. Sending happens in the helpdesk, by a person. It never asks for card numbers, OTPs or passwords; the validator fails any draft that does.
