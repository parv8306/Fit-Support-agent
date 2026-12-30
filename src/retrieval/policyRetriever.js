// Policy retrieval with source traceability, silence detection and conflict detection.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config.js";
import { buildTfidfIndex, searchTfidf } from "./tfidf.js";

let cache = null;

export function loadPolicy() {
  if (cache) return cache;
  const snapshot = JSON.parse(readFileSync(join(ROOT, "data", "policy", "policy_snapshot.json"), "utf8"));
  const byId = new Map(snapshot.passages.map((p) => [p.id, p]));
  // Index title + text so short questions can hit the passage heading.
  const index = buildTfidfIndex(snapshot.passages.map((p) => ({ id: p.id, text: `${p.title}. ${p.text}` })));
  cache = { snapshot, byId, index };
  return cache;
}

export function getPassage(id) {
  return loadPolicy().byId.get(id) || null;
}

// v2 query expansion: customer wording -> policy wording. Its effect vs v1 (plain TF-IDF) is measured
// by `npm run eval -- --regression` (docs/VALIDATION_RECORD.md §6.1).
const SYNONYMS = [
  [/\b(deliver|delivers|delivery|send|post)\b.*\b(dubai|uae|usa|us|uk|london|canada|singapore|nepal|abroad|overseas|outside india|international)\b|\b(dubai|uae|usa|uk|london|canada|singapore|nepal|abroad|overseas|outside india)\b/i, "international shipping ship within india"],
  [/\b(money back|get my money|paid cash|cash)\b/i, "refund cod"],
  [/\b(torn|tear|ripped|broken|defect|defective|stain|stained|hole|faded|wrong item|wrong product)\b/i, "damaged defective wrong item"],
  [/\b(too big|too small|too tight|too loose|bigger|smaller|another size|different size)\b/i, "size exchange"],
  [/\b(pickup|pick up|collect)\b/i, "reverse pickup"],
  [/\b(sale|discount|discounted|offer)\b/i, "sale items"],
  [/\b(shipping charge|delivery charge|delivery fee|shipping cost)\b/i, "shipping fee"],
  [/\b(otp|cvv|card number|password)\b/i, "never ask card number otp password"],
  [/\b(timings|working hours|open|contact|call|phone|email)\b/i, "contact support team available"],
];

export function expandQuery(q) {
  let extra = "";
  for (const [re, add] of SYNONYMS) if (re.test(q)) extra += ` ${add}`;
  return `${q} ${extra}`.trim();
}

/**
 * Retrieve policy passages for a message.
 * v1 "tfidf": plain TF-IDF over every passage (FitCheck's original approach).
 * v2 "hybrid": query expansion + restrict to passages tagged for the classified intent.
 */
export function retrieve(message, intent, cfg) {
  const { snapshot, index } = loadPolicy();
  if (cfg.retrieval === "tfidf") {
    return searchTfidf(index, message, { topK: cfg.topK });
  }
  const tagged = snapshot.passages.filter((p) => p.tags.includes(intent)).map((p) => p.id);
  const allowedIds = tagged.length && intent !== "other" ? new Set(tagged) : null;
  return searchTfidf(index, expandQuery(message), { topK: cfg.topK, allowedIds });
}

/** A general question is "policy silent" when nothing retrieved is a meaningful match. */
export function isPolicySilent(results, cfg) {
  return !results.length || results[0].score < cfg.silentThreshold;
}

/**
 * Two passages that normalise the same rule topic to different values = a policy conflict.
 * Only raised when the topic is relevant to this request (its trigger words appear in the
 * message, or an ordered item is flagged for it). v2 also pulls sibling passages for the topic,
 * so a conflict is caught even if retrieval surfaced only one side.
 */
export function detectConflicts(evidenceIds, message, cfg, order = null) {
  const { snapshot, byId } = loadPolicy();
  const text = String(message).toLowerCase();
  const orderFlags = new Set();
  if (order?.items?.some((i) => i.bought_on_sale)) orderFlags.add("sale");

  let ruled = evidenceIds.map((id) => byId.get(id)).filter((p) => p?.rule);
  if (cfg.retrieval !== "tfidf") {
    const topics = new Set(ruled.map((p) => p.rule.topic));
    // Also consider topics whose trigger words appear even if no ruled passage was retrieved.
    for (const p of snapshot.passages) {
      if (p.rule && p.rule.when.some((w) => new RegExp(`\\b${w}\\b`).test(text))) topics.add(p.rule.topic);
    }
    ruled = snapshot.passages.filter((p) => p.rule && topics.has(p.rule.topic));
  }

  const byTopic = new Map();
  for (const p of ruled) {
    const relevant = p.rule.when.some((w) => new RegExp(`\\b${w}\\b`).test(text) || orderFlags.has(w));
    if (!relevant) continue;
    if (!byTopic.has(p.rule.topic)) byTopic.set(p.rule.topic, []);
    byTopic.get(p.rule.topic).push(p);
  }
  const conflicts = [];
  for (const [topic, ps] of byTopic) {
    const values = [...new Set(ps.map((p) => p.rule.value))];
    if (values.length > 1) {
      conflicts.push({
        topic,
        passages: ps.map((p) => ({ id: p.id, page: p.page, value: p.rule.value })),
        summary: ps.map((p) => `${p.page} (${p.id}) says "${p.rule.value.replace(/_/g, " ")}"`).join(" vs "),
      });
    }
  }
  return conflicts;
}

export function evidenceFrom(ids, scores = new Map()) {
  return [...new Set(ids)]
    .map((id) => getPassage(id))
    .filter(Boolean)
    .map((p) => ({
      id: p.id,
      title: p.title,
      page: p.page,
      url: p.url,
      retrieved_at: p.retrieved_at,
      excerpt: p.text,
      score: scores.has(p.id) ? Number(scores.get(p.id).toFixed(3)) : null,
    }));
}
