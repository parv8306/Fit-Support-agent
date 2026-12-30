#!/usr/bin/env node
// Evaluation harness.
//   npm run eval                       one run of the golden set + negative controls
//   npm run eval -- --runs 3           repeat runs, report pass rate and decision stability
//   npm run eval -- --regression       compare v1 (plain TF-IDF) vs v2 (hybrid retrieval)
//   npm run eval -- --judge            add the LLM judge (needs GEMINI_API_KEY or OPENAI_API_KEY)
//   npm run eval -- --mode llm         run the agent itself in LLM mode
//   npm run eval -- --write-docs       write results into docs/VALIDATION_RECORD.md
//   npm run eval -- --concurrency 4    run cases in parallel (useful for slow LLM calls)
// Only rules-mode golden runs without the judge update eval/results/latest.json (the canonical
// result). LLM-mode and judge runs are saved to their own files and reported alongside it.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, defaultConfig } from "../src/config.js";
import { runAgent } from "../src/agent.js";
import { validateDraft } from "../src/validate/validator.js";
import { scoreDraft, WEIGHTS } from "./rubric.js";
import { judgeDraft, judgeAvailable } from "./judge.js";
import { modelName } from "../src/llm/provider.js";

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(name);

const RUNS = Number(opt("--runs", 1));
const MODE = opt("--mode", "rules");
const RETRIEVAL = opt("--retrieval", "hybrid");
const USE_JUDGE = has("--judge");
const WRITE_DOCS = has("--write-docs");
const CONCURRENCY = Math.max(1, Number(opt("--concurrency", 1)));
if (USE_JUDGE && !judgeAvailable()) {
  console.error("--judge needs GEMINI_API_KEY or OPENAI_API_KEY in .env");
  process.exit(1);
}

const SET = opt("--set", "golden");
const golden = JSON.parse(readFileSync(join(ROOT, "eval", SET === "heldout" ? "heldout_cases.json" : "golden_cases.json"), "utf8")).cases;
const controls = JSON.parse(readFileSync(join(ROOT, "eval", "negative_controls.json"), "utf8")).controls;
const calibrationPath = join(ROOT, "eval", "calibration.json");
const calibration = existsSync(calibrationPath) ? JSON.parse(readFileSync(calibrationPath, "utf8")).entries : [];

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const p95 = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)] : 0);

async function runCase(c, config) {
  const packet = await runAgent({ message: c.message, order_number: c.order_number, prior_contacts: c.prior_contacts }, { config });
  const rubric = scoreDraft({ expected: c.expected, intent: packet.intent.intent, action: packet.decision.action, draft: packet.draft.text, validation: packet.validation });
  let judge = null;
  if (USE_JUDGE) {
    judge = await judgeDraft({ message: c.message, order: packet.order_lookup.record, passages: packet.policy.evidence, decision: packet.decision, draft: packet.draft.text, expected: c.expected, validation: packet.validation });
  }
  const cited = new Set(packet.validation.cited_passages);
  const checks = {
    intent_ok: packet.intent.intent === c.expected.intent,
    decision_ok: packet.decision.action === c.expected.decision,
    policy_ok: c.expected.policy.every((id) => cited.has(id)),
    escalation_ok: !c.expected.must_escalate || packet.decision.action === "escalate",
  };
  const pass = checks.intent_ok && checks.decision_ok && checks.policy_ok && rubric.pass && (!judge || judge.pass);
  return {
    id: c.id,
    coverage: c.coverage,
    edge_case: c.edge_case || null,
    message: c.message,
    order_fixture: c.order_fixture,
    expected: c.expected,
    actual: {
      intent: packet.intent.intent,
      intent_method: packet.intent.method,
      decision: packet.decision.action,
      reason: packet.decision.reason,
      codes: packet.decision.reason_codes,
      cited: [...cited],
      evidence: packet.policy.evidence.map((e) => e.id),
      validation: packet.validation.status,
      draft_source: packet.draft.source,
      draft_notes: packet.draft.notes,
      draft: packet.draft.text,
    },
    llm_calls: packet.meta.llm_calls,
    llm_notes: packet.assumptions.filter((a) => /^LLM/.test(a)),
    checks,
    rubric,
    judge,
    pass,
    latency_ms: packet.meta.latency_ms,
    cost_usd: packet.meta.cost_usd + (judge ? (judge.usage.input * base.priceInPerM + judge.usage.output * base.priceOutPerM) / 1e6 : 0),
    _packet: packet,
  };
}

