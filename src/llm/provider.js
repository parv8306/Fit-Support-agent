// LLM provider — same pattern as FitCheck (server/src/lib/rag/llm.js): Gemini first, OpenAI fallback.
// Uses fetch, so the project has zero npm dependencies. Returns token usage for cost tracking.

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

export function providerName() {
  if (process.env.GEMINI_API_KEY?.trim()) return "gemini";
  if (process.env.OPENAI_API_KEY?.trim()) return "openai";
  return null;
}

export function hasLLM() {
  return Boolean(providerName());
}

export function modelName() {
  const p = providerName();
  if (p === "gemini") return process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"; // ~2s per call vs ~40s for gemini-flash-latest on this key (measured)
  if (p === "openai") return process.env.OPENAI_MODEL || "gpt-4o-mini";
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A support console can't wait a minute for a draft: give up after LLM_TIMEOUT_MS and let the
// agent fall back to the rule classifier / template draft (see src/agent.js).
const timeoutMs = () => Number(process.env.LLM_TIMEOUT_MS) || 12000;
async function fetchWithTimeout(url, opts) {
  try {
    return await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs()) });
  } catch (e) {
    if (e.name === "TimeoutError" || e.name === "AbortError") throw new Error(`timed out after ${timeoutMs() / 1000}s`);
    throw e;
  }
}

// Models that hit a quota limit are skipped until Google says they can be used again, so one
// exhausted daily quota never makes every ticket wait. (Measured: the free tier allows 500
// requests per day per project per model, and Google's retry hint was ~40 minutes.)
const unavailableUntil = new Map();
const fallbackModel = () => (process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash").trim();
const MAX_WAIT_MS = 3000; // never stall a reviewer for a long retry: fall back instead

function retryHintMs(data) {
  const hinted = data?.error?.details?.find((d) => d.retryDelay)?.retryDelay;
  return hinted ? parseFloat(hinted) * 1000 : null;
}

async function geminiCall(model, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await fetchWithTimeout(`${GEMINI_BASE}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY.trim() },
        body: JSON.stringify(body),
      });
    } catch (e) {
      // Too slow right now: skip this model for a minute so the next tickets don't wait as well.
      if (/timed out/.test(e.message)) {
        unavailableUntil.set(model, Date.now() + 60000);
        return { ok: false, error: `${model} ${e.message}` };
      }
      throw e;
    }
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    const hint = retryHintMs(data);
    // A short, transient limit or a 5xx: one quick retry. Anything longer: give up on this model now.
    // 503 means "overloaded": retrying straight away only adds waiting, so it is not retried.
    if ((res.status === 429 || (res.status >= 500 && res.status !== 503)) && attempt === 0 && (hint === null ? res.status >= 500 : hint <= MAX_WAIT_MS)) {
      await sleep(hint ?? 1000);
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      unavailableUntil.set(model, Date.now() + (hint ?? 60000));
      const mins = hint ? Math.ceil(hint / 60000) : 1;
      return { ok: false, error: res.status === 429 ? `quota used up for ${model} (resets in ~${mins} min)` : `${model} is overloaded` };
    }
    throw new Error(data?.error?.message || `Gemini error ${res.status}`);
  }
  return { ok: false, error: `${model} kept failing` };
}

async function gemini(system, user, { json, temperature }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: 2048,
      ...(json ? { responseMimeType: "application/json" } : {}),
      // Classification and short drafts don't need long reasoning; low thinking keeps latency down.
      ...(process.env.GEMINI_THINKING_LEVEL ? { thinkingConfig: { thinkingLevel: process.env.GEMINI_THINKING_LEVEL } } : {}),
    },
  };
  const models = [...new Set([modelName(), fallbackModel()].filter(Boolean))];
  const errors = [];
  for (const model of models) {
    const until = unavailableUntil.get(model);
    if (until && until > Date.now()) {
      errors.push(`${model} unavailable for ~${Math.ceil((until - Date.now()) / 60000)} more min`);
      continue;
    }
    const r = await geminiCall(model, body);
    if (r.ok) {
      const data = r.data;
      const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      const um = data.usageMetadata || {};
      // Thinking tokens are billed as output, so count them in the cost estimate.
      return { text, model: data.modelVersion || model, usage: { input: um.promptTokenCount || 0, output: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) } };
    }
    errors.push(r.error);
  }
  // The agent catches this and uses the rule classifier / template draft straight away.
  throw new Error(`Gemini unavailable: ${errors.join("; ")}`);
}

async function openai(system, user, { json, temperature }) {
  const res = await fetchWithTimeout("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY.trim()}` },
    body: JSON.stringify({
      model: modelName(),
      temperature,
      max_tokens: 1200,
      ...(json ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `OpenAI error ${res.status}`);
  return { text: data.choices?.[0]?.message?.content?.trim() || "", usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 } };
}

/** @returns {Promise<{text:string, usage:{input:number,output:number}}>} */
export async function complete(system, user, { json = false, temperature = 0 } = {}) {
  const p = providerName();
  if (p === "gemini") return gemini(system, user, { json, temperature });
  if (p === "openai") return openai(system, user, { json, temperature });
  throw new Error("No LLM key configured (set GEMINI_API_KEY or OPENAI_API_KEY)");
}

export async function completeJSON(system, user, opts = {}) {
  const out = await complete(system, user, { ...opts, json: true });
  const cleaned = out.text.replace(/^```(?:json)?\s*|\s*```$/g, "");
  return { data: JSON.parse(cleaned), usage: out.usage };
}
