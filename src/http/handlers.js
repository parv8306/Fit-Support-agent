// HTTP handlers shared by the local server (server.js) and Vercel functions (api/*.js).
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT, defaultConfig, AGENT_VERSION } from "../config.js";
import { runAgent } from "../agent.js";
import { loadPolicy } from "../retrieval/policyRetriever.js";
import { INTENTS } from "../nlu/intents.js";
import { hasLLM, providerName, modelName } from "../llm/provider.js";

const readJSON = (...p) => {
  const f = join(ROOT, ...p);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
};

export async function triage(body) {
  const message = String(body?.message ?? "").slice(0, 4000);
  if (!message.trim()) return { status: 400, json: { error: "message is required" } };
  const mode = ["rules", "llm", "auto"].includes(body?.mode) ? body.mode : undefined;
  if (mode === "llm" && !hasLLM()) return { status: 400, json: { error: "LLM mode needs GEMINI_API_KEY or OPENAI_API_KEY on the server" } };
  const packet = await runAgent(
    { message, order_number: body?.order_number ? String(body.order_number).slice(0, 40) : undefined, prior_contacts: Number(body?.prior_contacts) || 0 },
    { config: mode ? { mode } : {} },
  );
  return { status: 200, json: packet };
}

export function meta() {
  const cfg = defaultConfig();
  const golden = readJSON("eval", "golden_cases.json")?.cases || [];
  const heldout = readJSON("eval", "heldout_cases.json")?.cases || [];
  const orders = readJSON("data", "orders.mock.json");
  const { snapshot } = loadPolicy();
  const sample = (c, set) => ({ id: c.id, set, coverage: c.coverage, message: c.message, order_number: c.order_number || null, prior_contacts: c.prior_contacts || 0, expected: c.expected });
  return {
    status: 200,
    json: {
      agent_version: AGENT_VERSION,
      as_of: cfg.asOfDate,
      high_value_threshold_inr: cfg.highValueThresholdInr,
      retrieval: cfg.retrieval,
      llm: { available: hasLLM(), provider: providerName(), model: modelName() },
      intents: INTENTS,
      samples: [...golden.map((c) => sample(c, "golden")), ...heldout.map((c) => sample(c, "heldout"))],
      orders,
      policy: snapshot,
    },
  };
}

// Real LLM-mode and LLM-judge runs (saved by `npm run eval -- --mode llm` / `--judge`), if present.
function aiSummary() {
  const llm = readJSON("eval", "results", "eval-golden-llm-hybrid.json");
  const judge = readJSON("eval", "results", "eval-golden-rules-hybrid-judge.json");
  const heldout = readJSON("eval", "results", "eval-heldout-llm-hybrid.json");
  if (!llm && !judge && !heldout) return null;
  return {
    model: llm?.model || judge?.model || heldout?.model || modelName(),
    golden_llm: llm && { generated_at: llm.generated_at, metrics: llm.latest.metrics, stability: llm.stability },
    heldout_llm: heldout && { generated_at: heldout.generated_at, metrics: heldout.latest.metrics },
    judge: judge && {
      generated_at: judge.generated_at,
      metrics: judge.latest.metrics,
      judge_pass_rate: Math.round((judge.latest.results.filter((r) => r.judge?.pass).length / judge.latest.results.length) * 1000) / 10,
      judged_cases: judge.latest.results.length,
      controls: judge.latest.controls.map((c) => ({ id: c.id, flaw: c.flaw, rubric_pass: c.rubric.pass, judge_pass: c.judge?.pass ?? null, judge_scores: c.judge?.scores ?? null, judge_feedback: c.judge?.feedback ?? "" })),
      calibration: judge.calibration,
    },
  };
}

export function evalReport() {
  const history = existsSync(join(ROOT, "eval", "results", "history"))
    ? readdirSync(join(ROOT, "eval", "results", "history")).filter((f) => f.endsWith(".json")).sort()
    : [];
  const strip = (r) => r && { ...r, latest: r.latest && { ...r.latest, results: r.latest.results.map(({ _packet, ...x }) => x) } };
  return {
    status: 200,
    json: {
      golden: strip(readJSON("eval", "results", "latest.json")),
      heldout: strip(readJSON("eval", "results", "eval-heldout-rules-hybrid.json")),
      ai: aiSummary(),
      history: history.map((f) => {
        const r = readJSON("eval", "results", "history", f);
        return { file: f, set: r.config?.set || "golden", metrics: r.latest.metrics, calibration: r.calibration };
      }),
    },
  };
}
