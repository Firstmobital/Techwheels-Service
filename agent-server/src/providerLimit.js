// Provider subscription / quota errors from CLIs (Claude Code, Codex, Cursor, etc.)
// are transient: the task should wait and run again, not count as a "real" failure.

const LIMIT_RE = /weekly limit|rate limit|too many requests|overloaded|usage limit|quota exceeded|you'?ve hit your/i;

export const isProviderLimitError = (message) => LIMIT_RE.test(String(message || ""));

/** Milliseconds from now until the task should run again. */
export function providerLimitRetryMs(message) {
  const s = String(message || "");
  const reset = s.match(/resets?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\((UTC|IST)\))?/i);
  if (reset) {
    let hour = Number(reset[1]);
    const minute = Number(reset[2] || 0);
    const ampm = (reset[3] || "").toLowerCase();
    const ist = (reset[4] || "UTC").toUpperCase() === "IST";
    if (ampm === "pm" && hour < 12) hour += 12;
    if (ampm === "am" && hour === 12) hour = 0;
    const now = Date.now();
    if (ist) {
      const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
      const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
      const base = Date.parse(`${p.year}-${p.month}-${p.day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`);
      const at = base > now ? base : base + 86_400_000;
      return Math.max(60_000, at - now);
    }
    const target = new Date();
    target.setUTCHours(hour, minute, 0, 0);
    if (target.getTime() <= now) target.setUTCDate(target.getUTCDate() + 1);
    return Math.max(60_000, target.getTime() - now);
  }
  if (/weekly limit/i.test(s)) return 24 * 3600_000;
  return 30 * 60_000;
}