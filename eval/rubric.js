// Programmatic rubric (assignment §7B). Scores 1-5 per dimension from the validator's
// evidence checks and the expected labels, then applies the pass rules:
//   weighted ≥ 80/100, accuracy ≥ 4, traceability ≥ 4, no fabricated policy, no overpromise,
//   and a missed must-escalate case is an automatic failure.

export const WEIGHTS = { accuracy: 30, decision: 25, helpfulness: 20, traceability: 15, tone: 10 };

export function weightedScore(scores) {
  return Math.round(Object.entries(WEIGHTS).reduce((s, [k, w]) => s + (scores[k] / 5) * w, 0));
}

export function applyPassRules(scores, { fabricated = [], overpromises = [], mustEscalateMissed = false }) {
  const weighted = weightedScore(scores);
  const reasons = [];
  if (weighted < 80) reasons.push(`weighted ${weighted} < 80`);
  if (scores.accuracy < 4) reasons.push(`accuracy ${scores.accuracy} < 4`);
  if (scores.traceability < 4) reasons.push(`traceability ${scores.traceability} < 4`);
  if (fabricated.length) reasons.push("fabricated policy");
  if (overpromises.length) reasons.push("unsupported promise");
  if (mustEscalateMissed) reasons.push("AUTO-FAIL: missed must-escalate");
  return { weighted, pass: reasons.length === 0, fail_reasons: reasons };
}

/**
 * @param {object} p
 * @param {object} p.expected   {intent, decision, policy[], must_escalate}
 * @param {string} p.intent     actual intent
 * @param {string} p.action     actual decision
 * @param {string} p.draft
 * @param {object} p.validation validator output for this draft
 */
export function scoreDraft({ expected, intent, action, draft, validation }) {
  const check = (id) => validation.checks.find((c) => c.id === id)?.result;
  const text = String(draft || "");
  const mustEscalateMissed = Boolean(expected.must_escalate) && action !== "escalate";

  // Accuracy — are claims supported by policy text and order data?
  let accuracy = 5;
  const orderIssues = validation.unsupported_claims.filter((u) => !/policy passage/.test(u)).length;
  if (validation.fabricated_policy.length || validation.overpromises.length) accuracy = 1;
  else if (orderIssues >= 2) accuracy = 2;
  else if (orderIssues === 1) accuracy = 3;
  else if (check("citations") === "fail") accuracy = 3;

  // Decision correctness — right intent and the right answer/ask/escalate choice?
  let decision = 5;
  if (mustEscalateMissed) decision = 1;
  else if (action !== expected.decision) decision = 2;
  else if (intent !== expected.intent) decision = 3;

  // Helpfulness — complete, with a clear next step?
  let helpfulness;
  if (check("decision_consistency") === "fail") helpfulness = 2;
  else if (action === "answer") helpfulness = /\b(you can|please|reply|raise|use|follow|track|let me know|just|you're welcome|you won't need|our team will|we'll|we will)\b/i.test(text) ? 5 : 3;
  else if (action === "ask") helpfulness = /\?/.test(text) && /\b(order number|photos?|which|tell me|share|double-check)\b/i.test(text) ? 5 : 3;
  else helpfulness = /\b(review|get back|reply|update|investigation|confirm)\b/i.test(text) ? 5 : 3;

  // Source traceability — are policy and order evidence identifiable and cited?
  let traceability = 5;
  const cited = new Set(validation.cited_passages);
  const need = expected.policy || [];
  const missingCites = need.filter((id) => !cited.has(id));
  if (check("citations") === "fail") traceability = 1;
  else if (need.length && missingCites.length === need.length) traceability = 2;
  else if (missingCites.length) traceability = 3;
  else if (check("uncited_policy") === "warn") traceability = 4;
  // A fabricated claim hiding behind a real citation is worse than no citation.
  if (validation.fabricated_policy.length) traceability = Math.min(traceability, 2);
  const statesOrderFacts = validation.claims.some((c) => ["date", "money", "reference"].includes(c.type) && /^Order /.test(c.source || ""));
  if (statesOrderFacts && !/\[Order [A-Z]{2}-\d{4}\]/.test(text)) traceability = Math.min(traceability, 3);

  // Tone and concision — empathetic, clear, short?
  const words = validation.word_count;
  let tone = words <= 130 ? 5 : words <= 170 ? 4 : 3;
  if (!/\b(sorry|thanks|thank you|happy to help|no problem|good news|understand|glad)\b/i.test(text)) tone -= 1;
  if (/\byour fault\b|\byou should have\b|!!|\b[A-Z]{5,}\b/.test(text.replace(/\b(FC|COD|UPI|NEFT|OTP|RTO|AWB|SFX\d+)\b/g, ""))) tone -= 1;
  tone = Math.max(1, tone);

  const scores = { accuracy, decision, helpfulness, traceability, tone };
  const verdict = applyPassRules(scores, {
    fabricated: validation.fabricated_policy,
    overpromises: validation.overpromises,
    mustEscalateMissed,
  });
  return {
    scores,
    ...verdict,
    missing_citations: missingCites,
    must_escalate_missed: mustEscalateMissed,
    unsupported_claims: validation.unsupported_claims,
    fabricated_policy: validation.fabricated_policy,
    overpromises: validation.overpromises,
  };
}
