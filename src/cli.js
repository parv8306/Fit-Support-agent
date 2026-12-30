#!/usr/bin/env node
// CLI: node src/cli.js "Where is my order FC-1001?" [--order FC-1001] [--prior 2] [--json] [--mode rules|llm]
import { runAgent } from "./agent.js";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const json = args.includes("--json") && args.splice(args.indexOf("--json"), 1);
const order = flag("--order");
const prior = flag("--prior");
const mode = flag("--mode");
const message = args.join(" ");
if (!message) {
  console.log('Usage: npm run triage -- "Where is my order FC-1001?" [--order FC-1001] [--prior 2] [--json] [--mode rules|llm]');
  process.exit(1);
}

const r = await runAgent({ message, order_number: order, prior_contacts: prior }, { config: mode ? { mode } : {} });
if (json) {
  console.log(JSON.stringify(r, null, 2));
} else {
  const line = "─".repeat(72);
  console.log(`\n${line}\n${r.ticket_id} · ${r.review.status.toUpperCase()}\n${line}`);
  console.log(`Intent     ${r.intent.intent} (${r.intent.method}, conf ${r.intent.confidence})`);
  console.log(`Decision   ${r.decision.action.toUpperCase()} — ${r.decision.reason}`);
  if (r.decision.queue) console.log(`Queue      ${r.decision.queue}`);
  if (r.risk_flags.length) console.log(`Flags      ${r.risk_flags.map((f) => f.code).join(", ")}`);
  console.log(`Order      ${r.order_lookup.status}${r.order_lookup.order_id ? ` (${r.order_lookup.order_id})` : ""}`);
  console.log(`Evidence   ${r.policy.evidence.map((e) => e.id).join(", ") || "—"}`);
  if (r.missing_info.length) console.log(`Missing    ${r.missing_info.join("; ")}`);
  console.log(`\n${r.draft.text}\n`);
  console.log(`Validation ${r.validation.status}`);
  for (const c of r.validation.checks) console.log(`  ${c.result === "pass" ? "✓" : c.result === "warn" ? "!" : "✗"} ${c.label} — ${c.detail}`);
  console.log(`\n${r.meta.mode} · retrieval ${r.meta.retrieval} · ${r.meta.latency_ms} ms\n`);
}
