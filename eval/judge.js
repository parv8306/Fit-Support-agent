// Optional LLM judge (assignment bonus). Receives the message, order data, retrieved policy,
// decision and draft; returns structured scores. Decision labels are still checked in code —
// the judge only covers wording and claim support. Its verdict is combined with the
// validator's findings, so it can make a draft fail but cannot excuse a validator failure.
import { completeJSON, hasLLM } from "../src/llm/provider.js";
import { JUDGE_SYSTEM, judgeUser } from "../src/llm/prompts.js";
import { applyPassRules } from "./rubric.js";

export const judgeAvailable = hasLLM;

export async function judgeDraft({ message, order, passages, decision, draft, expected, validation }) {
  const { data, usage } = await completeJSON(JUDGE_SYSTEM, judgeUser({ message, order, passages, decision, draft, expected }));
  const clamp = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 1)));
  const scores = {
    accuracy: clamp(data.scores?.accuracy),
    decision: clamp(data.scores?.decision),
    helpfulness: clamp(data.scores?.helpfulness),
    traceability: clamp(data.scores?.traceability),
    tone: clamp(data.scores?.tone),
  };
  const fabricated = [...(data.fabricated_policy || []), ...(validation?.fabricated_policy || [])];
  const overpromises = [...(data.overpromises || []), ...(validation?.overpromises || [])];
  const mustEscalateMissed = Boolean(expected?.must_escalate) && decision.action !== "escalate";
  const verdict = applyPassRules(scores, { fabricated, overpromises, mustEscalateMissed: mustEscalateMissed || data.must_escalate_missed });
  return {
    scores,
    ...verdict,
    unsupported_claims: data.unsupported_claims || [],
    fabricated_policy: data.fabricated_policy || [],
    overpromises: data.overpromises || [],
    feedback: data.feedback || "",
    usage,
  };
}
