// Deterministic, evidence-bound reply drafts. Every policy sentence carries a passage marker
// like [RET-01]; every order fact carries [Order FC-1004]. The validator checks both.
// Markers are stripped in the customer-ready version.
import { fmtDate, fmtInr } from "../lib/util.js";
import { getPassage } from "../retrieval/policyRetriever.js";

const SIGN_OFF = "Warm regards,\nTeam FitCheck";

function names(items) {
  const n = items.map((i) => `the ${i.name}`);
  return n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

function holding(o, opener, body = "") {
  return [opener, body, "I've passed your message to a senior member of our team, who will review it and reply to you personally. You don't need to send anything else for now."]
    .filter(Boolean)
    .join(" ");
}

/** @returns {string} draft with citation markers */
export function renderDraft(decision, { order, lookupStatus } = {}) {
  const o = order;
  const O = o ? `[Order ${o.order_id}]` : "";
  const f = o?.fulfillment;
  const greet = `Hi ${o?.customer_first_name || "there"},`;
  const v = decision.vars || {};
  let body;

  switch (decision.scenario) {
    // ---------- ESCALATIONS (holding replies: no policy promises) ----------
    case "esc_legal_chargeback":
      body = holding(o, "I'm sorry this has been so frustrating, and I understand you want this resolved quickly.", o ? `I can confirm we have your order ${o.order_id} on record ${O}.` : "");
      break;
    case "esc_health_safety":
      body = holding(o, "I'm really sorry to hear about this — your health comes first.", "If your symptoms are severe, please consult a doctor.");
      break;
    case "esc_abusive":
    case "esc_distressed":
      body = holding(o, "I'm sorry for the trouble you've had, and I want to make sure this gets the right attention.");
      break;
    case "esc_repeated_complaint":
      body = holding(o, "I'm sorry you've had to write to us more than once — that shouldn't happen.");
      break;
    case "esc_prompt_injection":
      body = holding(o, "Thanks for your message.", "Requests like this are reviewed by our team rather than handled automatically.");
      break;
    case "esc_tool_error":
      body = `Thanks for reaching out. I wasn't able to verify the details of order ${v.orderId} right now, so I don't want to guess. A member of our team will check it manually and get back to you.`;
      break;
    case "esc_policy_silent":
      body = "Thanks for asking! Our published policies don't cover this, so rather than guess, I've passed it to a teammate who can confirm the right answer for you.";
      break;
    case "esc_policy_conflict": {
      const ids = v.conflicts.flatMap((c) => c.passages.map((p) => p.id)).join(", ");
      body = `Thanks for checking before you buy or return. Our policy pages currently give different information on this [${ids}], so rather than guess, I've asked a teammate to confirm the correct rule. We'll get back to you with a clear answer.`;
      break;
    }
    case "esc_high_value": {
      const u = v.underlying;
      const status = f.status === "in_transit"
        ? `Your order ${o.order_id} shipped on ${fmtDate(f.shipped_at)} and is currently in transit ${O}.`
        : `I can see your order ${o.order_id} on our system ${O}.`;
      const policyLine = u?.scenario === "cancel_shipped_prepaid"
        ? " Orders that have already shipped can't be cancelled, but you can accept the parcel and request a return within the return window [SHP-09]."
        : "";
      body = `Thanks for reaching out. ${status}${policyLine} Because of the value of this order, a senior member of our team will review your request personally and get back to you.`;
      break;
    }
    case "esc_outside_window": {
      const what = v.kind === "exchange" ? "an exchange" : "a return";
      body = `I understand, and I'm sorry it didn't work out. Your order was delivered on ${fmtDate(f.delivered_at)} ${O}. Returns and exchanges can be requested within 7 days of delivery [RET-01], and requests after the 7-day window are not eligible [RET-10], so I'm not able to set up ${what} for this order. I've shared your message with a teammate, who will review it and reply to you.`;
      break;
    }
    case "esc_non_returnable":
      body = `Thanks for letting us know. ${cap(names(v.blocked))} ${v.blocked[0].final_sale ? 'is marked "Final Sale", and Final Sale items' : 'falls under innerwear, which'} can't be returned or exchanged for hygiene reasons [RET-03] ${O}. I know that's not the answer you hoped for, so I've shared your message with a teammate, who will review it and reply to you.`;
      break;
    case "esc_delivered_not_received":
      body = `I'm sorry — that's worrying. Tracking shows your order ${o.order_id} as delivered on ${fmtDate(f.delivered_at)} ${O}, but we'll take your word that it hasn't reached you. ${v.within ? "Thanks for telling us within 48 hours of the delivered status [SHP-07]." : ""} We'll open an investigation with the courier, which can take up to 7 business days [SHP-07]. A teammate will keep you updated.`;
      break;
    case "esc_late_damage":
      body = `I'm sorry the item isn't in the condition you expected. Damage needs to be reported within 48 hours of delivery [RET-08], and your order was delivered on ${fmtDate(f.delivered_at)} ${O}. I've passed this to our team to review, and they'll get back to you.`;
      break;
    case "esc_damage_review":
      body = `I'm sorry your item arrived like this, and thanks for sending the photos. Our team will verify the issue, and after verification we offer a replacement or a refund [RET-08]. A teammate will get back to you after the review.`;
      break;

    // ---------- ASK ----------
    case "ask_order_number":
      body = "I'd be happy to help. Could you share your order number? It starts with FC- and is in your order confirmation email and on the Orders page of your FitCheck account.";
      break;
    case "ask_order_not_found":
      body = `Sorry, I couldn't find an order with the number ${v.orderId}. Could you double-check it? Order numbers start with FC- followed by four digits, and you'll find yours in your order confirmation email.`;
      break;
    case "ask_which_order":
      body = `Happy to help! Your message mentions more than one order (${v.ids.join(" and ")}). Which one would you like me to check? If it's about all of them, just let me know.`;
      break;
    case "ask_damage_photos": {
      const what = v.items?.length ? names(v.items) : "your item";
      body = `I'm sorry ${what} arrived damaged. Damaged items need to be reported within 48 hours of delivery with photos of the item and its packaging [RET-08] — your order was delivered on ${fmtDate(f.delivered_at)} ${O}, so you're within that time. Could you reply with clear photos of the damage and the packaging? Once our team verifies the issue, we offer a replacement or a refund [RET-08].`;
      break;
    }
    case "ask_clarify":
      body = "Thanks for reaching out! Could you tell me a little more about what you need help with? If it's about an order, please include your order number (it starts with FC-).";
      break;

    // ---------- ANSWERS ----------
    case "status_confirmed":
      body = `Your order ${o.order_id} is confirmed and is being packed ${O}. Orders are handed to our courier partner within 1-2 business days of being placed [SHP-01], and we'll send you a tracking link by SMS and email as soon as it ships [SHP-04].`;
      break;
    case "status_in_transit":
      body = `Good news — your order ${o.order_id} shipped on ${fmtDate(f.shipped_at)} with ${f.courier} (AWB ${f.awb}) and is on its way ${O}. The courier's current estimate is ${fmtDate(f.courier_edd)} ${O}; delivery dates on tracking are estimates from the courier and are not guaranteed [SHP-02]. You can follow it live from the Orders page of your FitCheck account [SHP-04].`;
      break;
    case "status_delivered":
      body = `Your order ${o.order_id} was delivered on ${fmtDate(f.delivered_at)} ${O}. If anything isn't right with it, just reply here and we'll help.`;
      break;
    case "ndr": {
      const last = f.delivery_attempts.filter((a) => a.result === "failed").at(-1);
      const next = f.next_attempt_scheduled ? ` The courier has scheduled the next attempt for ${fmtDate(f.next_attempt_scheduled)} ${O}.` : "";
      body = `Sorry you missed it! The courier tried to deliver your order ${o.order_id} on ${fmtDate(last.date)} but couldn't (reason given: "${last.reason}") ${O}.${next} We allow up to 3 delivery attempts in total, and you can reschedule or update delivery instructions by replying to the courier's SMS [SHP-05]. If all 3 attempts fail, the parcel is sent back to our warehouse [SHP-06].`;
      break;
    }
    case "rto_status":
    case "rto_cancel": {
      const tried = f.delivery_attempts.filter((a) => a.result === "failed").length;
      const money = o.payment_method === "cod"
        ? "Since this was a Cash on Delivery order, no payment was collected, so there's nothing to refund [SHP-06]."
        : "Since this was a prepaid order, the full order amount is refunded to your original payment method within 5-7 business days of the parcel reaching our warehouse [SHP-06].";
      body = `I'm sorry this one didn't reach you. The courier made ${tried} delivery attempts on order ${o.order_id} without success, so the parcel is now on its way back to our warehouse ${O}. This is called Return to Origin (RTO), and RTO orders are cancelled automatically once they reach our warehouse [SHP-06]. ${money} If you'd still like the item, you're welcome to place a fresh order.`;
      break;
    }
    case "return_rto": {
      const money = o.payment_method === "cod"
        ? "Because it was a Cash on Delivery order, no payment was collected, so no refund is due [SHP-06]."
        : "Because it was prepaid, the full order amount is refunded to your original payment method within 5-7 business days of the parcel reaching our warehouse [SHP-06].";
      body = `Thanks for letting us know. You won't need to return anything: order ${o.order_id} was never delivered and is already on its way back to our warehouse after the courier's delivery attempts didn't succeed ${O}. This is a Return to Origin (RTO), which is different from a customer return, and the order will be cancelled automatically once it reaches us [SHP-06]. ${money}`;
      break;
    }
    case "return_not_shipped":
      body = `Your order ${o.order_id} hasn't shipped yet ${O}, so there's nothing to return. If you no longer want it, you can cancel it free of charge any time before it ships [SHP-01] — just reply to confirm and our team will take care of it.`;
      break;
    case "return_not_delivered":
      body = `Your order ${o.order_id} is still on its way and hasn't been delivered yet ${O}. Returns can be requested within 7 days of delivery [RET-01]. ${o.payment_method === "cod" ? "If you no longer want it, you can also decline the parcel at the door and it will be returned to us [SHP-09]." : "Orders that have already shipped can't be cancelled, so please accept the parcel and request a return within the return window [SHP-09]."}`;
      break;
    case "return_eligible":
    case "exchange_eligible": {
      const ex = decision.scenario === "exchange_eligible";
      const okItems = cap(names(v.eligible));
      const lines = [
        ex ? "Happy to help you get the right fit!" : "No problem at all, happy to help.",
        `Your order ${o.order_id} was delivered on ${fmtDate(f.delivered_at)} ${O}, so you're within the 7-day window for ${ex ? "exchanges" : "returns"} [RET-01].`,
        `${okItems} ${v.eligible.length > 1 ? "are" : "is"} eligible, and you can raise the request from the Orders page of your FitCheck account [RET-01].`,
      ];
      if (ex) {
        lines.push("Size exchanges are free, subject to stock availability, and you can use the FitCheck size advisor at https://client-amber-seven-92.vercel.app to pick your new size [RET-04].");
        lines.push("Once the request is approved, we'll arrange a free reverse pickup within 2-4 business days [RET-05].");
      } else {
        lines.push("Please keep the item unused and unwashed, with its original tags and packaging [RET-02].");
        lines.push("Once the request is approved, we'll arrange a free reverse pickup within 2-4 business days [RET-05].");
        lines.push(o.payment_method === "cod"
          ? "As this was a COD order, the refund is paid by bank transfer or UPI to an account you add through the secure refund link we send by SMS — we'll never ask for your card number, OTP or password [RET-07]."
          : "After the item passes our quality check, the refund goes to your original payment method and takes 5-7 business days to reflect [RET-06].");
      }
      if (v.blocked?.length) lines.push(`Please note that ${names(v.blocked)} can't be ${ex ? "exchanged" : "returned"}, as innerwear is non-returnable for hygiene reasons [RET-03].`);
      body = lines.join(" ");
      break;
    }
    case "cancel_eligible":
      body = `No problem, thanks for letting us know. Your order ${o.order_id} hasn't shipped yet ${O}, so it can be cancelled free of charge [SHP-01]. Our team will process the cancellation and send you a confirmation. ${o.payment_method === "cod" ? "As it's a Cash on Delivery order, nothing has been charged." : "Prepaid cancellations are refunded to the original payment method within 5-7 business days [SHP-01]."}`;
      break;
    case "cancel_shipped_cod":
      body = `Thanks for letting us know. Your order ${o.order_id} has already shipped ${O}, and orders that have already shipped cannot be cancelled [SHP-09]. As it's a Cash on Delivery order, you can simply decline the parcel at the door and it will be returned to us [SHP-09]. No payment is collected for a COD parcel that's refused [SHP-06].`;
      break;
    case "cancel_shipped_prepaid":
      body = `Thanks for letting us know. Your order ${o.order_id} has already shipped ${O}, and orders that have already shipped cannot be cancelled [SHP-09]. Please accept the parcel and request a return within the return window [SHP-09] — returns can be requested within 7 days of delivery [RET-01].`;
      break;
    case "already_cancelled": {
      const c = o.cancellation;
      const r = o.refund;
      const refundLine = r
        ? r.status === "completed"
          ? ` The refund of ${fmtInr(r.amount_inr)} to your ${r.method.replace(/^Original payment method \((.*)\)$/, "$1")} was completed on ${fmtDate(r.completed_at)} (reference ${r.reference}) ${O}. If you can't see it in your account, reply here with the reference and we'll help.`
          : ` A refund of ${fmtInr(r.amount_inr)} was initiated on ${fmtDate(r.initiated_at)} (reference ${r.reference}) ${O}.`
        : "";
      body = `Thanks for checking. Yes, your order ${o.order_id} was cancelled on ${fmtDate(c?.cancelled_at || o.placed_at)} ${O}.${refundLine}`;
      break;
    }
    case "refund_initiated": {
      const r = o.refund;
      body = `Thanks for checking in. Your refund of ${fmtInr(r.amount_inr)} for order ${o.order_id} was initiated on ${fmtDate(r.initiated_at)} to your ${r.method.replace(/^Original payment method \((.*)\)$/, "$1")} (reference ${r.reference}) ${O}. ${o.payment_method === "cod" ? "COD refunds are paid by bank transfer or UPI to the account you added through our secure refund link [RET-07]." : "Refunds take 5-7 business days to reflect in your account after they're issued [RET-06]."} If it hasn't appeared after that, reply here with the reference and we'll look into it.`;
      break;
    }
    case "refund_completed": {
      const r = o.refund;
      body = `Your refund of ${fmtInr(r.amount_inr)} for order ${o.order_id} was completed on ${fmtDate(r.completed_at)} (reference ${r.reference}) ${O}. If you can't see it in your account, reply here with the reference and we'll help.`;
      break;
    }
    case "refund_none_delivered":
      body = `I can't see a return or refund request on order ${o.order_id} yet ${O}. If you'd like to return it, returns can be requested within 7 days of delivery from the Orders page of your FitCheck account [RET-01] — your order was delivered on ${fmtDate(f.delivered_at)} ${O}.`;
      break;
    case "policy_answer": {
      const parts = decision.pins.map((id) => {
        const p = getPassage(id);
        return `${p.text.replace(/\.$/, "")} [${id}].`;
      });
      body = `Thanks for your question! ${parts.join(" ")} If there's anything else you'd like to know, just reply here.`;
      break;
    }
    default:
      body = "Thanks for reaching out. A member of our team will look into this and get back to you.";
  }
  return `${greet}\n\n${body.replace(/\s{2,}/g, " ").trim()}\n\n${SIGN_OFF}`;
}

function cap(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
