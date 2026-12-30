// TF-IDF index — adapted from FitCheck's RAG fallback (server/src/lib/rag/tfidf.js).
// Changes for policy text: a support-domain stop list, light plural stemming,
// and no "all query terms must match" filter (customer questions are noisy).

const STOP = new Set([
  "the", "and", "for", "with", "in", "on", "a", "an", "to", "of", "is", "your", "this", "that",
  "from", "our", "are", "was", "be", "or", "as", "at", "by", "it", "my", "me", "i", "you", "we",
  "can", "do", "does", "will", "would", "please", "hi", "hello", "hey", "there", "what", "when",
  "how", "why", "is", "am", "have", "has", "had", "not", "no", "yes", "if", "any", "get", "got",
  "order", "orders", "fc", "thanks", "thank", "us", "so", "but", "just", "its", "it's", "im",
  // Hinglish function words (added after the held-out run: they matched policy text by accident)
  "kya", "aap", "log", "karte", "ho", "hai", "hain", "aur", "mein", "main", "koi", "jaha", "jahan", "kar",
  "sakte", "sakta", "mera", "meri", "mere", "mujhe", "nahi", "nhi", "ka", "ki", "ke", "ko", "se", "pe",
  "bhi", "abhi", "tak", "toh", "to", "yaar", "bhai", "kyu", "kyun", "tha", "thi", "hua", "hui", "wala",
  "wali", "try", "guys", "pls", "plz",
]);

function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && !w.endsWith("ses")) return w.slice(0, -1);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

export function buildTfidfIndex(documents) {
  const docTokens = documents.map((d) => ({ id: d.id, tokens: tokenize(d.text) }));
  const docCount = docTokens.length;
  const df = new Map();
  for (const doc of docTokens) {
    for (const term of new Set(doc.tokens)) df.set(term, (df.get(term) || 0) + 1);
  }
  const idf = (term) => Math.log((docCount + 1) / ((df.get(term) || 0) + 1)) + 1;

  const entries = docTokens.map((doc) => {
    const tf = new Map();
    for (const t of doc.tokens) tf.set(t, (tf.get(t) || 0) + 1);
    const weights = {};
    let normSq = 0;
    const len = doc.tokens.length || 1;
    for (const [term, count] of tf) {
      const w = (count / len) * idf(term);
      weights[term] = w;
      normSq += w * w;
    }
    return { id: doc.id, weights, norm: Math.sqrt(normSq) || 1 };
  });
  return { docCount, idf, entries };
}

export function searchTfidf(index, query, { topK = 4, allowedIds = null } = {}) {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  const qtf = new Map();
  for (const t of tokens) qtf.set(t, (qtf.get(t) || 0) + 1);
  const qweights = {};
  let qnormSq = 0;
  for (const [term, count] of qtf) {
    const w = (count / tokens.length) * index.idf(term);
    qweights[term] = w;
    qnormSq += w * w;
  }
  const qnorm = Math.sqrt(qnormSq) || 1;

  return index.entries
    .filter((e) => !allowedIds || allowedIds.has(e.id))
    .map((e) => {
      let dot = 0;
      const matched = [];
      for (const [term, w] of Object.entries(qweights)) {
        if (e.weights[term]) {
          dot += w * e.weights[term];
          matched.push(term);
        }
      }
      return { id: e.id, score: dot / (e.norm * qnorm), matched };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
