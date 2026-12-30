// Ingests the policy pages (markdown) into a passage-level snapshot the agent retrieves from.
// Each passage keeps its source page, URL and retrieval date so every policy claim stays traceable.
//
// Usage: node scripts/build-policy-snapshot.js
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGES_DIR = join(ROOT, "data", "policy", "pages");
const OUT = join(ROOT, "data", "policy", "policy_snapshot.json");

function parseFrontmatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) throw new Error("Policy page is missing frontmatter");
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { meta, body: src.slice(m[0].length) };
}

function parseAnnotation(comment) {
  const out = {};
  for (const part of comment.split("|")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

export function buildSnapshot() {
  const passages = [];
  const pages = [];
  for (const file of readdirSync(PAGES_DIR).filter((f) => f.endsWith(".md")).sort()) {
    const src = readFileSync(join(PAGES_DIR, file), "utf8");
    const { meta, body } = parseFrontmatter(src);
    pages.push({ page: meta.page, url: meta.url, retrieved_at: meta.retrieved_at, label: meta.label });

    const re = /<!--([\s\S]*?)-->\r?\n([\s\S]*?)(?=\r?\n\r?\n<!--|\s*$)/g;
    let m;
    while ((m = re.exec(body))) {
      const ann = parseAnnotation(m[1]);
      if (!ann.id) continue;
      const passage = {
        id: ann.id,
        title: ann.title || "",
        page: meta.page,
        url: `${meta.url}#${ann.id}`,
        retrieved_at: meta.retrieved_at,
        text: m[2].trim().replace(/\s+/g, " "),
        tags: (ann.tags || "").split(",").map((t) => t.trim()).filter(Boolean),
      };
      if (ann.rule) {
        const [topic, value] = ann.rule.split("=").map((s) => s.trim());
        passage.rule = { topic, value, when: (ann.when || "").split(",").map((s) => s.trim()).filter(Boolean) };
      }
      passages.push(passage);
    }
  }
  const ids = new Set();
  for (const p of passages) {
    if (ids.has(p.id)) throw new Error(`Duplicate passage id ${p.id}`);
    ids.add(p.id);
  }
  return {
    brand: "FitCheck Store",
    label: "FICTIONAL POLICY SNAPSHOT — authored for this assignment, not a real company's terms.",
    built_at: new Date().toISOString().slice(0, 10),
    pages,
    passages,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const snap = buildSnapshot();
  writeFileSync(OUT, JSON.stringify(snap, null, 2) + "\n");
  console.log(`Wrote ${snap.passages.length} passages from ${snap.pages.length} pages → data/policy/policy_snapshot.json`);
}
