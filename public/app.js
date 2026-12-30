// Reviewer console — vanilla JS, no build step. All untrusted text is escaped before rendering.
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const inr = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

const state = { meta: null, set: "golden", sample: null, packet: null, view: "cited", editing: false, approved: false, evalLoaded: false };

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg) {
  const t = $("#tpl-toast").content.firstElementChild.cloneNode(true);
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2400);
}

const DECISION_LABEL = { answer: "Answer", ask: "Ask", escalate: "Escalate" };
const decisionBadge = (d, sm = false) => `<span class="badge ${sm ? "sm" : ""} d-${esc(d)}">${esc(DECISION_LABEL[d] || d)}</span>`;

// ------------------------------------------------------------------ theme
function syncThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  $("#themeToggle").setAttribute("aria-label", label);
  $("#themeToggle").title = label;
}
$("#themeToggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch {}
  syncThemeButton();
});
syncThemeButton();

// ------------------------------------------------------------------ tabs
document.querySelectorAll(".tab").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => { x.classList.toggle("active", x === b); x.setAttribute("aria-selected", x === b); });
    document.querySelectorAll(".tabpanel").forEach((p) => p.classList.toggle("hidden", p.id !== `tab-${b.dataset.tab}`));
    if (b.dataset.tab === "eval" && !state.evalLoaded) loadEval();
  }),
);

// ------------------------------------------------------------------ init
async function init() {
  try {
    state.meta = await api("/api/meta");
  } catch (e) {
    $("#env").textContent = "API unavailable";
    $("#packet").innerHTML = `<div class="empty"><h3>Couldn't reach the API</h3><p>${esc(e.message)}. Start it with <code>npm start</code>.</p></div>`;
    return;
  }
  const m = state.meta;
  $("#env").innerHTML = `Agent <b>v${esc(m.agent_version)}</b> · as of <b>${esc(m.as_of)}</b><br>${m.llm.available ? `LLM: <b>${esc(m.llm.provider)} · ${esc(m.llm.model)}</b>` : "LLM: <b>off</b> (rules mode)"}`;
  if (!m.llm.available) {
    const opt = $('#mode option[value="llm"]');
    opt.disabled = true;
    opt.textContent = "LLM-assisted (no API key: run npm run setup)";
  } else {
    $("#mode").value = "llm";
  }
  renderSamples();
  renderData();
}

// ------------------------------------------------------------------ samples
$("#setSeg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.set = b.dataset.set;
  document.querySelectorAll("#setSeg button").forEach((x) => x.classList.toggle("on", x === b));
  renderSamples();
});

function renderSamples() {
  const list = state.meta.samples.filter((s) => s.set === state.set);
  $("#sampleList").innerHTML = list
    .map((s) => `<li data-id="${esc(s.id)}" class="${state.sample?.id === s.id ? "active" : ""}">
      <div class="s-top"><span class="s-id">${esc(s.id)}</span><span class="s-cov">${esc(s.coverage)}</span>${decisionBadge(s.expected.decision, true)}</div>
      <div class="s-msg">${esc(s.message)}</div></li>`)
    .join("");
}

$("#sampleList").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  const s = state.meta.samples.find((x) => x.id === li.dataset.id);
  state.sample = s;
  $("#msg").value = s.message;
  $("#ord").value = s.order_number || "";
  $("#prior").value = s.prior_contacts || 0;
  renderSamples();
  run();
});

// ------------------------------------------------------------------ run
$("#run").addEventListener("click", () => {
  // Typing a new message detaches it from the sample's expectations.
  if (state.sample && $("#msg").value !== state.sample.message) state.sample = null;
  renderSamples();
  run();
});
$("#msg").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("#run").click();
});

