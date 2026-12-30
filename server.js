// Local server: serves the reviewer console (public/) and the JSON API. Zero dependencies.
//   npm start  →  http://localhost:5050
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { ROOT } from "./src/config.js";
import { triage, meta, evalReport } from "./src/http/handlers.js";

const PORT = Number(process.env.PORT || 5050);
const PUBLIC = join(ROOT, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png" };

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 20000) throw new Error("Body too large");
  }
  return data ? JSON.parse(data) : {};
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === "/api/triage" && req.method === "POST") {
      const r = await triage(await readBody(req));
      return send(res, r.status, r.json);
    }
    if (url.pathname === "/api/meta") { const r = meta(); return send(res, r.status, r.json); }
    if (url.pathname === "/api/eval") { const r = evalReport(); return send(res, r.status, r.json); }
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found" });

    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: "Forbidden" });
    const buf = await readFile(file).catch(() => null);
    if (!buf) return send(res, 404, "Not found", "text/plain");
    return send(res, 200, buf, TYPES[extname(file)] || "application/octet-stream");
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
}).listen(PORT, () => {
  console.log(`FitCheck Support Agent — reviewer console on http://localhost:${PORT}`);
});
