// Small shared helpers: dates, money and text normalisation.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function toDate(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function daysBetween(fromIso, toIso) {
  const a = toDate(fromIso);
  const b = toDate(toIso);
  if (!a || !b) return null;
  return Math.round((b - a) / 86400000);
}

/** "2026-12-09" -> "9 Dec 2026" */
export function fmtDate(iso) {
  const d = toDate(iso);
  if (!d) return "";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** 2299 -> "₹2,299" (Indian digit grouping) */
export function fmtInr(n) {
  return `₹${Number(n).toLocaleString("en-IN")}`;
}

/** Lower-case, unify dashes/quotes/rupee spacing and collapse whitespace, for claim matching. */
export function norm(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[‒–—−]/g, "-")
    .replace(/\s*-\s*/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/₹\s+/g, "₹")
    .replace(/\brs\.?\s*(?=\d)/g, "₹")
    .replace(/\s+/g, " ")
    .trim();
}

export function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function stripCitations(text) {
  return String(text)
    .replace(/\s*\[(?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4})(?:,\s*(?:[A-Z]{3}-\d{2}|Order [A-Z]{2}-\d{4}))*\]/g, "")
    .replace(/[ \t]+([.,!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");
}

export function nowMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}
