// One-time setup for AI mode: asks for a Gemini API key and writes it to .env.
// The key is stored only in .env on this machine, which is never zipped or committed.
// Usage: npm run setup            (asks for the key)
//        npm run setup -- <key>   (non-interactive)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = join(ROOT, ".env");
const examplePath = join(ROOT, ".env.example");

let key = (process.argv[2] || "").trim();
if (!key) {
  console.log("Get a free key at https://aistudio.google.com/apikey");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  key = (await rl.question("Paste your Gemini API key and press Enter: ")).trim();
  rl.close();
}
key = key.replace(/^"|"$/g, "");
if (!key) {
  console.error("No key entered. Nothing changed; the app will run in rules mode.");
  process.exit(1);
}

let text = existsSync(envPath) ? readFileSync(envPath, "utf8") : existsSync(examplePath) ? readFileSync(examplePath, "utf8") : "";
const line = `GEMINI_API_KEY="${key}"`;
text = /^\s*GEMINI_API_KEY\s*=.*$/m.test(text) ? text.replace(/^\s*GEMINI_API_KEY\s*=.*$/m, line) : `${line}\n${text}`;
writeFileSync(envPath, text);

console.log(`Saved to .env (key ending …${key.slice(-4)}).`);
console.log("Checking the key with one test call…");
try {
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15000) });
  if (res.ok) console.log("Key works. Run `npm start` and choose \"LLM-assisted\" in Agent mode.");
  else console.log(`Google rejected the key (HTTP ${res.status}). Check it and run \`npm run setup\` again.`);
} catch (e) {
  console.log(`Couldn't reach Google to check the key (${e.message}). It is saved; try \`npm start\`.`);
}
