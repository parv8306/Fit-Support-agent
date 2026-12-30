// Intent taxonomy (10 intents) + a deterministic rule classifier.
// The rule classifier is the offline default and the fallback when the LLM is unavailable or
// returns something invalid. Intent never decides the outcome alone — decide.js does, with order data.

export const INTENTS = {
  order_status: {
    label: "Order status / tracking",
    needsOrder: true,
    example: "Where is my order FC-1001?",
  },
  delivery_issue: {
    label: "Delivery problem (failed attempt, marked delivered but not received)",
    needsOrder: true,
    example: "Tracking says delivered but I never got it.",
  },
  cancel_order: {
    label: "Cancel an order",
    needsOrder: true,
    example: "Please cancel FC-1008.",
  },
  return_request: {
    label: "Return an item",
    needsOrder: true,
    example: "I want to return the tee from FC-1004.",
  },
  exchange_request: {
    label: "Exchange for another size",
    needsOrder: true,
    example: "Can I exchange it for a size M?",
  },
  refund_status: {
    label: "Refund status or refund request",
    needsOrder: true,
    example: "When will I get my refund for FC-1006?",
  },
  product_issue: {
    label: "Damaged, defective, wrong item or product-safety concern",
    needsOrder: true,
    example: "My tee arrived with a torn seam.",
  },
  payment_cod: {
    label: "Payment and Cash-on-Delivery questions",
    needsOrder: false,
    example: "I paid cash. How do I get my money back if I return?",
  },
  policy_question: {
    label: "General policy question (shipping, fees, sale items, contact)",
    needsOrder: false,
    example: "Do you deliver to Dubai?",
  },
  other: {
    label: "Unclear or out of scope",
    needsOrder: false,
    example: "Hello?",
  },
};

export const INTENT_IDS = Object.keys(INTENTS);

