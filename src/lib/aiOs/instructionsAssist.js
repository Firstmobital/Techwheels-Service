// Helpers for writing agent instructions: voice dictation clean-up and secret
// stripping before any text is sent to the "Write with AI" edge function.
// Pure functions, no browser or network access, so they can be unit tested.

export const INSTRUCTIONS_MAX = 8000;

// Spoken punctuation the browser's speech recognition leaves as words.
const SPOKEN = [
  [/\s*\b(new paragraph|next paragraph)\b\s*/gi, "\n\n"],
  [/\s*\b(new line|next line)\b\s*/gi, "\n"],
  [/\s*\b(full stop|period)\b/gi, "."],
  [/\s*\bcomma\b/gi, ","],
  [/\s*\bquestion mark\b/gi, "?"],
  [/\s*\b(exclamation mark|exclamation point)\b/gi, "!"],
  [/\s*\bsemicolon\b/gi, ";"],
  [/\s*\bcolon\b/gi, ":"],
  [/\s*\b(bullet point|bullet)\b\s*/gi, "\n- "],
];

// Words dictation often gets wrong in this business, written the way staff write them.
const TERMS = [
  [/\btech ?wheels?\b/gi, "Techwheels"],
  [/\btata\b/gi, "Tata"],
  [/\bd\.? ?m\.? ?s\b/gi, "DMS"],
  [/\bc\.? ?r\.? ?m\b/gi, "CRM"],
  [/\bs\.? ?o\b(?= number| numbers)/gi, "SO"],
  [/\bev\b/gi, "EV"],
  [/\bpv\b/gi, "PV"],
  [/\bpan\b(?= card| number)/gi, "PAN"],
  [/\bform sixty\b/gi, "Form 60"],
  [/\bjagat ?pura\b/gi, "Jagatpura"],
  [/\bsita ?pura\b/gi, "Sitapura"],
  [/\bajmer road\b/gi, "Ajmer Road"],
  [/\bjob card\b/gi, "job card"],
  [/\bajmer road\b/gi, "Ajmer Road"],
  [/\bwhats ?app\b/gi, "WhatsApp"],
  [/\bsiebel\b/gi, "Siebel"],
  [/\bi\b/g, "I"],
];

/** Turn raw dictated speech into tidy text: punctuation words, spacing, capitals, business terms. */
export function tidyDictation(raw) {
  let t = String(raw ?? "");
  for (const [re, rep] of SPOKEN) t = t.replace(re, rep);
  for (const [re, rep] of TERMS) t = t.replace(re, rep);
  t = t
    .replace(/[ \t]+/g, " ")
    .replace(/ +([,.;:?!])/g, "$1")
    .replace(/([,.;:?!])(?=[A-Za-z])/g, "$1 ")
    .replace(/([.?!]){2,}/g, "$1")
    .replace(/ *\n */g, "\n")
    .trim();
  // Capital letter at the start of each sentence, line and bullet.
  t = t.replace(/(^|[.?!]\s+|\n-?\s*)([a-z])/g, (_, p, c) => p + c.toUpperCase());
  // A dictated phrase ends with a full stop unless it already has punctuation or is a bullet line.
  const lastLine = t.split("\n").pop() || "";
  if (t && /[A-Za-z0-9)\]]$/.test(t) && !/^-\s/.test(lastLine)) t += ".";
  return t;
}

/** Add a dictated chunk to the existing instructions with sensible spacing. */
export function appendDictation(existing, chunk, max = INSTRUCTIONS_MAX) {
  const add = tidyDictation(chunk);
  if (!add) return String(existing ?? "");
  const base = String(existing ?? "");
  let sep = "";
  if (base && !/\s$/.test(base)) sep = add.startsWith("\n") ? "" : " ";
  return (base + sep + add).slice(0, max);
}

const SECRET_PATTERNS = [
  // "password: xyz", "pwd = xyz", "otp 1234", "api key: ..." — keep the label, drop the value
  /\b(pass(?:word|wd|code)?|pwd|pin|otp|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key)\b(\s*(?:is|=|:|-)?\s*)(\S+?)([.,;:!?]?)(?=\s|$)/gi,
];
const TOKEN_LIKE = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g, // OpenAI-style keys
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, // JWTs
  /\b(?:ghp|gho|github_pat|xox[abpr])_[A-Za-z0-9_]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** Replace anything that looks like a password, OTP or key with [removed]. Returns { text, removed }. */
export function stripSecrets(input) {
  let removed = 0;
  let t = String(input ?? "");
  for (const re of TOKEN_LIKE) t = t.replace(re, () => { removed++; return "[removed]"; });
  for (const re of SECRET_PATTERNS) {
    t = t.replace(re, (m, label, sep, value, end) => {
      // "password manager", "pin code of the showroom" etc: only strip values that look like secrets.
      if (value === "[removed]" || !/\d|[^A-Za-z]/.test(value) || /^(here|the|a|an|in|of|to|from|never|is)$/i.test(value)) return m;
      removed++;
      return `${label}${sep}[removed]${end}`;
    });
  }
  return { text: t, removed };
}

/** Body for the ai-os-instructions-assist edge function. */
export function buildAssistRequest(mode, draft) {
  const clip = (v, n) => stripSecrets(String(v ?? "").slice(0, n)).text;
  return {
    mode: mode === "tidy" ? "tidy" : "write",
    name: clip(draft?.name, 100),
    department: clip(draft?.department, 60),
    role: clip(draft?.role, 200),
    instructions: clip(draft?.instructions, INSTRUCTIONS_MAX),
  };
}

/** Browser speech recognition constructor, or null when the browser has none (Firefox, some in-app browsers). */
export function speechRecognitionClass(win = typeof window !== "undefined" ? window : undefined) {
  return win?.SpeechRecognition || win?.webkitSpeechRecognition || null;
}
