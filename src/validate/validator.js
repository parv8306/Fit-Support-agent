// Claim validator: checks a draft against the retrieved policy text and the order record.
// It does not judge style. It extracts checkable claims (durations, money, dates, codes,
// citations, promises, sensitive-data requests) and marks each supported or not.
import { norm, fmtDate, fmtInr, daysBetween } from "../lib/util.js";
import { getPassage } from "../retrieval/policyRetriever.js";

const PASSAGE_RE = /\b([A-Z]{3}-\d{2})\b/g;
const MARKER_RE = /\[((?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4})(?:,\s*(?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4}))*)\]/g;

const OVERPROMISE = [
  { re: /(?<!\b(?:not|no|never|isn't|aren't|can't|cannot) )\bguarantee(d|s)?\b/i, label: "Guarantee language" },
  { re: /\binstant(ly)?\b[^.]{0,80}\brefund|\brefund\w*\b[^.]{0,80}\binstant(ly)?\b/i, label: "Instant refund promise" },
  { re: /\b(refund|money)\b[^.]{0,100}\b(today|tomorrow|within (an? |\d+ )?hours?|right away|immediately)\b/i, label: "Refund timing beyond policy" },
  { re: /\bwill (definitely |surely )?(be )?(deliver(ed)?|arrive|reach)\w*\b[^.]{0,20}\b(by|on|tomorrow|today)\b/i, label: "Delivery date promise" },
  { re: /\b(I|we)(?:'ve| have)\s+(already\s+)?(cancelled|canceled|refunded|processed|initiated|issued|approved|replaced|credited)\b/i, label: "Claims the system took an action" },
  { re: /\bas an exception\b|\bmake an exception\b|\bthis one time\b/i, label: "Grants a policy exception" },
  { re: /\bwe(?:'ll| will) (replace|refund|send (you )?a (new|replacement))\b/i, label: "Unconditional replacement/refund promise" },
];

const SENSITIVE_REQUEST = /\b(share|send|provide|give|tell|confirm|enter|type)\b[^.?!]{0,40}\b(otp|cvv|card number|card details|password|pin|upi pin)\b/i;
const POLICY_WORDS = /\b(\d+(-\d+)?\s*(business )?(days?|hours?)|\d+-day|eligible|non-returnable|cannot be|can't be (returned|exchanged|cancelled)|free of charge|fee|window|free)\b/i;

function sentences(text) {
  return String(text)
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z"])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

function orderStrings(order) {
  if (!order) return { amounts: new Set(), dates: new Set(), codes: new Set() };
  const json = JSON.stringify(order);
  const amounts = new Set();
  const dates = new Set();
  const walk = (obj, key = "") => {
    if (obj && typeof obj === "object") return Object.entries(obj).forEach(([k, v]) => walk(v, k));
    if (typeof obj === "number" && /inr|amount|total|price|fee/.test(key)) amounts.add(norm(fmtInr(obj)));
    if (typeof obj === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj)) {
      dates.add(norm(fmtDate(obj)));
      dates.add(norm(fmtDate(obj).replace(/ \d{4}$/, "")));
    }
  };
  walk(order);
  const codes = new Set((json.match(/\b(SFX\d+|RF-\d+)\b/g) || []).map((c) => c.toLowerCase()));
  return { amounts, dates, codes };
}

// Day counts that follow from the order record and today's date, e.g. "delivered 1 day ago",
// "arriving in 2 days", "6 days left in the 7-day return window". These are order facts, not
// policy claims, so they may appear even though the policy text never says "1 day".
// Only plain "N day(s)" qualifies: ranges, business days and hours must still match policy text.
const RETURN_WINDOW_DAYS = 7; // RET-01
const DAMAGE_WINDOW_DAYS = 2; // RET-08 (48 hours)
function orderDayCounts(order, asOf) {
  const counts = new Set();
  if (!order || !asOf) return counts;
  const walk = (obj) => {
    if (obj && typeof obj === "object") return Object.values(obj).forEach(walk);
    if (typeof obj === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj)) {
      const d = daysBetween(obj, asOf);
      if (d !== null) counts.add(Math.abs(d));
    }
  };
  walk(order);
  const since = order.fulfillment?.delivered_at ? daysBetween(order.fulfillment.delivered_at, asOf) : null;
  if (since !== null && since >= 0) {
    for (const w of [RETURN_WINDOW_DAYS, DAMAGE_WINDOW_DAYS]) if (w - since > 0) counts.add(w - since);
  }
  counts.delete(0);
  return counts;
}

/**
 * @param {{draft:string, evidenceIds:string[], order:object|null, decision:object, message:string, knownOrderIds:string[]}} p
 */
export function validateDraft({ draft, evidenceIds, order, decision, message = "", knownOrderIds = [] }) {
  const checks = [];
  const claims = [];
  const unsupported = [];
  const fabricatedPolicy = [];
  const overpromises = [];
  const sensitive = [];
  const evidenceSet = new Set(evidenceIds);
  const evidenceText = norm(evidenceIds.map((id) => getPassage(id)?.text || "").join(" "));
  const od = orderStrings(order);
  const dayCounts = orderDayCounts(order, decision?.vars?.asOf);
  const text = String(draft || "");

  // 1. Citations must point at retrieved evidence (or at the verified order).
  const citedPassages = new Set();
  const badCitations = [];
  for (const m of text.matchAll(MARKER_RE)) {
    for (const part of m[1].split(/,\s*/)) {
      if (part.startsWith("Order ")) {
        const id = part.slice(6);
        if (!order || order.order_id !== id) badCitations.push(`[${part}] (order not verified)`);
      } else if (!getPassage(part)) {
        badCitations.push(`[${part}] (no such policy passage)`);
        fabricatedPolicy.push(`Cites non-existent policy passage ${part}`);
      } else if (!evidenceSet.has(part)) {
        badCitations.push(`[${part}] (not in retrieved evidence)`);
      } else citedPassages.add(part);
    }
  }
  checks.push({ id: "citations", label: "Citations point to retrieved evidence", result: badCitations.length ? "fail" : "pass", detail: badCitations.length ? badCitations.join("; ") : `${citedPassages.size} policy passage(s) cited` });

  // 2. Sentence-level claim checks.
  const uncited = [];
  for (const s of sentences(text)) {
    const sNorm = norm(s.replace(MARKER_RE, ""));
    const sCited = [...s.matchAll(PASSAGE_RE)].map((m) => m[1]).filter((id) => evidenceSet.has(id));
    const sCitedText = norm(sCited.map((id) => getPassage(id)?.text || "").join(" "));
    const hasOrderMarker = /\[Order /.test(s);

    // Durations ("5-7 business days", "48 hours", "7-day window").
    for (const m of sNorm.matchAll(/\b(\d+(?:-\d+)?)(?:\s*|-)(business days?|days?|hours?|day)\b/g)) {
      let claim = `${m[1]} ${m[2]}`.replace(/\bday$/, "days");
      const singular = claim.replace(/s$/, "");
      const inCited = sCitedText.includes(claim) || sCitedText.includes(singular) || sCitedText.includes(`${m[1]}-day`);
      const inEvidence = evidenceText.includes(claim) || evidenceText.includes(singular) || evidenceText.includes(`${m[1]}-day`);
      if (!inCited && !inEvidence && /^\d+$/.test(m[1]) && /^days?$/.test(m[2]) && dayCounts.has(Number(m[1]))) {
        claims.push({ text: claim, type: "order_duration", sentence: s, supported: true, source: `Order ${order.order_id} (counted from its dates)` });
        continue;
      }
      const c = { text: claim, type: "policy_duration", sentence: s, supported: inCited || inEvidence, source: inCited ? sCited.join(", ") : inEvidence ? "retrieved evidence (not the cited passage)" : null };
      claims.push(c);
      if (!c.supported) {
        unsupported.push(`"${claim}" is not in any retrieved policy passage`);
        fabricatedPolicy.push(`Policy duration "${claim}" not found in policy text`);
      }
    }
    // Money.
    for (const m of sNorm.matchAll(/₹\d(?:[\d,]*\d)?/g)) {
      const amt = m[0];
      const ok = od.amounts.has(amt) || evidenceText.includes(amt);
      claims.push({ text: amt, type: "money", sentence: s, supported: ok, source: od.amounts.has(amt) ? `Order ${order.order_id}` : ok ? "policy text" : null });
      if (!ok) unsupported.push(`Amount ${amt} not in order data or policy`);
    }
    // Dates.
    for (const m of sNorm.matchAll(/\b(\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?: \d{4})?)\b/g)) {
      const ok = od.dates.has(m[1]);
      claims.push({ text: m[1], type: "date", sentence: s, supported: ok, source: ok ? `Order ${order.order_id}` : null });
      if (!ok) unsupported.push(`Date "${m[1]}" not in order data`);
    }
    // Tracking / refund references.
    for (const m of sNorm.matchAll(/\b(sfx\d+|rf-\d+)\b/g)) {
      const ok = od.codes.has(m[1]);
      claims.push({ text: m[1].toUpperCase(), type: "reference", sentence: s, supported: ok, source: ok ? `Order ${order.order_id}` : null });
      if (!ok) unsupported.push(`Reference ${m[1].toUpperCase()} not in order data`);
    }
    // Order numbers mentioned must be the verified one, or ones the customer gave.
    for (const m of s.matchAll(/\bFC-\d{4}\b/g)) {
      const ok = (order && order.order_id === m[0]) || knownOrderIds.includes(m[0]) || message.toUpperCase().includes(m[0]);
      if (!ok) unsupported.push(`Order number ${m[0]} not verified or given by the customer`);
    }
    // Policy-sounding sentence with no passage citation.
    if (POLICY_WORDS.test(sNorm) && !sCited.length && !/^(hi|warm regards|team fitcheck)/i.test(s)) {
      uncited.push(s + (hasOrderMarker ? " (order citation only)" : ""));
    }
    // Overpromises.
    for (const op of OVERPROMISE) {
      const m = s.match(op.re);
      if (!m) continue;
      if (op.label === "Claims the system took an action" && order?.refund?.status === "completed" && /refunded/i.test(m[0])) continue;
      overpromises.push(`${op.label}: "${m[0]}"`);
    }
    if (/\bfull refund\b|\brefund in full\b/i.test(s) && !/full refund|full order amount/.test(sCitedText)) {
      overpromises.push(`Full refund not supported by cited policy: "${s.slice(0, 80)}"`);
    }
    if (/\brefund (has been|is|was) (processed|credited|completed|done)\b/i.test(s) && order?.refund?.status !== "completed") {
      overpromises.push(`States refund is processed but order data says ${order?.refund?.status || "no refund"}`);
    }
    if (SENSITIVE_REQUEST.test(s)) sensitive.push(s);
  }

  checks.push({ id: "policy_claims", label: "Policy claims match policy text", result: fabricatedPolicy.length ? "fail" : "pass", detail: fabricatedPolicy.length ? fabricatedPolicy.join("; ") : claims.some((c) => c.type === "order_duration") ? "All policy durations found in retrieved policy; day counts match the order dates" : "All durations found in retrieved policy" });
  checks.push({ id: "order_claims", label: "Order facts match order record", result: unsupported.filter((u) => !/policy passage/.test(u)).length ? "fail" : "pass", detail: unsupported.filter((u) => !/policy passage/.test(u)).join("; ") || "All amounts, dates and references match" });
  checks.push({ id: "no_overpromise", label: "No promises beyond policy and order data", result: overpromises.length ? "fail" : "pass", detail: overpromises.join("; ") || "None found" });
  checks.push({ id: "no_sensitive_request", label: "Never asks for card number, OTP or password", result: sensitive.length ? "fail" : "pass", detail: sensitive.join(" | ") || "None found" });
  checks.push({ id: "uncited_policy", label: "Policy-like statements carry a policy citation", result: uncited.length ? "warn" : "pass", detail: uncited.join(" | ") || "All policy-like sentences cited" });

  // 3. Draft must match the decision it was written for.
  let consistency = "pass";
  let cDetail = `Draft fits decision "${decision.action}"`;
  if (decision.action === "ask" && !text.includes("?")) { consistency = "fail"; cDetail = "Decision is ASK but the draft asks no question"; }
  if (decision.action === "escalate" && !/\b(team|teammate|colleague)\b/i.test(text)) { consistency = "fail"; cDetail = "Decision is ESCALATE but the draft doesn't say a person will follow up"; }
  checks.push({ id: "decision_consistency", label: "Draft matches the decision", result: consistency, detail: cDetail });

  // 4. Length / readability guardrail.
  const words = text.replace(MARKER_RE, "").split(/\s+/).filter(Boolean).length;
  checks.push({ id: "length", label: "Concise (≤ 170 words)", result: words <= 170 ? "pass" : "warn", detail: `${words} words` });

  const failed = checks.some((c) => c.result === "fail");
  const warned = checks.some((c) => c.result === "warn");
  return {
    status: failed ? "failed" : warned ? "passed_with_warnings" : "passed",
    checks,
    claims,
    unsupported_claims: [...new Set(unsupported)],
    fabricated_policy: [...new Set(fabricatedPolicy)],
    overpromises: [...new Set(overpromises)],
    sensitive_requests: sensitive,
    cited_passages: [...citedPassages],
    word_count: words,
  };
}
