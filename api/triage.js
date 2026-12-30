// Vercel serverless function: POST /api/triage
import { triage } from "../src/http/handlers.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const r = await triage(body);
    res.status(r.status).json(r.json);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
