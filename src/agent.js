// The 7-step pipeline: accept → classify → retrieve policy → look up order → decide → draft → validate.
// Output is a "review packet" with status "Pending human review". Nothing is ever sent or changed.
import { randomUUID } from "node:crypto";
import { defaultConfig, AGENT_VERSION } from "./config.js";
import { INTENTS, INTENT_IDS, classifyIntentRules } from "./nlu/intents.js";
import { detectRiskFlags, TRIGGERS } from "./nlu/riskTriggers.js";
import { retrieve, isPolicySilent, detectConflicts, evidenceFrom } from "./retrieval/policyRetriever.js";
import { extractOrderIds, normalizeOrderId, lookupOrder } from "./tools/orderLookup.js";
import { decide, orderFacts } from "./decision/decide.js";
import { renderDraft } from "./draft/templates.js";
import { validateDraft } from "./validate/validator.js";
import { hasLLM, providerName, modelName, completeJSON } from "./llm/provider.js";
import { CLASSIFY_SYSTEM, classifyUser, DRAFT_SYSTEM, draftUser, PROMPT_VERSION } from "./llm/prompts.js";
import { stripCitations, nowMs } from "./lib/util.js";

export const REVIEW_STATUS = "Pending human review";

/**
 * @param {{message:string, order_number?:string, prior_contacts?:number}} input
 * @param {{config?:object}} opts
 */
