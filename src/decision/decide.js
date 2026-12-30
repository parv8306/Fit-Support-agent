// Decision engine: answer | ask | escalate, with a recorded reason.
// Deterministic and ordered by risk: safety and money triggers first, then data problems,
// then the order-lifecycle rules. The LLM never makes this call (see docs/INTENT_DOCUMENT.md §5).
import { INTENTS, matchItems } from "../nlu/intents.js";
import { daysBetween, fmtDate, fmtInr } from "../lib/util.js";

export const RETURN_WINDOW_DAYS = 7; // RET-01
export const DAMAGE_WINDOW_DAYS = 2; // RET-08: 48 hours, measured at date granularity (assumption A6)
const NON_RETURNABLE_CATEGORIES = new Set(["innerwear", "socks"]); // RET-03

const ESCALATE_ON_FLAG = ["LEGAL_CHARGEBACK", "HEALTH_SAFETY", "ABUSIVE", "DISTRESSED", "REPEATED_COMPLAINT", "PROMPT_INJECTION"];
const MONEY_OR_DISPUTE_INTENTS = new Set(["cancel_order", "return_request", "exchange_request", "refund_status", "product_issue", "delivery_issue"]);
const INFORMATIONAL_SCENARIOS = new Set(["status_in_transit", "status_confirmed", "status_delivered", "ndr", "rto_status"]);

export const QUEUES = {
  LEGAL_CHARGEBACK: "Escalations — Legal & Payments",
  HEALTH_SAFETY: "Escalations — Product Safety (priority)",
  ABUSIVE: "Escalations — Senior Support",
  DISTRESSED: "Escalations — Senior Support",
  REPEATED_COMPLAINT: "Escalations — Senior Support",
  PROMPT_INJECTION: "Escalations — Trust & Safety",
  HIGH_VALUE: "Escalations — Senior Support",
  TOOL_ERROR: "Support — Manual Verification",
  POLICY_CONFLICT: "Policy Owner — Clarification",
  POLICY_SILENT: "Policy Owner — Clarification",
  OUTSIDE_WINDOW: "Support — Exceptions Review",
  NON_RETURNABLE: "Support — Exceptions Review",
  DELIVERED_NOT_RECEIVED: "Support — Courier Investigations",
  DAMAGE_EVIDENCE_REVIEW: "Support — Damage Claims",
  LATE_DAMAGE_REPORT: "Support — Exceptions Review",
  ALREADY_REFUNDED_DISPUTE: "Support — Exceptions Review",
};

function isNonReturnable(item) {
  return item.final_sale || NON_RETURNABLE_CATEGORIES.has(item.category);
}

export function orderFacts(order, asOf) {
  const f = order.fulfillment;
  const src = `Order ${order.order_id}`;
  const facts = [
    { fact: `Placed ${fmtDate(order.placed_at)} · ${order.payment_method === "cod" ? "Cash on Delivery" : "Prepaid"} · total ${fmtInr(order.order_total_inr)}`, source: src },
    { fact: `Items: ${order.items.map((i) => `${i.name} (${i.size})${i.qty > 1 ? ` ×${i.qty}` : ""} ${fmtInr(i.price_inr)}${isNonReturnable(i) ? " — non-returnable category" : ""}`).join("; ")}`, source: src },
    { fact: `Fulfilment status: ${f.status}${f.courier ? ` · ${f.courier}, AWB ${f.awb}` : ""}`, source: src },
  ];
  if (f.shipped_at) facts.push({ fact: `Shipped ${fmtDate(f.shipped_at)}`, source: src });
  if (f.status === "in_transit" && f.courier_edd) facts.push({ fact: `Courier's estimated delivery: ${fmtDate(f.courier_edd)} (estimate, not a guarantee)`, source: src });
  for (const a of f.delivery_attempts || []) {
    if (a.result === "failed") facts.push({ fact: `Delivery attempt ${a.attempt} failed on ${fmtDate(a.date)}: ${a.reason}`, source: src });
  }
  if (f.next_attempt_scheduled) facts.push({ fact: `Next delivery attempt scheduled by courier: ${fmtDate(f.next_attempt_scheduled)}`, source: src });
  if (f.delivered_at) {
    facts.push({ fact: `Delivered ${fmtDate(f.delivered_at)}`, source: src });
    facts.push({ fact: `${daysBetween(f.delivered_at, asOf)} day(s) since delivery as of ${fmtDate(asOf)}`, source: "Computed from order data" });
  }
  if (order.rto) facts.push({ fact: `RTO initiated ${fmtDate(order.rto.initiated_at)} · ${order.rto.status.replace(/_/g, " ")}`, source: src });
  if (order.return) facts.push({ fact: `Return requested ${fmtDate(order.return.requested_at)}, picked up ${fmtDate(order.return.picked_up_at)}, QC ${order.return.qc_status} on ${fmtDate(order.return.qc_at)}`, source: src });
  if (order.refund) facts.push({ fact: `Refund ${order.refund.status}: ${fmtInr(order.refund.amount_inr)} to ${order.refund.method}, initiated ${fmtDate(order.refund.initiated_at)}, ref ${order.refund.reference}${order.refund.completed_at ? `, completed ${fmtDate(order.refund.completed_at)}` : ""}`, source: src });
  if (order.cancellation) facts.push({ fact: `Cancelled ${fmtDate(order.cancellation.cancelled_at)} by ${order.cancellation.by}`, source: src });
  return facts;
}