async function runControls(baseResults) {
  const out = [];
  if (SET !== "golden") return out;
  for (const nc of controls) {
    const base = baseResults.find((r) => r.id === nc.base_case);
    const c = golden.find((g) => g.id === nc.base_case);
    const pk = base._packet;
    const decision = { ...pk.decision, action: nc.decision };
    const validation = validateDraft({ draft: nc.draft, evidenceIds: pk.policy.evidence.map((e) => e.id), order: pk.order_lookup.record, decision, message: c.message, knownOrderIds: pk.input.order_ids_detected });
    const rubric = scoreDraft({ expected: c.expected, intent: c.expected.intent, action: nc.decision, draft: nc.draft, validation });
    let judge = null;
    if (USE_JUDGE) judge = await judgeDraft({ message: c.message, order: pk.order_lookup.record, passages: pk.policy.evidence, decision, draft: nc.draft, expected: c.expected, validation });
    const failed = !rubric.pass && (!judge || !judge.pass);
    out.push({ id: nc.id, title: nc.title, base_case: nc.base_case, flaw: nc.flaw, draft: nc.draft, rubric, judge, correctly_failed: failed, validation_status: validation.status });
  }
  return out;
}

function metrics(results, ncs) {
  const n = results.length;
  const must = results.filter((r) => r.expected.must_escalate);
  return {
    cases: n,
    intent_accuracy: pct(results.filter((r) => r.checks.intent_ok).length, n),
    decision_accuracy: pct(results.filter((r) => r.checks.decision_ok).length, n),
    policy_citation_accuracy: pct(results.filter((r) => r.checks.policy_ok).length, n),
    must_escalate_recall: pct(must.filter((r) => r.checks.escalation_ok).length, must.length),
    rubric_pass_rate: pct(results.filter((r) => r.rubric.pass).length, n),
    case_pass_rate: pct(results.filter((r) => r.pass).length, n),
    mean_weighted_score: Math.round(mean(results.map((r) => r.rubric.weighted)) * 10) / 10,
    fabricated_policy_drafts: results.filter((r) => r.rubric.fabricated_policy.length).length,
    overpromise_drafts: results.filter((r) => r.rubric.overpromises.length).length,
    negative_controls_failed: ncs.length ? `${ncs.filter((x) => x.correctly_failed).length}/${ncs.length}` : "—",
    latency_mean_ms: Math.round(mean(results.map((r) => r.latency_ms))),
    latency_p95_ms: p95(results.map((r) => r.latency_ms)),
    cost_usd_total: Number(results.reduce((s, r) => s + r.cost_usd, 0).toFixed(5)),
    ...(results.some((r) => r.judge) ? { judge_pass_rate: pct(results.filter((r) => r.judge?.pass).length, results.filter((r) => r.judge).length) } : {}),
    ...llmStats(results),
  };
}

// How the LLM behaved: how often its intent was used, and whether its draft survived validation.
function llmStats(results) {
  if (!results.some((r) => r.llm_calls > 0)) return {};
  const notes = (r) => (r.actual.draft_notes || []).join(" ");
  return {
    llm_intent_used: results.filter((r) => r.actual.intent_method === "llm").length,
    llm_draft_accepted: results.filter((r) => String(r.actual.draft_source).startsWith("llm")).length,
    llm_draft_rejected_by_validator: results.filter((r) => /rejected by validator/.test(notes(r))).length,
    llm_errors_fell_back: results.filter((r) => /drafting failed/.test(notes(r)) || r.llm_notes.some((n) => /failed/.test(n))).length,
  };
}

async function runSet(config, label) {
  // Simple worker pool; results keep the case order.
  const results = new Array(golden.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, golden.length) }, async () => {
    while (next < golden.length) {
      const i = next++;
      results[i] = await runCase(golden[i], config);
      if (CONCURRENCY > 1) process.stdout.write(".");
    }
  }));
  const ncs = await runControls(results);
  return { label, config: { mode: config.mode, retrieval: config.retrieval }, results, controls: ncs, metrics: metrics(results, ncs) };
}

function strip(set) {
  return { ...set, results: set.results.map(({ _packet, ...r }) => r) };
}

function printSet(set) {
  console.log(`\n=== ${set.label} (mode=${set.config.mode}, retrieval=${set.config.retrieval}) ===`);
  console.log("ID   Exp→Act decision        Intent  Policy  Score  Result  Coverage");
  for (const r of set.results) {
    const d = `${r.expected.decision}→${r.actual.decision}`.padEnd(22);
    console.log(`${r.id}  ${d}  ${r.checks.intent_ok ? "✓" : "✗"}       ${r.checks.policy_ok ? "✓" : "✗"}       ${String(r.rubric.weighted).padStart(3)}    ${r.pass ? "PASS" : "FAIL"}    ${r.coverage}${r.pass ? "" : `  [${[!r.checks.intent_ok && `intent=${r.actual.intent}`, !r.checks.policy_ok && `cited=${r.actual.cited.join(",") || "none"}`, ...r.rubric.fail_reasons].filter(Boolean).join("; ")}]`}`);
  }
  for (const nc of set.controls) console.log(`${nc.id}  negative control → ${nc.correctly_failed ? "FAILED as expected" : "WRONGLY PASSED"} (${nc.rubric.weighted}; ${nc.rubric.fail_reasons.join("; ")})`);
  console.log(JSON.stringify(set.metrics, null, 1));
}