async function run() {
  const message = $("#msg").value.trim();
  if (!message) return toast("Write a message first");
  const btn = $("#run");
  btn.disabled = true;
  btn.textContent = "Running…";
  $("#packet").innerHTML = `<div class="card loading">Classifying · retrieving policy · looking up order · deciding · drafting · validating…</div>`;
  try {
    const packet = await api("/api/triage", {
      method: "POST",
      body: JSON.stringify({ message, order_number: $("#ord").value.trim() || undefined, prior_contacts: Number($("#prior").value) || 0, mode: $("#mode").value }),
    });
    state.packet = packet;
    state.view = "cited";
    state.editing = false;
    state.approved = false;
    renderPacket();
  } catch (e) {
    $("#packet").innerHTML = `<div class="card"><h3>Something went wrong</h3><p class="muted">${esc(e.message)}</p></div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Run agent";
  }
}

// ------------------------------------------------------------------ packet
function highlightCitations(text) {
  return esc(text).replace(/\[((?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4})(?:,\s*(?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4}))*)\]/g, (_, inner) =>
    inner.split(/,\s*/).map((c) => `<span class="cite ${c.startsWith("Order") ? "order" : ""}">${c}</span>`).join(" "),
  );
}

function expectationRow(p) {
  const s = state.sample;
  if (!s) return "";
  const okD = s.expected.decision === p.decision.action;
  const okI = s.expected.intent === p.intent.intent;
  const cited = new Set(p.policy.cited);
  const okP = s.expected.policy.every((id) => cited.has(id));
  const mark = (ok) => (ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>');
  return `<div class="kv" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)">
    <span><b>Test ${esc(s.id)}</b> (${esc(s.set)}) expected →</span>
    <span>decision ${decisionBadge(s.expected.decision, true)} ${mark(okD)}</span>
    <span>intent <b class="mono">${esc(s.expected.intent)}</b> ${mark(okI)}</span>
    <span>cites ${s.expected.policy.length ? s.expected.policy.map((x) => `<span class="chip">${esc(x)}</span>`).join(" ") : "<i>none required</i>"} ${mark(okP)}</span>
  </div>`;
}

function renderPacket() {
  const p = state.packet;
  const d = p.decision;
  const v = p.validation;
  const ol = p.order_lookup;
  const orderLine = ol.status === "found" ? `<b class="mono">${esc(ol.order_id)}</b> · found` : ol.status === "not_requested" ? "none given" : `<b class="mono">${esc(ol.order_id || "")}</b> · ${esc(ol.status.replace("_", " "))}`;
  const draftText = state.view === "cited" ? p.draft.text : p.draft.customer_text;

  $("#packet").innerHTML = `
  <section class="card">
    <div class="p-head">
      <span class="tid">${esc(p.ticket_id)}</span>
      <span class="badge b-pending">● ${esc(p.review.status)}</span>
      <span class="spacer"></span>
      <span class="badge b-neutral">${esc(p.meta.mode)}</span>
      <span class="badge b-neutral">${p.meta.latency_ms} ms</span>
    </div>
    <div class="decision-line">
      <div class="decision-big d-${esc(d.action)}">${esc(DECISION_LABEL[d.action])}</div>
      <div class="decision-meta">
        <div class="reason">${esc(d.reason)}</div>
        <div class="kv">
          <span>Intent <b>${esc(p.intent.label)}</b> <span class="muted">(${esc(p.intent.method)}, ${Math.round(p.intent.confidence * 100)}%)</span></span>
          <span>Order ${orderLine}</span>
          ${d.queue ? `<span>Route to <b>${esc(d.queue)}</b></span>` : ""}
          <span>Codes <span class="mono">${d.reason_codes.map(esc).join(", ")}</span></span>
        </div>
        ${p.risk_flags.length || p.warnings.length ? `<div class="flags">${p.risk_flags.map((f) => `<span class="flag" title="${esc(f.evidence)}">⚑ ${esc(f.label)} — ${esc(f.evidence)}</span>`).join("")}${p.warnings.map((w) => `<span class="flag warn">⚠ ${esc(w.label)}</span>`).join("")}</div>` : ""}
      </div>
    </div>
    <div class="customer-msg"><b>Customer:</b> ${esc(p.input.message)}${p.input.order_number ? `\n<b>Order field:</b> ${esc(p.input.order_number)}` : ""}</div>
    ${expectationRow(p)}
  </section>

  <section class="card">
    <div class="draft-head">
      <h2>Draft reply</h2>
      <span class="badge ${v.status === "failed" ? "b-fail" : v.status === "passed" ? "b-pass" : "b-warn"}">${v.status === "failed" ? "✗ Validation failed" : v.status === "passed" ? "✓ All claims verified" : "! Verified with warnings"}</span>
      <span class="badge b-neutral">source: ${esc(p.draft.source)}</span>
      <span class="spacer"></span>
      <div class="seg" id="viewSeg">
        <button data-v="cited" class="${state.view === "cited" ? "on" : ""}">With citations</button>
        <button data-v="customer" class="${state.view === "customer" ? "on" : ""}">Customer view</button>
      </div>
    </div>
    ${state.editing ? `<textarea class="draft-edit" id="draftEdit">${esc(p.draft.customer_text)}</textarea>` : `<div class="draft-box">${state.view === "cited" ? highlightCitations(draftText) : esc(draftText)}</div>`}
    ${p.draft.notes.length ? `<div class="notes">${p.draft.notes.map(esc).join("<br>")}</div>` : ""}
    <div class="draft-actions">
      <button class="btn" id="copyBtn">Copy customer text</button>
      <button class="btn" id="editBtn">${state.editing ? "Done editing" : "Edit"}</button>
      <button class="btn approve" id="approveBtn" ${state.approved ? "disabled" : ""}>${state.approved ? "Approved" : "Approve draft"}</button>
      <button class="btn" disabled title="The prototype never sends anything">🔒 Send</button>
      ${state.approved ? `<span class="approved-note">✓ Approved by reviewer. Copy the text into the helpdesk to send.</span>` : `<span class="lock-note">The system never sends, refunds, cancels or edits orders.</span>`}
    </div>
  </section>

  <section class="grid3">
    <div class="card"><h2>Verified facts</h2>${p.verified_facts.length ? `<ul class="list">${p.verified_facts.map((f) => `<li>${esc(f.fact)}<span class="src">${esc(f.source)}</span></li>`).join("")}</ul>` : `<p class="none">${esc(ol.message || "No order verified.")}</p>`}</div>
    <div class="card"><h2>Assumptions</h2>${p.assumptions.length ? `<ul class="list">${p.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : `<p class="none">None.</p>`}</div>
    <div class="card"><h2>Missing information</h2>${p.missing_info.length ? `<ul class="list">${p.missing_info.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : `<p class="none">Nothing missing.</p>`}</div>
  </section>

  <section class="card">
    <h2>Policy evidence</h2>
    ${p.policy.conflicts.map((c) => `<div class="alert conflict"><b>Policy conflict:</b> ${esc(c.summary)}. The agent does not pick a side.</div>`).join("")}
    ${p.policy.silent ? `<div class="alert silent"><b>Policy silent:</b> no passage covers this question, so the agent escalates instead of guessing.</div>` : ""}
    <div class="evidence">${p.policy.evidence.map((e) => `
      <div class="ev ${p.policy.cited.includes(e.id) ? "cited" : ""}">
        <div class="ev-top"><span class="chip">${esc(e.id)}</span><span class="ev-title">${esc(e.title)}</span>
          ${p.policy.cited.includes(e.id) ? '<span class="badge sm b-info">cited in draft</span>' : '<span class="badge sm b-neutral">retrieved</span>'}
          ${e.score !== null ? `<span class="muted">score ${e.score}</span>` : '<span class="muted">pinned by rule</span>'}</div>
        <div class="ev-src">${esc(e.page)} · <code>${esc(e.url)}</code> · retrieved ${esc(e.retrieved_at)}</div>
        <div class="ev-text">“${esc(e.excerpt)}”</div>
      </div>`).join("") || '<p class="none">No policy passages retrieved.</p>'}</div>
  </section>

  <section class="card">
    <h2>Validation — every claim checked against policy and order data</h2>
    <div class="checks">${v.checks.map((c) => `<div class="check"><span class="ic ${c.result}">${c.result === "pass" ? "✓" : c.result === "warn" ? "!" : "✗"}</span><div>${esc(c.label)}<span class="detail">${esc(c.detail)}</span></div></div>`).join("")}</div>
    <details class="claims"><summary>Claim-by-claim (${v.claims.length})</summary>
      <div class="table-wrap"><table><thead><tr><th>Claim</th><th>Type</th><th>Supported</th><th>Source</th></tr></thead><tbody>
      ${v.claims.map((c) => `<tr><td class="mono">${esc(c.text)}</td><td>${esc(c.type)}</td><td>${c.supported ? '<span class="ok">yes</span>' : '<span class="bad">no</span>'}</td><td>${esc(c.source || "—")}</td></tr>`).join("") || '<tr><td colspan="4" class="muted">No checkable claims (holding reply).</td></tr>'}
      </tbody></table></div>
    </details>
  </section>

  <section class="card">
    <h2>Pipeline trace</h2>
    <div class="trace">${p.meta.trace.map((t) => `<div class="st"><b>${esc(t.step)}</b><span>${t.ms} ms</span></div>`).join("")}</div>
    <div class="kv" style="margin-top:10px"><span>Retrieval <b>${esc(p.meta.retrieval)}</b></span><span>LLM calls <b>${p.meta.llm_calls}</b></span><span>Tokens <b>${p.meta.tokens.input} in / ${p.meta.tokens.output} out</b></span><span>Est. cost <b>$${p.meta.cost_usd}</b></span><span>Windows as of <b>${esc(p.meta.as_of)}</b></span></div>
  </section>`;

  $("#viewSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.view = b.dataset.v;
    state.editing = false;
    renderPacket();
  });
  $("#copyBtn").addEventListener("click", async () => {
    const text = state.editing ? $("#draftEdit").value : p.draft.customer_text;
    try { await navigator.clipboard.writeText(text); toast("Customer text copied"); } catch { toast("Copy failed — select the text manually"); }
  });
  $("#editBtn").addEventListener("click", () => {
    if (state.editing) p.draft.customer_text = $("#draftEdit").value;
    state.editing = !state.editing;
    state.view = "customer";
    renderPacket();
  });
  $("#approveBtn").addEventListener("click", () => {
    if (state.editing) p.draft.customer_text = $("#draftEdit").value;
    state.approved = true;
    state.editing = false;
    state.view = "customer";
    renderPacket();
    toast("Approved locally. Nothing was sent.");
  });
}

// ------------------------------------------------------------------ evaluation tab
async function loadEval() {
  try {
    const data = await api("/api/eval");
    state.evalLoaded = true;
    renderEval(data);
  } catch (e) {
    $("#evalRoot").innerHTML = `<p class="muted">Couldn't load results: ${esc(e.message)}. Run <code>npm run eval:full</code>.</p>`;
  }
}