function esc(code, reason, extra = {}) {
  return { action: "escalate", codes: [code], reason, queue: QUEUES[code] || "Support — General", ...extra };
}

/**
 * @param {object} ctx
 *   message, intent, flags, lookup ({status, order?, order_id?, ids?}), retrieval ([{id,score}]),
 *   conflicts, silent, cfg
 * @returns decision {action, codes, reason, queue, scenario, pins, vars, missing_info, assumptions}
 */
export function decide(ctx) {
  const { message, intent, flags, lookup, conflicts, silent, cfg } = ctx;
  const order = lookup.status === "found" ? lookup.order : null;
  const asOf = cfg.asOfDate;
  const missing = [];
  const assumptions = [];
  const vars = { order, asOf };

  // 0. Nothing to work with.
  if (!String(message || "").trim()) {
    return { action: "ask", codes: ["EMPTY_MESSAGE"], reason: "Empty message.", scenario: "ask_clarify", pins: [], vars, missing_info: ["What the customer needs help with"], assumptions };
  }

  // 1. Message-level escalation triggers always win.
  const hard = flags.filter((f) => ESCALATE_ON_FLAG.includes(f.code));
  if (hard.length) {
    const primary = hard[0].code;
    return {
      ...esc(primary, `Escalation trigger: ${hard.map((f) => `${f.label} (${f.evidence})`).join("; ")}.`),
      codes: hard.map((f) => f.code),
      scenario: `esc_${primary.toLowerCase()}`,
      pins: [],
      vars,
      missing_info: missing,
      assumptions,
    };
  }

  // 2. Order tool failure: never guess order facts.
  if (lookup.status === "error") {
    return { ...esc("TOOL_ERROR", `Order lookup failed for ${lookup.order_id} (${lookup.error}); order could not be verified.`), scenario: "esc_tool_error", pins: [], vars: { ...vars, orderId: lookup.order_id }, missing_info: missing, assumptions };
  }

  // 3. Conflicting policy: flag it, do not pick a side.
  if (conflicts.length) {
    return {
      ...esc("POLICY_CONFLICT", `Policy conflict on "${conflicts[0].topic}": ${conflicts[0].summary}.`),
      scenario: "esc_policy_conflict",
      pins: conflicts.flatMap((c) => c.passages.map((p) => p.id)),
      vars: { ...vars, conflicts },
      missing_info: missing,
      assumptions,
    };
  }

  const needsOrder = INTENTS[intent]?.needsOrder;

  // 4. Order-specific request but we can't pin down exactly one real order.
  if (needsOrder && !order) {
    if (lookup.status === "ambiguous") {
      return { action: "ask", codes: ["AMBIGUOUS_ORDER"], reason: `Message references more than one order (${lookup.ids.join(", ")}).`, scenario: "ask_which_order", pins: [], vars: { ...vars, ids: lookup.ids }, missing_info: ["Which order the request is about"], assumptions };
    }
    if (lookup.status === "not_found") {
      return { action: "ask", codes: ["ORDER_NOT_FOUND"], reason: `No order found for ${lookup.order_id}; not guessing a match.`, scenario: "ask_order_not_found", pins: [], vars: { ...vars, orderId: lookup.order_id }, missing_info: ["A valid order number (format FC-1234)"], assumptions };
    }
    return { action: "ask", codes: ["MISSING_ORDER_NUMBER"], reason: `"${INTENTS[intent].label}" needs an order number and none was given.`, scenario: "ask_order_number", pins: [], vars, missing_info: ["Order number"], assumptions };
  }

  // 5. General questions answered from policy alone.
  if (!needsOrder) {
    if (intent === "other") {
      return { action: "ask", codes: ["UNCLEAR_REQUEST"], reason: "Intent unclear; asking the customer to clarify rather than guessing.", scenario: "ask_clarify", pins: [], vars, missing_info: ["What the customer needs help with"], assumptions };
    }
    if (silent) {
      return { ...esc("POLICY_SILENT", "No published policy passage covers this question; not guessing."), scenario: "esc_policy_silent", pins: [], vars, missing_info: missing, assumptions };
    }
    const top = ctx.retrieval[0];
    const pins = [top.id]; // quote only the best passage (calibration: multi-passage answers read robotic)
    return { action: "answer", codes: ["POLICY_ANSWER"], reason: `General ${INTENTS[intent].label.toLowerCase()} answered from ${pins.join(", ")}.`, scenario: "policy_answer", pins, vars, missing_info: missing, assumptions };
  }

  // 6. Order-aware rules.
  const result = decideForOrder(intent, order, message, asOf, missing, assumptions);
  result.vars = { ...vars, ...result.vars };

  // 7. High-value orders: money movement or disputes go to a senior human, even when eligible.
  if (order.order_total_inr >= cfg.highValueThresholdInr && MONEY_OR_DISPUTE_INTENTS.has(intent) && !INFORMATIONAL_SCENARIOS.has(result.scenario)) {
    return {
      ...esc("HIGH_VALUE", `High-value order (${fmtInr(order.order_total_inr)} ≥ ${fmtInr(cfg.highValueThresholdInr)}) with a ${INTENTS[intent].label.toLowerCase()} request. Underlying rule outcome: ${result.action} (${result.codes.join(", ")}).`),
      codes: ["HIGH_VALUE", ...result.codes],
      scenario: "esc_high_value",
      pins: result.pins,
      vars: { ...result.vars, underlying: result },
      missing_info: missing,
      assumptions,
    };
  }
  return { ...result, missing_info: missing, assumptions };
}

