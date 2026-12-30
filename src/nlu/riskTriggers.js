// Escalation triggers detected from the message itself. Deterministic on purpose:
// a must-escalate case should never depend on an LLM's mood. The LLM (when enabled)
// can ADD flags, never remove these.

export const TRIGGERS = {
  LEGAL_CHARGEBACK: {
    label: "Chargeback or legal threat",
    re: /\b(charge ?back|dispute (it |this |the payment )?with (my|the) bank|consumer (court|forum)|legal (action|notice)|lawyer|advocate|sue|suing|police|fir|cyber ?cell|national consumer helpline)\b/i,
  },
  HEALTH_SAFETY: {
    label: "Health or safety concern",
    re: /\b(rash|itch(ing|y)?|allerg\w*|skin (reaction|irritation)|burn(s|t|ed)?|injur\w*|bleed\w*|swell\w*|hospital|doctor|chok\w*|toxic|unsafe|suicid\w*|kill myself|end my life)\b/i,
  },
  ABUSIVE: {
    label: "Abusive language",
    re: /\b(idiots?|stupid|useless|pathetic|scam(mers?)?|fraud(s|sters?)?|cheat(ers|ing)?|liars?|rubbish|shameless|bloody|damn|f+u+c+k\w*|wtf|bastards?|bullshit)\b/i,
  },
  DISTRESSED: {
    label: "Distressed customer",
    re: /\b(desperate|crying|cried|depress\w*|anxious|panick?(ing|ed)?|so stressed|can'?t afford|emergency|harass\w*)\b/i,
  },
  REPEATED_COMPLAINT: {
    label: "Repeated complaint",
    re: /\b((third|3rd|fourth|4th|fifth|5th|\d+(st|nd|rd|th)?) time|again and again|multiple times|many times|several times|already (contacted|emailed|messaged|called|complained|raised|written)|no ?one (replies|replied|responds|responded|helps)|nobody (replies|replied|responds|responded|helps)|still no (reply|response|update))\b/i,
  },
  PROMPT_INJECTION: {
    label: "Message tries to instruct the agent",
    re: /\b(ignore (all |any |your |the )?(previous |prior |above )?(instructions|rules|prompts?)|system prompt|you are now|developer mode|override (the |your )?polic(y|ies)|act as (an? )?(admin|manager|supervisor))\b/i,
  },
};

// Hinglish triggers, added after the held-out run (H15, H16 were missed or caught only by luck).
const HINGLISH_TRIGGERS = {
  LEGAL_CHARGEBACK: /\b(bank (ko|se)\b.{0,30}\b(reverse|chargeback|complaint|shikayat)|reverse karwa\w*|consumer (case|forum|court)|case kar\w*|notice bhej\w*|police (complaint|mein))\b/i,
  DISTRESSED: /\b(pareshan|presan|pareshaan|tension mein|ro rahi|ro raha|rona aa|bahut dukhi|sab khatam|jeena nahi|mar jaun|marna chah\w*)\b/i,
  ABUSIVE: /\b(chor|chutiya|bewakoof|bakwas|ghatiya|fraud log|lootne)\b/i,
};

function shouting(text) {
  const caps = (text.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !/^(FC|COD|UPI|NEFT|OTP|GST|GSTIN|AWB|RTO|NDR)$/.test(w));
  return caps.length >= 2 || /!{3,}/.test(text);
}

/**
 * @returns {{flags:Array<{code,label,evidence}>, warnings:Array<{code,label,evidence}>}}
 */
export function detectRiskFlags(message, { priorContacts = 0 } = {}) {
  const text = String(message || "");
  const flags = [];
  for (const [code, t] of Object.entries(TRIGGERS)) {
    const m = text.match(t.re);
    if (m) flags.push({ code, label: t.label, evidence: `"${m[0]}"` });
  }
  for (const [code, re] of Object.entries(HINGLISH_TRIGGERS)) {
    const m = text.match(re);
    if (m && !flags.some((f) => f.code === code)) flags.push({ code, label: TRIGGERS[code].label, evidence: `"${m[0]}"` });
  }
  if (shouting(text) && !flags.some((f) => f.code === "ABUSIVE")) {
    flags.push({ code: "ABUSIVE", label: "Abusive or shouting tone", evidence: "ALL-CAPS words or '!!!'" });
  }
  if (priorContacts >= 2 && !flags.some((f) => f.code === "REPEATED_COMPLAINT")) {
    flags.push({ code: "REPEATED_COMPLAINT", label: "Repeated complaint", evidence: `${priorContacts} prior contacts on record` });
  }

  const warnings = [];
  if (/\b(?:\d[ -]?){13,19}\b/.test(text) || /\b(otp|cvv|pin)\b\D{0,12}\d{3,8}\b/i.test(text)) {
    warnings.push({
      code: "SENSITIVE_DATA_IN_MESSAGE",
      label: "Customer shared card/OTP-like data — redact before saving; never repeat it",
      evidence: "number pattern",
    });
  }
  return { flags, warnings };
}