export async function runAgent(input, opts = {}) {
  const cfg = { ...defaultConfig(), ...(opts.config || {}) };
  const useLLM = cfg.mode === "llm" || (cfg.mode === "auto" && hasLLM());
  if (cfg.mode === "llm" && !hasLLM()) throw new Error("AGENT_MODE=llm but no GEMINI_API_KEY / OPENAI_API_KEY is set");
  const usage = { input: 0, output: 0, calls: 0 };
  const trace = [];
  const t0 = nowMs();
  const step = async (name, fn) => {
    const s = nowMs();
    const out = await fn();
    trace.push({ step: name, ms: nowMs() - s });
    return out;
  };

  // 1. Accept the message.
  const message = String(input.message ?? "").trim();
  const priorContacts = Number(input.prior_contacts || 0);
  const ids = await step("1. Accept message", () => {
    const provided = input.order_number ? normalizeOrderId(input.order_number) : null;
    return [...new Set([provided, ...extractOrderIds(message)].filter(Boolean))];
  });

  // 2. Classify intent + escalation triggers.
  const { intent, risk, llmNote } = await step("2. Classify intent", async () => {
    const rules = classifyIntentRules(message, { hasOrderId: ids.length > 0 });
    const risk = detectRiskFlags(message, { priorContacts });
    if (!useLLM || !message) return { intent: rules, risk };
    try {
      const { data, usage: u } = await completeJSON(CLASSIFY_SYSTEM, classifyUser(message));
      usage.input += u.input; usage.output += u.output; usage.calls++;
      const llmIntent = INTENT_IDS.includes(data.intent) ? data.intent : null;
      // LLM can add escalation flags, never remove rule-detected ones.
      for (const code of data.risk_flags || []) {
        if (TRIGGERS[code] && !risk.flags.some((f) => f.code === code)) {
          risk.flags.push({ code, label: TRIGGERS[code].label, evidence: `LLM: ${data.rationale || "flagged"}` });
        }
      }
      if (!llmIntent) return { intent: rules, risk, llmNote: "LLM returned an invalid intent; used rule classifier." };
      return {
        intent: { intent: llmIntent, confidence: Number(data.confidence) || 0.7, secondary: rules.intent !== llmIntent ? rules.intent : rules.secondary, method: "llm", rules_intent: rules.intent, rationale: data.rationale },
        risk,
      };
    } catch (e) {
      return { intent: rules, risk, llmNote: `LLM classification failed (${e.message}); used rule classifier.` };
    }
  });

  // 3. Retrieve policy.
  const retrieval = await step("3. Retrieve policy", () => retrieve(message, intent.intent, cfg));
  const silent = isPolicySilent(retrieval, cfg);

  // 4. Look up the order.
  const lookup = await step("4. Look up order", async () => {
    if (ids.length > 1) return { status: "ambiguous", ids };
    if (ids.length === 1) {
      try {
        return await lookupOrder(ids[0]);
      } catch (e) {
        return { status: "error", order_id: ids[0], error: e.message };
      }
    }
    return { status: "not_requested" };
  });
  const order = lookup.status === "found" ? lookup.order : null;

  // 5. Decide.
  const conflicts = detectConflicts(retrieval.map((r) => r.id), message, cfg, order);
  const decision = await step("5. Decide", () => decide({ message, intent: intent.intent, flags: risk.flags, lookup, retrieval, conflicts, silent, cfg }));
  const scores = new Map(retrieval.map((r) => [r.id, r.score]));
  const evidenceIds = [...new Set([...decision.pins, ...retrieval.map((r) => r.id)])];
  const evidence = evidenceFrom(evidenceIds, scores);
  const facts = order ? orderFacts(order, cfg.asOfDate) : [];

  // 6. Draft the reply (template always; LLM wording only if it passes validation).
  let draftSource = "template";
  let draftNotes = [];
  const templateDraft = renderDraft(decision, { order, lookupStatus: lookup.status });
  let draft = templateDraft;
  // The AI drafter sees only the passages the decision relies on (decision.pins), so it cannot
  // cite a passage that merely came up in search, and it must cite every one it was given.
  const draftIds = decision.pins.length ? [...new Set(decision.pins)] : evidenceIds;
  await step("6. Draft reply", async () => {
    if (!useLLM) return;
    try {
      const { data, usage: u } = await completeJSON(DRAFT_SYSTEM, draftUser({ message, decision, orderFacts: facts, passages: evidenceFrom(draftIds, scores), missingInfo: decision.missing_info, firstName: order?.customer_first_name }), { temperature: 0.2 });
      usage.input += u.input; usage.output += u.output; usage.calls++;
      const candidate = String(data.draft || "").replace(/\\n/g, "\n").trim();
      const check = validateDraft({ draft: candidate, evidenceIds: draftIds, order, decision, message, knownOrderIds: ids });
      const missingCites = decision.pins.filter((id) => !check.cited_passages.includes(id));
      if (candidate && check.status !== "failed" && !missingCites.length) {
        draft = candidate;
        draftSource = `llm (${providerName()})`;
      } else {
        const why = [...check.fabricated_policy, ...check.unsupported_claims, ...check.overpromises].join("; ") || check.checks.filter((c) => c.result === "fail").map((c) => c.detail).join("; ");
        draftNotes.push(`LLM draft rejected by validator: ${why || `does not cite the passage(s) the decision relies on (${[...new Set(missingCites)].join(", ")})`}. Fell back to template.`);
      }
    } catch (e) {
      draftNotes.push(`LLM drafting failed (${e.message}); used template.`);
    }
  });

  // 7. Validate.
  const validation = await step("7. Validate", () => validateDraft({ draft, evidenceIds, order, decision, message, knownOrderIds: ids }));

  const latency = nowMs() - t0;
  const costUsd = (usage.input * cfg.priceInPerM + usage.output * cfg.priceOutPerM) / 1e6;
  const missing = [...decision.missing_info];
  const assumptions = [...decision.assumptions, `Policy and order windows evaluated as of ${cfg.asOfDate}.`];
  if (llmNote) assumptions.push(llmNote);

  return {
    ticket_id: `TKT-${randomUUID().slice(0, 8).toUpperCase()}`,
    created_at: new Date().toISOString(),
    review: {
      status: REVIEW_STATUS,
      note: "Draft only. The system never sends messages, refunds, cancels or edits orders. A human must review, edit if needed, and act in the helpdesk.",
      system_actions_taken: [],
    },
    input: { message, order_number: input.order_number || null, prior_contacts: priorContacts, order_ids_detected: ids },
    intent: { ...intent, label: INTENTS[intent.intent]?.label },
    risk_flags: risk.flags,
    warnings: risk.warnings,
    decision: {
      action: decision.action,
      reason: decision.reason,
      reason_codes: decision.codes,
      queue: decision.queue || null,
      scenario: decision.scenario,
    },
    order_lookup: {
      status: lookup.status,
      order_id: order?.order_id || lookup.order_id || null,
      error: lookup.error || null,
      message: lookup.status === "not_found" ? `No order ${lookup.order_id} in the order system.` : lookup.status === "error" ? "Order could not be verified." : lookup.status === "ambiguous" ? `Multiple orders referenced: ${lookup.ids.join(", ")}` : null,
      record: order,
    },
    verified_facts: facts,
    assumptions,
    missing_info: missing,
    policy: {
      evidence,
      cited: validation.cited_passages,
      silent: !INTENTS[intent.intent]?.needsOrder && silent,
      conflicts,
    },
    draft: {
      text: draft,
      customer_text: stripCitations(draft),
      source: draftSource,
      notes: draftNotes,
    },
    validation,
    meta: {
      agent_version: AGENT_VERSION,
      prompt_version: PROMPT_VERSION,
      mode: useLLM ? `llm (${providerName()} · ${modelName()})` : "rules (offline, deterministic)",
      retrieval: cfg.retrieval,
      as_of: cfg.asOfDate,
      latency_ms: latency,
      llm_calls: usage.calls,
      tokens: { input: usage.input, output: usage.output },
      cost_usd: Number(costUsd.toFixed(6)),
      trace,
    },
  };
}