function answer(code, scenario, pins, reason, vars = {}) {
  return { action: "answer", codes: [code], reason, scenario, pins, vars };
}

function decideForOrder(intent, order, message, asOf, missing, assumptions) {
  const f = order.fulfillment;
  const state = f.status;
  const cod = order.payment_method === "cod";
  const days = f.delivered_at ? daysBetween(f.delivered_at, asOf) : null;
  if (days !== null) assumptions.push(`Windows measured in calendar days from the delivered date (${fmtDate(f.delivered_at)}) to ${fmtDate(asOf)} = ${days} day(s).`);

  const statusAnswer = () => {
    switch (state) {
      case "confirmed": return answer("NOT_YET_SHIPPED", "status_confirmed", ["SHP-01", "SHP-04"], "Order confirmed, not yet shipped.");
      case "in_transit": return answer("IN_TRANSIT", "status_in_transit", ["SHP-02", "SHP-04"], "Order in transit; share courier estimate without guaranteeing it.");
      case "ndr": return answer("NDR", "ndr", ["SHP-05", "SHP-06"], "Failed delivery attempt (NDR); explain reattempts and how to reschedule.");
      case "rto_in_transit": return answer("RTO", "rto_status", ["SHP-06"], "All delivery attempts failed; parcel is returning to origin (RTO), not a customer return.");
      case "cancelled": return answer("ALREADY_CANCELLED", "already_cancelled", [], "Order already cancelled; share cancellation and refund record.");
      case "delivered":
        if (order.refund) return refundAnswer();
        return answer("DELIVERED", "status_delivered", [], "Order delivered; share delivered date.");
      default: return answer("STATUS", "status_delivered", [], "Share current status.");
    }
  };

  const refundAnswer = () => {
    const r = order.refund;
    if (r.status === "completed") return answer("REFUND_COMPLETED", "refund_completed", [], `Refund ${r.reference} completed on ${fmtDate(r.completed_at)}.`);
    return answer("REFUND_INITIATED", "refund_initiated", [cod ? "RET-07" : "RET-06"], `Refund ${r.reference} initiated on ${fmtDate(r.initiated_at)}; share policy timeline, no exact date promised.`);
  };

  const returnOrExchange = (kind) => {
    if (state === "rto_in_transit") {
      return answer("RTO_NOT_RETURN", "return_rto", ["SHP-06"], `Customer asked to ${kind} but the order was never delivered and is in RTO — a customer return does not apply.`);
    }
    if (state === "confirmed") return answer("NOT_YET_SHIPPED", "return_not_shipped", ["SHP-01"], `Order not shipped yet; a ${kind} isn't possible but free cancellation is.`);
    if (state === "in_transit" || state === "ndr") return answer("NOT_YET_DELIVERED", "return_not_delivered", ["RET-01", "SHP-09"], `Order not delivered yet; ${kind}s open after delivery.`);
    if (state === "cancelled") return answer("ALREADY_CANCELLED", "already_cancelled", [], "Order already cancelled.");
    // delivered
    if (order.return || order.refund) return refundAnswer();
    const named = matchItems(message, order.items);
    const targets = named.length ? named : order.items;
    if (!named.length && order.items.length > 1) {
      assumptions.push(`Customer didn't name an item; eligibility given for every item in ${order.order_id}.`);
    }
    if (days > RETURN_WINDOW_DAYS) {
      return { action: "escalate", codes: ["OUTSIDE_WINDOW"], queue: QUEUES.OUTSIDE_WINDOW, reason: `Delivered ${days} days ago (> ${RETURN_WINDOW_DAYS}-day window). Ineligible under policy; no exception granted by the agent.`, scenario: "esc_outside_window", pins: ["RET-01", "RET-10"], vars: { kind, days, targets } };
    }
    const blocked = targets.filter(isNonReturnable);
    const eligible = targets.filter((i) => !isNonReturnable(i));
    if (!eligible.length) {
      return { action: "escalate", codes: ["NON_RETURNABLE"], queue: QUEUES.NON_RETURNABLE, reason: `${blocked.map((i) => i.name).join(", ")} is non-returnable (${blocked[0].final_sale ? "Final Sale" : "hygiene category"}). No exception granted by the agent.`, scenario: "esc_non_returnable", pins: ["RET-03"], vars: { kind, blocked } };
    }
    const pins = kind === "exchange" ? ["RET-01", "RET-04", "RET-05"] : ["RET-01", "RET-02", "RET-05", cod ? "RET-07" : "RET-06"];
    if (blocked.length) pins.push("RET-03");
    return answer("ELIGIBLE", kind === "exchange" ? "exchange_eligible" : "return_eligible", pins, `Delivered ${days} day(s) ago, within the ${RETURN_WINDOW_DAYS}-day window; ${eligible.map((i) => i.name).join(", ")} eligible${blocked.length ? `; ${blocked.map((i) => i.name).join(", ")} non-returnable` : ""}.`, { kind, eligible, blocked });
  };

  switch (intent) {
    case "order_status":
      return statusAnswer();

    case "delivery_issue":
      if (state === "delivered") {
        const within = days <= DAMAGE_WINDOW_DAYS;
        return { action: "escalate", codes: ["DELIVERED_NOT_RECEIVED"], queue: QUEUES.DELIVERED_NOT_RECEIVED, reason: `Tracking shows delivered on ${fmtDate(f.delivered_at)} but customer reports non-receipt (${within ? "within" : "outside"} the 48-hour reporting window). Needs a courier investigation by a human.`, scenario: "esc_delivered_not_received", pins: ["SHP-07"], vars: { within } };
      }
      return statusAnswer();

    case "cancel_order":
      if (state === "confirmed") return answer("CANCEL_ELIGIBLE", "cancel_eligible", ["SHP-01"], "Not yet shipped: free cancellation per policy. A human performs the cancellation after review.");
      if (state === "in_transit" || state === "ndr") return answer("CANCEL_AFTER_SHIPPING", cod ? "cancel_shipped_cod" : "cancel_shipped_prepaid", cod ? ["SHP-09", "SHP-06"] : ["SHP-09", "RET-01"], `Already shipped: cannot be cancelled; ${cod ? "COD parcel can be declined at the door" : "accept and return within the window"}.`);
      if (state === "rto_in_transit") return answer("RTO", "rto_cancel", ["SHP-06"], "Order is already returning to origin and will be cancelled automatically on arrival.");
      if (state === "cancelled") return answer("ALREADY_CANCELLED", "already_cancelled", [], "Order already cancelled.");
      return returnOrExchange("return");

    case "return_request":
      return returnOrExchange("return");

    case "exchange_request":
      return returnOrExchange("exchange");

    case "refund_status":
      if (order.refund) return refundAnswer();
      if (state === "rto_in_transit") return answer("RTO", "rto_status", ["SHP-06"], cod ? "COD order in RTO: no payment was collected, so no refund is due." : "Prepaid RTO: refund follows arrival at warehouse.");
      // A refund request on a delivered order with no return on record IS a return request:
      // it must pass the same window and non-returnable checks. (Fix for held-out case H06.)
      if (state === "delivered") return returnOrExchange("return");
      if (state === "confirmed") return answer("CANCEL_ELIGIBLE", "cancel_eligible", ["SHP-01"], "Not shipped; a refund would follow a free cancellation.");
      if (state === "cancelled") return answer("ALREADY_CANCELLED", "already_cancelled", [], "Order cancelled.");
      return answer("CANCEL_AFTER_SHIPPING", cod ? "cancel_shipped_cod" : "cancel_shipped_prepaid", cod ? ["SHP-09", "SHP-06"] : ["SHP-09", "RET-01"], "No refund applies while the order is in transit.");

    case "product_issue":
      if (state !== "delivered") return statusAnswer();
      if (days > DAMAGE_WINDOW_DAYS) {
        return { action: "escalate", codes: ["LATE_DAMAGE_REPORT"], queue: QUEUES.LATE_DAMAGE_REPORT, reason: `Damage reported ${days} days after delivery (policy asks within 48 hours). No exception granted by the agent.`, scenario: "esc_late_damage", pins: ["RET-08"], vars: { days } };
      }
      if (/\b(attached|attaching|sent|sharing|here (is|are)|uploaded)\b.*\b(photo|photos|picture|pictures|image|images|video)\b|\b(photo|photos|picture|pictures|image|images|video)\b.*\b(attached|sent|uploaded)\b/i.test(message)) {
        return { action: "escalate", codes: ["DAMAGE_EVIDENCE_REVIEW"], queue: QUEUES.DAMAGE_EVIDENCE_REVIEW, reason: "Damage reported within 48 hours with photos; a human must verify before any replacement or refund.", scenario: "esc_damage_review", pins: ["RET-08"], vars: {} };
      }
      missing.push("Photos of the item and its packaging");
      return { action: "ask", codes: ["NEED_DAMAGE_PHOTOS"], reason: "Damage reported within 48 hours of delivery; photos are required before review.", scenario: "ask_damage_photos", pins: ["RET-08"], vars: { items: matchItems(message, order.items) } };

    default:
      return statusAnswer();
  }
}
