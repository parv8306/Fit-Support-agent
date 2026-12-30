// Vercel serverless function: GET /api/meta
import { meta } from "../src/http/handlers.js";

export default function handler(req, res) {
  const r = meta();
  res.status(r.status).json(r.json);
}