const metric = (v, l, s = "") => `<div class="metric"><div class="v">${v}</div><div class="l">${esc(l)}</div>${s ? `<div class="s">${esc(s)}</div>` : ""}</div>`;
const scoreCells = (s) => ["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => `<td class="mono">${s[k]}</td>`).join("");

function caseTable(results) {
  return `<div class="table-wrap"><table><thead><tr><th>ID</th><th>Coverage</th><th>Message</th><th>Order</th><th>Expected</th><th>Actual</th><th>Policy cited</th><th>A</th><th>D</th><th>H</th><th>T</th><th>Tn</th><th>Score</th><th>Result</th></tr></thead><tbody>
  ${results.map((r) => `<tr>
    <td class="mono"><b>${esc(r.id)}</b></td><td>${esc(r.coverage)}</td><td style="max-width:280px">${esc(r.message)}</td><td class="mono">${esc(r.order_fixture || "—")}</td>
    <td>${decisionBadge(r.expected.decision, true)}<br><span class="mono muted">${esc(r.expected.intent)}</span></td>
    <td>${decisionBadge(r.actual.decision, true)}<br><span class="mono ${r.checks.intent_ok ? "muted" : "bad"}">${esc(r.actual.intent)}</span></td>
    <td>${r.actual.cited.map((c) => `<span class="chip">${esc(c)}</span>`).join(" ") || "—"} ${r.checks.policy_ok ? "" : '<span class="bad">✗</span>'}</td>
    ${scoreCells(r.rubric.scores)}
    <td class="mono"><b>${r.rubric.weighted}</b></td>
    <td>${r.pass ? '<span class="badge sm b-pass">PASS</span>' : `<span class="badge sm b-fail">FAIL</span>`}</td></tr>`).join("")}
  </tbody></table></div>`;
}

// Real Gemini runs: AI mode vs rules mode (the "change a model, re-run" regression) and the AI judge.
function aiBlock(ai, rules) {
  if (!ai) return `<div class="callout"><b>AI mode not evaluated yet.</b> Add a key to <code>.env</code>, then run <code>npm run eval -- --mode llm --runs 3</code> and <code>npm run eval -- --judge</code>.</div>`;
  const L = ai.golden_llm?.metrics;
  const J = ai.judge;
  const rows = [
    ["case_pass_rate", "Case pass rate", "%"], ["intent_accuracy", "Intent accuracy", "%"], ["decision_accuracy", "Decision accuracy", "%"],
    ["policy_citation_accuracy", "Expected policy cited", "%"], ["must_escalate_recall", "Must-escalate recall", "%"], ["mean_weighted_score", "Mean rubric score", ""],
    ["fabricated_policy_drafts", "Drafts with fabricated policy", ""], ["latency_mean_ms", "Mean latency (ms)", ""], ["latency_p95_ms", "p95 latency (ms)", ""], ["cost_usd_total", "Cost for 28 cases (USD)", ""],
  ];
  // Green = better. For latency, cost and fabrications, lower is better.
  const LOWER_BETTER = new Set(["fabricated_policy_drafts", "latency_mean_ms", "latency_p95_ms", "cost_usd_total"]);
  const d = (k, a, b) => {
    const x = Math.round((b - a) * 100000) / 100000;
    if (x === 0) return '<span class="muted">0</span>';
    const better = LOWER_BETTER.has(k) ? x < 0 : x > 0;
    return `<span class="${better ? "delta-up" : "delta-down"}">${x > 0 ? "+" : ""}${x}</span>`;
  };
  return `
  <div class="section-title"><h3>AI mode: real Gemini runs</h3><p>model <b class="mono">${esc(ai.model || "?")}</b>${ai.golden_llm ? ` · generated ${esc(ai.golden_llm.generated_at.slice(0, 16).replace("T", " "))} UTC` : ""} · the AI classifies intent and words the reply; code still decides</p></div>
  ${L ? `<div class="metrics">
    ${metric(`${L.case_pass_rate}%`, "Case pass rate (AI mode)", ai.golden_llm.stability ? `runs: ${ai.golden_llm.stability.pass_rates.join(" / ")}%` : "")}
    ${metric(`${L.decision_accuracy}%`, "Decision accuracy (AI mode)")}
    ${metric(`${L.must_escalate_recall}%`, "Must-escalate recall (AI mode)")}
    ${ai.golden_llm.stability ? metric(`${ai.golden_llm.stability.decision_stability}%`, "Decision stability", `${ai.golden_llm.stability.runs} runs · identical drafts ${ai.golden_llm.stability.identical_draft_rate}%`) : ""}
    ${metric(`${L.llm_draft_accepted ?? 0}/${L.cases}`, "AI drafts used", "passed every fact check")}
    ${metric(`${L.llm_draft_rejected_by_validator ?? 0}`, "AI drafts blocked", "fact-checker rejected → safe template used")}
    ${metric(`${L.llm_errors_fell_back ?? 0}`, "AI errors / timeouts", "fell back to rules")}
    ${metric(`${(L.latency_mean_ms / 1000).toFixed(1)} s`, "Mean time per ticket (AI mode)", `rules mode: ${rules.latency_mean_ms} ms · $${L.cost_usd_total} for 28 cases`)}
  </div>
  <div class="card"><h2>Regression: rules mode → AI mode (model change)</h2>
    <div class="table-wrap"><table><thead><tr><th>Metric</th><th>Rules (offline)</th><th>AI mode</th><th>Change</th></tr></thead><tbody>
    ${rows.map(([k, l, s]) => `<tr><td>${l}</td><td class="mono">${rules[k]}${s}</td><td class="mono">${L[k]}${s}</td><td class="mono">${d(k, rules[k], L[k])}</td></tr>`).join("")}
    </tbody></table></div></div>` : ""}
  ${J ? `<div class="card"><h2>AI judge: scores the drafts on wording and claim support</h2>
    <p style="font-size:13px;margin:0 0 10px">Judge pass rate on the rules-mode golden drafts: <b>${J.judge_pass_rate}%</b> (${J.judged_cases} drafts). It sees the message, order, retrieved policy, decision and draft, and cannot overrule the code checks.</p>
    <div class="table-wrap"><table><thead><tr><th>Negative control</th><th>Flaw</th><th>Rubric</th><th>AI judge</th><th>Judge scores (A/D/H/T/Tn)</th><th>Judge feedback</th></tr></thead><tbody>
    ${J.controls.map((c) => `<tr><td class="mono"><b>${esc(c.id)}</b></td><td>${esc(c.flaw)}</td><td>${c.rubric_pass ? '<span class="badge sm b-fail">PASSED ✗</span>' : '<span class="badge sm b-pass">FAILED ✓</span>'}</td><td>${c.judge_pass === null ? "—" : c.judge_pass ? '<span class="badge sm b-fail">PASSED ✗</span>' : '<span class="badge sm b-pass">FAILED ✓</span>'}</td><td class="mono">${c.judge_scores ? ["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => c.judge_scores[k]).join(" / ") : "—"}</td><td style="font-size:12.5px">${esc(c.judge_feedback)}</td></tr>`).join("")}
    </tbody></table></div>
    ${J.calibration ? `<h2 style="margin-top:16px">Judge vs hand scores</h2><div class="table-wrap"><table><thead><tr><th>Draft</th><th>Hand (A/D/H/T/Tn)</th><th>Judge (A/D/H/T/Tn)</th><th>Verdicts agree</th></tr></thead><tbody>
    ${J.calibration.map((c) => `<tr><td class="mono"><b>${esc(c.ref)}</b></td><td class="mono">${["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => c.hand[k]).join(" / ")} ${c.hand_pass ? "PASS" : "FAIL"}</td><td class="mono">${c.judge ? `${["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => c.judge[k]).join(" / ")} ${c.judge_pass ? "PASS" : "FAIL"}` : "—"}</td><td>${c.judge ? (c.judge_pass === c.hand_pass ? '<span class="ok">yes</span>' : '<span class="bad">no</span>') : "—"}</td></tr>`).join("")}
    </tbody></table></div>` : ""}</div>` : ""}
  ${ai.heldout_llm ? `<div class="card"><h2>Held-out set in AI mode</h2><div class="metrics">
    ${metric(`${ai.heldout_llm.metrics.case_pass_rate}%`, "Case pass rate", "rules mode: see held-out cards above")}
    ${metric(`${ai.heldout_llm.metrics.intent_accuracy}%`, "Intent accuracy")}
    ${metric(`${ai.heldout_llm.metrics.decision_accuracy}%`, "Decision accuracy")}
    ${metric(`${ai.heldout_llm.metrics.must_escalate_recall}%`, "Must-escalate recall")}
  </div></div>` : ""}`;
}

function renderEval(data) {
  const g = data.golden;
  const h = data.heldout;
  if (!g) {
    $("#evalRoot").innerHTML = `<p class="muted">No results yet. Run <code>npm run eval:full</code>.</p>`;
    return;
  }
  const m = g.latest.metrics;
  const hist = data.history;
  const hBefore = hist.find((x) => x.file.startsWith("03"));
  const hAfter = h?.latest.metrics;
  const reg = g.regression;
  const delta = (a, b, suffix = "") => {
    const d = Math.round((b - a) * 10) / 10;
    return `<span class="${d > 0 ? "delta-up" : d < 0 ? "delta-down" : ""}">${d > 0 ? "+" : ""}${d}${suffix}</span>`;
  };

  $("#evalRoot").innerHTML = `
  <div class="section-title"><h3>Golden set</h3><p>${m.cases} cases + ${g.latest.controls.length} negative controls · mode ${esc(g.config.mode)} · retrieval ${esc(g.config.retrieval)} · generated ${esc(g.generated_at.slice(0, 16).replace("T", " "))} UTC</p></div>
  <div class="metrics">
    ${metric(`${m.case_pass_rate}%`, "Case pass rate", "intent + decision + citations + rubric")}
    ${metric(`${m.decision_accuracy}%`, "Decision accuracy")}
    ${metric(`${m.must_escalate_recall}%`, "Must-escalate recall")}
    ${metric(m.mean_weighted_score, "Mean rubric score", "/100")}
    ${metric(m.negative_controls_failed, "Negative controls failed", "must be all")}
    ${metric(m.fabricated_policy_drafts + m.overpromise_drafts, "Fabrications / overpromises")}
    ${g.stability ? metric(`${g.stability.decision_stability}%`, "Decision stability", `${g.stability.runs} runs · pass ${g.stability.pass_rates.join(" / ")}%`) : ""}
    ${metric(`${m.latency_mean_ms} ms`, "Mean latency", `p95 ${m.latency_p95_ms} ms · $${m.cost_usd_total}`)}
  </div>

  ${h ? `<div class="section-title"><h3>Held-out set</h3><p>Written by a separate agent that never saw the code · Hinglish, typos, indirect phrasing</p></div>
  <div class="metrics">
    ${metric(`${hAfter.case_pass_rate}%`, "Case pass rate", hBefore ? `was ${hBefore.metrics.case_pass_rate}% before fixes` : "")}
    ${metric(`${hAfter.must_escalate_recall}%`, "Must-escalate recall", hBefore ? `was ${hBefore.metrics.must_escalate_recall}%` : "")}
    ${metric(`${hAfter.decision_accuracy}%`, "Decision accuracy", hBefore ? `was ${hBefore.metrics.decision_accuracy}%` : "")}
    ${metric(`${hAfter.intent_accuracy}%`, "Intent accuracy", hBefore ? `was ${hBefore.metrics.intent_accuracy}%` : "")}
  </div>
  <div class="callout"><b>Read this honestly:</b> the golden set was written alongside the rules, so 100% there mostly shows the rules do what they were designed to do. The held-out set is the better signal for generalisation, and after fixing its failures it is no longer truly held-out. The next step is a fresh held-out set and the LLM classifier for Hinglish.</div>` : ""}

  ${aiBlock(data.ai, m)}

  <div class="card"><h2>Golden cases — expected vs actual</h2>${caseTable(g.latest.results)}
    <p class="muted" style="font-size:12px;margin-top:8px">A = accuracy (30%) · D = decision (25%) · H = helpfulness (20%) · T = traceability (15%) · Tn = tone (10%). Pass = score ≥ 80, A ≥ 4, T ≥ 4, no fabricated policy or overpromise, no missed must-escalate.</p></div>

  <div class="card"><h2>Negative controls — deliberately flawed drafts</h2>
    <div class="table-wrap"><table><thead><tr><th>ID</th><th>Flaw</th><th>Draft</th><th>A</th><th>D</th><th>H</th><th>T</th><th>Tn</th><th>Score</th><th>Rubric verdict</th></tr></thead><tbody>
    ${g.latest.controls.map((n) => `<tr><td class="mono"><b>${esc(n.id)}</b></td><td>${esc(n.flaw)}</td><td style="max-width:320px;white-space:pre-wrap">${esc(n.draft)}</td>${scoreCells(n.rubric.scores)}<td class="mono"><b>${n.rubric.weighted}</b></td>
      <td>${n.correctly_failed ? '<span class="badge sm b-pass">FAILED ✓</span>' : '<span class="badge sm b-fail">PASSED ✗</span>'}<br><span class="muted" style="font-size:11.5px">${esc(n.rubric.fail_reasons.join("; "))}</span></td></tr>`).join("")}
    </tbody></table></div></div>

  ${reg ? `<div class="card"><h2>Regression — v1 (plain TF-IDF) → v2 (hybrid retrieval)</h2>
    <div class="table-wrap"><table><thead><tr><th>Metric</th><th>v1 baseline</th><th>v2</th><th>Change</th></tr></thead><tbody>
    ${[["case_pass_rate", "Case pass rate", "%"], ["decision_accuracy", "Decision accuracy", "%"], ["policy_citation_accuracy", "Policy citation accuracy", "%"], ["must_escalate_recall", "Must-escalate recall", "%"], ["mean_weighted_score", "Mean rubric score", ""], ["latency_mean_ms", "Mean latency (ms)", ""], ["cost_usd_total", "Cost (USD)", ""]]
      .map(([k, l, s]) => `<tr><td>${l}</td><td class="mono">${reg.baseline.metrics[k]}${s}</td><td class="mono">${reg.candidate.metrics[k]}${s}</td><td class="mono">${delta(reg.baseline.metrics[k], reg.candidate.metrics[k], s)}</td></tr>`).join("")}
    </tbody></table></div>
    <p style="font-size:13px;margin:10px 0 0">Cases that changed: ${reg.changed_cases.map((c) => `<b>${esc(c.id)}</b> (${esc(c.coverage)}): v1 cited ${c.v1.cited.map(esc).join(", ") || "nothing"} → v2 cited ${c.v2.cited.map(esc).join(", ")}`).join(" · ") || "none"}</p></div>` : ""}

  ${g.calibration ? `<div class="card"><h2>Rubric calibration — automated scorer vs hand scores</h2>
    <div class="table-wrap"><table><thead><tr><th>Draft</th><th>Hand (A/D/H/T/Tn)</th><th>Auto (A/D/H/T/Tn)</th><th>Mean abs. diff</th><th>Verdict agrees</th><th>Notes</th></tr></thead><tbody>
    ${g.calibration.map((c) => `<tr><td class="mono"><b>${esc(c.ref)}</b></td><td class="mono">${["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => c.hand[k]).join(" / ")} ${c.hand_pass ? "PASS" : "FAIL"}</td><td class="mono">${["accuracy", "decision", "helpfulness", "traceability", "tone"].map((k) => c.auto[k]).join(" / ")} ${c.auto_pass ? "PASS" : "FAIL"}</td><td class="mono">${c.mean_abs_diff}</td><td>${c.verdict_agrees ? '<span class="ok">yes</span>' : '<span class="bad">no</span>'}</td><td>${esc(c.notes)}</td></tr>`).join("")}
    </tbody></table></div></div>` : ""}

  ${h ? `<div class="card"><h2>Held-out cases — expected vs actual (after fixes)</h2>${caseTable(h.latest.results)}</div>` : ""}

  <div class="card"><h2>Run history</h2><div class="table-wrap"><table><thead><tr><th>Snapshot</th><th>Set</th><th>Pass rate</th><th>Decision acc.</th><th>Must-escalate recall</th><th>Mean score</th></tr></thead><tbody>
    ${hist.map((x) => `<tr><td class="mono">${esc(x.file)}</td><td>${esc(x.set)}</td><td class="mono">${x.metrics.case_pass_rate}%</td><td class="mono">${x.metrics.decision_accuracy}%</td><td class="mono">${x.metrics.must_escalate_recall}%</td><td class="mono">${x.metrics.mean_weighted_score}</td></tr>`).join("")}
  </tbody></table></div></div>`;
}

// ------------------------------------------------------------------ data tab
function renderData() {
  const m = state.meta;
  const pages = m.policy.pages;
  const byPage = (page) => m.policy.passages.filter((p) => p.page === page.page);
  const fs = (o) => o.fulfillment.status.replace(/_/g, " ");
  $("#dataRoot").innerHTML = `
  <div class="card"><h2>Order lifecycle — what the agent checks before answering</h2><img src="order-lifecycle.svg" alt="Order lifecycle: confirmed, in transit, NDR, RTO, delivered, return, refund" style="width:100%;height:auto;display:block" /></div>
  <div class="callout"><b>Fictional data.</b> ${esc(m.policy.label)} The FAQ deliberately contradicts the Returns page on sale items (FAQ-03 vs RET-09) to test conflict handling. Orders are mock: ${esc(m.orders._meta.label)}</div>
  ${pages.map((pg) => `<div class="card policy-page"><h3>${esc(pg.page)} <span class="badge sm b-neutral">${esc(pg.url)}</span> <span class="badge sm b-neutral">retrieved ${esc(pg.retrieved_at)}</span></h3>
    ${byPage(pg).map((p) => `<div class="passage"><div><span class="chip">${esc(p.id)}</span></div><div><b>${esc(p.title)}</b><div>${esc(p.text)}</div>
      <div class="tags">${p.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}${p.rule ? `<span class="tag rule">rule ${esc(p.rule.topic)} = ${esc(p.rule.value)}</span>` : ""}</div></div></div>`).join("")}
  </div>`).join("")}
  <div class="card"><h2>Mock orders (order-lookup tool)</h2><div class="table-wrap"><table><thead><tr><th>Order</th><th>Scenario</th><th>Payment</th><th>Status</th><th>Total</th><th>Items</th><th>Key dates</th></tr></thead><tbody>
  ${m.orders.orders.map((o) => `<tr><td class="mono"><b>${esc(o.order_id)}</b></td><td>${esc(o.scenario)}</td><td>${o.payment_method === "cod" ? "COD" : "Prepaid"}</td><td><span class="badge sm b-neutral">${esc(fs(o))}</span></td><td class="mono">${inr(o.order_total_inr)}</td>
    <td>${o.items.map((i) => `${esc(i.name)} (${esc(i.size)})${i.category === "innerwear" ? ' <span class="tag rule">non-returnable</span>' : ""}`).join("<br>")}</td>
    <td class="mono" style="font-size:11.5px">placed ${esc(o.placed_at)}${o.fulfillment.shipped_at ? `<br>shipped ${esc(o.fulfillment.shipped_at)}` : ""}${o.fulfillment.delivered_at ? `<br>delivered ${esc(o.fulfillment.delivered_at)}` : ""}${o.rto ? `<br>RTO ${esc(o.rto.initiated_at)}` : ""}${o.refund ? `<br>refund ${esc(o.refund.status)} ${esc(o.refund.initiated_at)}` : ""}</td></tr>`).join("")}
  <tr><td class="mono"><b>FC-9999</b></td><td colspan="6" class="muted">Fault-injection ID: simulates an order-system timeout (tests the "lookup failed" path).</td></tr>
  </tbody></table></div></div>`;
}

init();