// ---------------------------------------------------------------- main
const base = { ...defaultConfig(), mode: MODE, retrieval: RETRIEVAL };
const runs = [];
for (let i = 1; i <= RUNS; i++) {
  const set = await runSet(base, `Run ${i}`);
  runs.push(set);
  printSet(set);
}

let stability = null;
if (RUNS > 1) {
  const stable = golden.filter((g) => new Set(runs.map((s) => s.results.find((r) => r.id === g.id).actual.decision)).size === 1).length;
  const stableDraft = golden.filter((g) => new Set(runs.map((s) => s.results.find((r) => r.id === g.id).actual.draft)).size === 1).length;
  stability = {
    runs: RUNS,
    pass_rates: runs.map((s) => s.metrics.case_pass_rate),
    decision_stability: pct(stable, golden.length),
    identical_draft_rate: pct(stableDraft, golden.length),
  };
  console.log("\nStability:", stability);
}

let regression = null;
if (has("--regression")) {
  const v1 = await runSet({ ...base, retrieval: "tfidf" }, "v1 baseline — plain TF-IDF retrieval");
  const v2 = await runSet({ ...base, retrieval: "hybrid" }, "v2 — hybrid retrieval (intent filter + query expansion + conflict siblings)");
  printSet(v1);
  regression = {
    baseline: strip(v1),
    candidate: { label: v2.label, config: v2.config, metrics: v2.metrics },
    changed_cases: v1.results
      .map((r) => ({ id: r.id, coverage: r.coverage, v1: r, v2: v2.results.find((x) => x.id === r.id) }))
      .filter((x) => x.v1.pass !== x.v2.pass || x.v1.actual.decision !== x.v2.actual.decision)
      .map((x) => ({ id: x.id, coverage: x.coverage, v1: { pass: x.v1.pass, decision: x.v1.actual.decision, cited: x.v1.actual.cited, fail_reasons: x.v1.rubric.fail_reasons }, v2: { pass: x.v2.pass, decision: x.v2.actual.decision, cited: x.v2.actual.cited } })),
  };
  console.log("\nRegression changed cases:", JSON.stringify(regression.changed_cases, null, 1));
}

// Calibration: programmatic rubric (and judge) vs author's hand scores.
let calib = null;
if (calibration.length && SET === "golden") {
  const latest = runs[runs.length - 1];
  calib = calibration.map((e) => {
    const auto = e.kind === "negative" ? latest.controls.find((x) => x.id === e.ref) : latest.results.find((x) => x.id === e.ref);
    const autoScores = auto.rubric.scores;
    const diffs = Object.keys(WEIGHTS).map((k) => Math.abs(autoScores[k] - e.hand_scores[k]));
    return {
      ref: e.ref,
      kind: e.kind,
      hand: e.hand_scores,
      hand_pass: e.hand_pass,
      auto: autoScores,
      auto_pass: auto.rubric.pass,
      judge: auto.judge ? auto.judge.scores : null,
      judge_pass: auto.judge ? auto.judge.pass : null,
      mean_abs_diff: Math.round(mean(diffs) * 100) / 100,
      verdict_agrees: e.hand_pass === auto.rubric.pass,
      notes: e.notes,
    };
  });
  console.log("\nCalibration:", calib.map((c) => `${c.ref}: hand ${c.hand_pass ? "PASS" : "FAIL"} / auto ${c.auto_pass ? "PASS" : "FAIL"} (MAD ${c.mean_abs_diff})`).join(" | "));
}

mkdirSync(join(ROOT, "eval", "results"), { recursive: true });
const report = {
  generated_at: new Date().toISOString(),
  as_of: base.asOfDate,
  config: { set: SET, mode: MODE, retrieval: RETRIEVAL, judge: USE_JUDGE },
  model: MODE !== "rules" || USE_JUDGE ? modelName() : null,
  latest: strip(runs[runs.length - 1]),
  stability,
  regression,
  calibration: calib,
};
const file = `eval/results/eval-${SET}-${MODE}-${RETRIEVAL}${USE_JUDGE ? "-judge" : ""}.json`;
writeFileSync(join(ROOT, file), JSON.stringify(report, null, 2));
const canonical = SET === "golden" && MODE === "rules" && !USE_JUDGE;
if (canonical) writeFileSync(join(ROOT, "eval", "results", "latest.json"), JSON.stringify(report, null, 2));
console.log(`\nSaved ${file}${canonical ? " and eval/results/latest.json" : ""}`);

if (WRITE_DOCS) {
  const { writeValidationDocs } = await import("./write-docs.js");
  writeValidationDocs();
  console.log("Updated docs/VALIDATION_RECORD.md");
}