// [regex, weight]. Weights are additive; ties break by PRIORITY (more specific first).
const RULES = {
  product_issue: [
    [/\b(damaged|torn|tear|ripped|defect(ive)?|stain(ed)?|hole|broken|faded|poor quality|missing item)\b/i, 4],
    [/\bwrong (item|product|colou?r|size sent|piece)\b/i, 4],
    [/\b(rash|itch(ing|y)?|allerg\w*|skin (reaction|irritation))\b/i, 4],
  ],
  delivery_issue: [
    [/\b(tracking|app|status|it|message|sms|website)\b.*\b(says|shows|showing|marked)\b.*\bdelivered\b/i, 3],
    [/\bnever (received|got) (it|my (order|parcel|package)|the (order|parcel|package))\b/i, 3],
    [/\b(not|didn'?t|did not|haven'?t|have not)\s+(received?|got|get)\s+(it|my (order|parcel|package)|the (order|parcel|package))\b/i, 3],
    [/\b(delivery|attempt)\b.*\b(fail(ed)?|unsuccessful)\b|\bfailed (delivery|attempt)\b/i, 3],
    [/\b(courier|delivery (guy|boy|person|agent|partner))\b.*\b(never came|didn'?t come|did not come|no show|never showed)\b/i, 2],
    [/\breschedul\w*|\bmissed (the )?delivery\b/i, 2],
  ],
  cancel_order: [[/\bcancel\w*/i, 4]],
  exchange_request: [
    [/\bexchang\w*/i, 4],
    [/\b(different|another|bigger|smaller) size\b|\bsize (up|down)\b|\bswap\b/i, 3],
    [/\btoo (big|small|tight|loose|large|short|long)\b/i, 2],
  ],
  return_request: [
    [/\breturn(ing)?\b(?! to origin)/i, 3],
    [/\bsend (it |this |them )?back\b/i, 2],
    [/\bchanged my mind\b/i, 2],
    [/\b(don'?t|didn'?t|do not|did not) (want|like)\b/i, 1],
  ],
  refund_status: [
    [/\brefund\w*/i, 3],
    [/\bmoney back\b|\b(where|when)\b.*\b(refund|money)\b/i, 2],
  ],
  payment_cod: [
    [/\bcod\b|\bcash on delivery\b/i, 3],
    [/\bpaid (in )?cash\b/i, 2],
    [/\b(upi|payment|charged twice|deducted|debited)\b/i, 2],
  ],
  order_status: [
    [/\bwhere('?s| is| are)? (my |the )?(order|orders|parcel|package|stuff)\b/i, 3],
    [/\bwhere('?s| is| are)?\b.{0,12}\bFC[\s-]?\d{4}\b|\b(any )?update on\b/i, 3],
    [/\btrack(ing)?\b/i, 2],
    [/\bstatus\b/i, 2],
    [/\bgoing back\b|\bsent back to you\b|\breturning to (you|the warehouse)\b/i, 2],
    [/\bwhen will (it|my order|the order|i get (it|my order))\b/i, 2],
    [/\b(arrive|arriving|reach|eta|dispatch(ed)?|shipped)\b/i, 1],
  ],
  policy_question: [
    [/\b(policy|policies|gst|gstin|invoice|international|ship(ping)? to|deliver to|fees?|charges?|timings|contact|sale items?|returnable)\b/i, 2],
  ],
};

// Hinglish / romanised-Hindi patterns, added after the held-out run (v2.1). Indian D2C inboxes
// are often Hinglish; the LLM classifier handles this better, these keep the offline mode usable.
const HINGLISH = {
  order_status: [[/\b(kab|kaha|kahan)\b.{0,30}\b(aayega|ayega|aaega|aega|pahunchega|pohchega|milega)\b|\bkya scene\b/i, 3]],
  delivery_issue: [[/\b(dobara|phir se|phir|fir se|fir)\s+(try|aayega|ayega|aaega|aega|aa)\w*|\b(parcel|delivery|courier)\s*(wala|wale|boy)\b/i, 3]],
  return_request: [[/\b(wapas|vapas|waapas|wapis)\s*(karna|karni|kar|karo|karu|lelo|le lo|lena|bhej|bhejna|dena|de do)\b|\breturn\s*(karna|karni|karu|karo|kar)\b/i, 3]],
  exchange_request: [[/\b(badalna|badalni|badal|badli|change karna|change karo|size change)\b/i, 3]],
  refund_status: [[/\b(paisa|paise|pese|money|amount)\b.{0,30}\b(wapas|vapas|nahi aaya|nahi aya|nhi aaya|credit|refund|kab|kaise)\b/i, 3]],
  product_issue: [[/\b(fata|phata|fati|phati|kharab|tuta|toota|tooti|tuti|daag|ganda)\b|\bstitching\s+(nikli|khul|udh)\w*/i, 4]],
  policy_question: [[/\b(karte ho|karte hai|karte hain|hota hai|milta hai|available hai)\b/i, 2]],
};
for (const [intent, rules] of Object.entries(HINGLISH)) RULES[intent].push(...rules);

const PRIORITY = [
  "product_issue",
  "delivery_issue",
  "cancel_order",
  "exchange_request",
  "return_request",
  "refund_status",
  "payment_cod",
  "order_status",
  "policy_question",
];

/**
 * @param {string} message
 * @param {{hasOrderId:boolean}} ctx
 * @returns {{intent:string, confidence:number, scores:object, secondary:string|null, method:"rules"}}
 */
export function classifyIntentRules(message, { hasOrderId = false } = {}) {
  const text = String(message || "");
  const scores = Object.fromEntries(PRIORITY.map((i) => [i, 0]));
  for (const [intent, rules] of Object.entries(RULES)) {
    for (const [re, w] of rules) if (re.test(text)) scores[intent] += w;
  }
  // A general, hypothetical question with no order attached reads as a policy question.
  if (!hasOrderId && /^\s*(do|does|can|could|are|is|what('?s| is| are)|how (much|long)|kya)\b/i.test(text)) {
    scores.policy_question += 3;
  }
  // "If I return a COD order…" / "agar return karu…" with no order: a hypothetical payment question.
  if (!hasOrderId && /\b(if|agar)\b/i.test(text) && scores.payment_cod > 0) {
    scores.payment_cod += 3;
  }
  const ranked = PRIORITY.map((i) => [i, scores[i]])
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1] || PRIORITY.indexOf(a[0]) - PRIORITY.indexOf(b[0]));

  if (!ranked.length) return { intent: "other", confidence: 0.3, scores, secondary: null, method: "rules" };
  const [top, second] = ranked;
  const total = ranked.reduce((s, [, v]) => s + v, 0);
  const confidence = Math.min(0.97, Number((0.5 + 0.5 * (top[1] / total)).toFixed(2)));
  return { intent: top[0], confidence, scores, secondary: second ? second[0] : null, method: "rules" };
}

/** Which ordered items does the message refer to? Matches on product-name words and category. */
export function matchItems(message, items = []) {
  const text = String(message || "").toLowerCase();
  const CATEGORY_WORDS = {
    innerwear: ["boxer", "boxers", "innerwear", "underwear", "brief", "briefs"],
    tops: ["tee", "t-shirt", "tshirt", "shirt", "hoodie", "top", "overshirt"],
    bottoms: ["shorts", "pants", "trousers", "jeans", "cargo", "denim"],
    outerwear: ["jacket", "puffer", "coat"],
    accessories: ["beanie", "cap", "hat"],
  };
  return items.filter((it) => {
    const nameWords = it.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !["with", "pack", "everyday", "fit"].includes(w));
    if (nameWords.some((w) => new RegExp(`\\b${w}s?\\b`).test(text))) return true;
    return (CATEGORY_WORDS[it.category] || []).some((w) => new RegExp(`\\b${w}\\b`).test(text));
  });
}
