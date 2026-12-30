// Central configuration. Every value here is a product decision — see docs/ASSUMPTIONS.md.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Minimal .env loader (no dependency). Real environment variables win.
const envPath = join(ROOT, ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

export const AGENT_VERSION = "1.0.0";

export function defaultConfig() {
  return {
    // Windows (return, damage report, delivered-not-received) are measured against this date.
    // Pinned so the mock orders give reproducible results; set AS_OF_DATE=today to use the real date.
    asOfDate: process.env.AS_OF_DATE || "2026-12-10",
    // Orders at or above this value are routed to a senior human when money or a dispute is involved.
    highValueThresholdInr: Number(process.env.HIGH_VALUE_THRESHOLD_INR || 10000),
    // "hybrid" (v2: intent-filtered TF-IDF + synonym expansion) or "tfidf" (v1: plain TF-IDF, kept for regression).
    retrieval: process.env.RETRIEVAL_MODE || "hybrid",
    topK: 4,
    // Below this best-match score, a general policy question is treated as "policy silent".
    silentThreshold: 0.1,
    // "rules" = fully offline and deterministic; "llm" = LLM intent + LLM draft (guarded); "auto" = llm if a key exists.
    mode: process.env.AGENT_MODE || "auto",
    // Rough USD prices per 1M tokens, used only to estimate cost in eval reports. Override in .env.
    priceInPerM: Number(process.env.LLM_PRICE_IN_PER_M || 0.3),
    priceOutPerM: Number(process.env.LLM_PRICE_OUT_PER_M || 2.5),
  };
}
