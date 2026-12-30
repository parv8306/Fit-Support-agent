// Mock order-lookup tool. Stands in for the Shopify Admin API + courier tracking.
// Read-only by design: the agent has no tool that can cancel, refund or edit an order.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config.js";

let db = null;
function load() {
  if (!db) db = JSON.parse(readFileSync(join(ROOT, "data", "orders.mock.json"), "utf8"));
  return db;
}

/** Pull every order-number-looking token out of free text: "FC-1004", "fc 1004", "#1004", "order 1004". */
export function extractOrderIds(text) {
  const found = new Set();
  const s = String(text || "");
  for (const m of s.matchAll(/\bFC[\s-]?(\d{4})\b/gi)) found.add(`FC-${m[1]}`);
  for (const m of s.matchAll(/(?:#|\border\s*(?:no\.?|number|id)?\s*:?\s*)(\d{4})\b/gi)) found.add(`FC-${m[1]}`);
  return [...found];
}

export function normalizeOrderId(raw) {
  if (!raw) return null;
  const ids = extractOrderIds(raw);
  if (ids.length) return ids[0];
  const digits = String(raw).match(/^\s*(\d{4})\s*$/);
  return digits ? `FC-${digits[1]}` : String(raw).trim().toUpperCase();
}

/**
 * @returns {{status:"found", order:object} | {status:"not_found", order_id:string} | {status:"error", order_id:string, error:string}}
 */
export async function lookupOrder(orderId) {
  const data = load();
  const fault = data._meta.fault_injection?.[orderId];
  if (fault) {
    return { status: "error", order_id: orderId, error: `Order system ${fault.toLowerCase()} (simulated fault)` };
  }
  const order = data.orders.find((o) => o.order_id === orderId);
  if (!order) return { status: "not_found", order_id: orderId };
  return { status: "found", order: structuredClone(order) };
}

export function listOrders() {
  return load().orders.map((o) => ({
    order_id: o.order_id,
    scenario: o.scenario,
    payment_method: o.payment_method,
    status: o.fulfillment.status,
    total_inr: o.order_total_inr,
  }));
}

export function ordersMeta() {
  return load()._meta;
}
