// Vercel serverless function: GET /api/eval
import { evalReport } from "../src/http/handlers.js";

export default function handler(req, res) {
  const r = evalReport();
  res.status(r.status).json(r.json);
}
