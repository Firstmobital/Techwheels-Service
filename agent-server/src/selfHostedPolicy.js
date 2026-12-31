// The one policy for every employee that runs on our own inference servers.
//
// These servers cost nothing per token, so nothing here ends a task because of a number of turns, seconds, tokens or
// characters. Work stops only for a real reason: a person cancelled it, the server is gone, the model broke, the text is
// larger than the model itself can hold, or the employee goes round in circles.
//
// Cloud and CLI employees are not affected by anything in this file.
import { clip } from "./adapters/transcript.js";

export const isSelfHosted = (agent) => String(agent?.provider || "").startsWith("Self-Hosted");

/** The tool text limit of this employee: none on our own servers, `max` characters elsewhere. */
export const textLimit = (agent) => (text, max) => (isSelfHosted(agent) ? (typeof text === "string" ? text : JSON.stringify(text)) : clip(text, max));

// ── Several calls in one answer ──────────────────────────────────────────────
// Nothing is dropped. But a page changes with every action, so a second action chosen before the model saw the new page
// is answered instead of run; waiting and looking are always fine.
const LOOKS = new Set(["browser_snapshot", "browser_wait"]);
export function heldBrowserCalls(calls) {
  const held = new Set();
  let acted = false;
  for (const c of calls) {
    if (!String(c.name).startsWith("browser_") || LOOKS.has(c.name)) continue;
    if (acted) held.add(c.id);
    acted = true;
  }
  return held;
}
export const HELD_TEXT = "Not run: the page may have changed after your first action in this answer. Look at the newest browser_snapshot, then make this call again if it is still right.";

// ── Going round in circles ───────────────────────────────────────────────────
// A step counts as "nothing new" only when the same call gave the same result as before. Any new result clears the
// count, so a long task that moves on is never touched.
export const STUCK_WARN = 6; // told once, then every 6
export const STUCK_STOP = 24; // four warnings changed nothing
// What differs between two looks at the same page: the frame's random id, time stamps in addresses.
const steady = (s) => String(s ?? "").replace(/UNTRUSTED CONTENT [0-9a-f]+/g, "").replace(/\b\d{10,}\b/g, "#");
function hash(s) { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31) ^ c; } return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${s.length.toString(36)}`; }
const NEUTRAL = /A person (still controls|has taken control)|reserved by another/i; // waiting for somebody else is not going in circles

/** Notes one finished step. Returns { repeats, warn, stop, moved }. */
export function noteStep(state, call, result) {
  const p = (state.steps ||= { seen: [], repeats: 0 });
  const text = steady(result?.content);
  if (call.name === "browser_wait" || NEUTRAL.test(text)) return { repeats: p.repeats, moved: false };
  const key = hash(`${call.name}\n${JSON.stringify(call.input || {})}\n${text}`);
  const known = p.seen.includes(key);
  if (!known) { p.seen.push(key); p.repeats = 0; return { repeats: 0, moved: !result?.is_error }; }
  p.repeats += 1;
  return { repeats: p.repeats, moved: false, warn: p.repeats % STUCK_WARN === 0 && p.repeats < STUCK_STOP, stop: p.repeats >= STUCK_STOP };
}
export const stuckNote = (n, call) => `[AI OS runner] The last ${n} steps brought nothing new: the same calls gave the same results (last: ${call.name} ${clip(JSON.stringify(call.input || {}), 200)}). Do not repeat them. Read the newest page again from top to bottom, compare it with the step of your instructions you are at, and do the next step in another way. If the task cannot go on, finish with the result your instructions ask for in that case.`;

// ── When the model itself is full ────────────────────────────────────────────
// The saved transcript always stays complete. Only what is sent to the model gets shorter, and only page views that a
// newer view has replaced (their refs no longer work). Instructions, the task, every call the employee made, every
// answer to an action and the newest pages always go in full, and each shortened place says so.
const PAGE = "browser_snapshot";
const FRESH = 2; // the newest page views stay whole
const valueLine = /^\[\d+-\d+\] \S+ ".*?"\s*value="(?!")|^\[\d+-\d+\] (gridcell|td|treeitem) "[^"]/;
export function outlinePage(content) {
  const lines = String(content).split("\n");
  const head = lines.filter((l) => /^(URL|Title|Dialog|Note)\b/.test(l));
  const values = lines.filter((l) => valueLine.test(l)).map((l) => l.replace(/^\[\d+-\d+\] /, ""));
  const id = /BEGIN UNTRUSTED CONTENT (\S+)/.exec(content)?.[1];
  const body = values.length ? `What its fields and rows showed:\n${values.join("\n")}` : "";
  return `[AI OS runner: an older view of a page, shortened because the model is full. Its refs no longer work. Take a browser_snapshot to see a page as it is now.]\n${head.join("\n")}${body ? `\n${id ? `BEGIN UNTRUSTED CONTENT ${id}\n${body}\nEND UNTRUSTED CONTENT ${id}` : body}` : ""}`;
}

/** What the model is sent: the transcript, with page views before `state.compact.before` shortened. */
export function modelView(transcript, compact, isRead = () => false) {
  if (!compact) return transcript;
  return transcript.map((e, i) => {
    if (e.role !== "tool" || i >= compact.before) return e;
    return { ...e, results: e.results.map((r) => {
      if (r.is_error) return r;
      if (r.name === PAGE) return { ...r, content: compact.level >= 2 ? "[AI OS runner: an older view of a page, left out because the model is full. Take a browser_snapshot to see a page as it is now.]" : outlinePage(r.content) };
      if (compact.level >= 2 && isRead(r.name) && String(r.content).length > 400) return { ...r, content: `[AI OS runner: this look-up answer of ${String(r.content).length} characters was left out because the model is full. Call ${r.name} again if you need it.]` };
      return r;
    }) };
  });
}

/** The next safe step when the model is full, or null when nothing more may be shortened. */
export function nextCompaction(transcript, current, isRead = () => false) {
  const pages = transcript.flatMap((e, i) => (e.role === "tool" && e.results.some((r) => r.name === PAGE) ? [i] : []));
  // Everything up to the page views that stay whole. Without pages: all but the newest results.
  const results = transcript.flatMap((e, i) => (e.role === "tool" ? [i] : []));
  const before = (pages.length > FRESH ? pages.at(-FRESH) : pages.length ? pages[0] : results.length > FRESH ? results.at(-FRESH) : 0);
  const size = (c) => JSON.stringify(modelView(transcript, c, isRead)).length;
  const now = size(current);
  for (const c of [{ before, level: 1 }, { before, level: 2 }]) {
    if (current && (c.level < current.level || c.before < current.before)) continue;
    if (size(c) < now) return c;
  }
  return null;
}
