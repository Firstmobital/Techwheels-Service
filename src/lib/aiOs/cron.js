// Small, dependency-free 5-field cron implementation with time-zone support.
// Fields: minute hour day-of-month month day-of-week (0/7 = Sunday).
// Supports * , - / names (JAN, MON) and @hourly/@daily/@weekly/@monthly.
// Day-of-month and day-of-week follow Vixie cron: when both are restricted,
// a day matches if EITHER matches.

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MACROS = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *" };
const SPECS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS, offset: 1 },
  { name: "day of week", min: 0, max: 7, names: DAYS, offset: 0 },
];

function parseValue(raw, spec) {
  const upper = raw.toUpperCase();
  if (spec.names) {
    const i = spec.names.indexOf(upper);
    if (i >= 0) return i + spec.offset;
  }
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid ${spec.name} value "${raw}"`);
  const n = Number(raw);
  if (n < spec.min || n > spec.max) throw new Error(`${spec.name} value ${n} out of range ${spec.min}-${spec.max}`);
  return n;
}

function parseField(field, spec) {
  const values = new Set();
  for (const part of field.split(",")) {
    if (!part) throw new Error(`Empty list item in ${spec.name}`);
    const [range, stepRaw] = part.split("/");
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid step in ${spec.name}`);
    let lo, hi;
    if (range === "*") { lo = spec.min; hi = spec.max; }
    else if (range.includes("-")) {
      const [a, b] = range.split("-");
      lo = parseValue(a, spec); hi = parseValue(b, spec);
      if (lo > hi) throw new Error(`Invalid range ${range} in ${spec.name}`);
    } else {
      lo = parseValue(range, spec);
      hi = stepRaw === undefined ? lo : spec.max;
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return values;
}

// "@daily" -> "0 0 * * *". The database stores 5-field expressions only, so
// macros are expanded before saving.
export function expandCronMacro(expr) {
  const source = String(expr || "").trim();
  return MACROS[source.toLowerCase()] || source;
}

export function parseCron(expr) {
  const source = String(expr || "").trim();
  const normalized = MACROS[source.toLowerCase()] || source;
  const fields = normalized.split(/\s+/);
  if (fields.length !== 5) throw new Error("Cron expression needs 5 fields: minute hour day month weekday");
  const [minute, hour, dom, month, dow] = fields.map((f, i) => parseField(f, SPECS[i]));
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return {
    minute, hour, dom, month, dow,
    domRestricted: fields[2] !== "*",
    dowRestricted: fields[4] !== "*",
  };
}

export function isValidCron(expr) {
  try { parseCron(expr); return true; } catch { return false; }
}

// Wall-clock parts of an instant in a time zone.
function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  const p = Object.fromEntries(fmt.formatToParts(date).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  return { year: p.year, month: p.month, day: p.day, hour: p.hour === 24 ? 0 : p.hour, minute: p.minute, second: p.second };
}

// Converts a wall-clock time in a zone to an instant (handles DST by re-checking the offset).
function zonedToInstant(wall, timeZone) {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  let guess = asUtc;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const diff = asUtc - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

function dayMatches(c, y, m, d) {
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const domOk = c.dom.has(d);
  const dowOk = c.dow.has(dow);
  if (c.domRestricted && c.dowRestricted) return domOk || dowOk;
  if (c.domRestricted) return domOk;
  if (c.dowRestricted) return dowOk;
  return true;
}

// Next run strictly after `from`, evaluated in `timeZone`. Returns null if none within ~5 years.
export function nextRun(expr, from = new Date(), timeZone = "Asia/Kolkata") {
  const c = typeof expr === "string" ? parseCron(expr) : expr;
  const start = zonedParts(new Date(from.getTime() + 60_000 - (from.getTime() % 60_000)), timeZone);
  // Iterate on a UTC-encoded wall clock; convert back to an instant at the end.
  let t = new Date(Date.UTC(start.year, start.month - 1, start.day, start.hour, start.minute));
  const limit = t.getTime() + 5 * 366 * 86_400_000;
  while (t.getTime() < limit) {
    const y = t.getUTCFullYear(), mo = t.getUTCMonth() + 1, d = t.getUTCDate(), h = t.getUTCHours(), mi = t.getUTCMinutes();
    if (!c.month.has(mo)) { t = new Date(Date.UTC(y, mo, 1)); continue; }
    if (!dayMatches(c, y, mo, d)) { t = new Date(Date.UTC(y, mo - 1, d + 1)); continue; }
    if (!c.hour.has(h)) { t = new Date(Date.UTC(y, mo - 1, d, h + 1)); continue; }
    if (!c.minute.has(mi)) { t = new Date(t.getTime() + 60_000); continue; }
    const instant = zonedToInstant({ year: y, month: mo, day: d, hour: h, minute: mi }, timeZone);
    if (instant.getTime() > from.getTime()) return instant;
    t = new Date(t.getTime() + 60_000);
  }
  return null;
}

export function nextRuns(expr, count = 3, from = new Date(), timeZone = "Asia/Kolkata") {
  const out = [];
  let cursor = from;
  const parsed = parseCron(expr);
  for (let i = 0; i < count; i++) {
    const n = nextRun(parsed, cursor, timeZone);
    if (!n) break;
    out.push(n);
    cursor = n;
  }
  return out;
}

export const CRON_PRESETS = [
  ["Mon–Sat 9:30 am", "30 9 * * 1-6"],
  ["Every hour", "0 * * * *"],
  ["Every 15 minutes", "*/15 * * * *"],
  ["Daily 7 pm", "0 19 * * *"],
  ["Monday 10 am", "0 10 * * 1"],
  ["1st of month 9 am", "0 9 1 * *"],
];
