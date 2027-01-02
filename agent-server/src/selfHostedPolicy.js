// The one policy for every employee that runs on our own inference servers.
//
// These servers cost nothing per token, so nothing here ends a task because of a number of turns, seconds, tokens or
// characters. Work stops only for a real reason: a person cancelled it, the server is gone, the model broke, the text is
// larger than the model itself can hold, or the employee goes round in circles.
//
// Cloud and CLI employees are not affected by anything in this file.
//
// This file and adapters/selfHosted.js are the same, byte for byte, in Techwheels-Service and TECHWHEELS-WEB. Change
// both together: test/selfHostedShared.test.js fails when one of them is changed alone.
import { clip, userEntry } from "./adapters/transcript.js";

export const isSelfHosted = (agent) => String(agent?.provider || "").startsWith("Self-Hosted");

/** The tool text limit of this employee: none on our own servers, `max` characters elsewhere. */
export const textLimit = (agent) => (text, max) => (isSelfHosted(agent) ? (typeof text === "string" ? text : JSON.stringify(text)) : clip(text, max));

// ── Several calls in one answer ──────────────────────────────────────────────
// Nothing is dropped. But a page changes with every action, so a second action chosen before the model saw the new page
// is answered instead of run; waiting and looking are always fine.
const LOOKS = new Set(["browser_snapshot", "browser_wait"]);
/** The calls of this answer that must not run: call id → what the model is told. */
export function heldBrowserCalls(calls, transcript = []) {
  const held = new Map();
  const page = newestPage(transcript);
  let acted = false;
  for (const c of calls) {
    if (!String(c.name).startsWith("browser_") || LOOKS.has(c.name)) continue;
    const blind = [c.input?.ref, ...(Array.isArray(c.input?.fields) ? c.input.fields.map((f) => f?.ref) : [])].find((r) => typeof r === "string" && !page.has(r));
    if (acted) held.set(c.id, HELD_TEXT);
    else if (blind !== undefined) held.set(c.id, blindText(blind, page.read));
    acted = true;
  }
  return held;
}
// A ref counts only when the model has read it: it is on the newest page view, and no step since then opened another page.
// So a guessed ref never clicks on whatever happens to have that number.
const OPENS = new Set(["browser_open", "browser_login", "browser_click", "browser_back", "browser_recover", "browser_switch_page"]);
function newestPage(transcript) {
  let text = null;
  for (const e of transcript) if (e.role === "tool") for (const r of e.results || []) {
    if (r.is_error) continue;
    if (r.name === "browser_snapshot") text = String(r.content); else if (OPENS.has(r.name)) text = null;
  }
  const refs = new Set(text === null ? [] : [...text.matchAll(/^\[(\d+-\d+)\]/gm)].map((m) => m[1]));
  return { read: text !== null, has: (r) => refs.has(r) };
}
const blindText = (ref, read) => `Not run: ${read ? `there is no element ${clip(ref, 40)} on the page you read last` : "the page may have changed and you have not read it yet"}. Call browser_snapshot now, find the element by its name in the list it returns, and use the number in front of it.`;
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

// ── A result must be true ────────────────────────────────────────────────────
// Record numbers (SR-…, JC-…, INV/…) in a RESULT answer must come from a tool or from the task. A model that made one up
// is told so and goes on working; when it insists without doing anything new, the task fails instead of "succeeding".
const NUMBER = /\b[A-Z]{2,}[-/][\w/-]*\d{3,}[\w/-]*/g;
export function madeUpNumbers(transcript, answer) {
  if (!/^RESULT:/m.test(answer || "")) return [];
  const seen = new Set();
  const add = (t) => { for (const m of String(t ?? "").match(NUMBER) || []) seen.add(m); };
  for (const e of transcript) {
    if (e.role === "tool") for (const r of e.results || []) add(r.content);
    else if (e.role === "user" && !String(e.text).startsWith("[AI OS runner]")) add(e.text);
  }
  // "It is done" must be true as a whole. Any other result (HOLD, WAITING) may name a number in its reason, not as its own.
  const claims = /^RESULT:[ \t]*(OPENED|EXISTS)\b/m.test(answer) ? answer : (answer.match(/^(SR|JC):.*$/gm) || []).join("\n");
  return [...new Set(claims.match(NUMBER) || [])].filter((n) => !seen.has(n));
}
// The CRM reads "RESULT: OPENED" at the start of a line. Written as "**RESULT:** OPENED" the finished work looked
// unfinished, and the employee was sent back to the DMS. Only the marks around the labels and values go, never a word.
export function plainResult(answer) {
  const LINE = /^[ \t>*_`#-]*([A-Z][A-Z_]{0,14}[A-Z])[*_`]*:[ \t*_`]*(.*?)[ \t*_`]*$/gm;
  const text = String(answer || "");
  return [...text.matchAll(LINE)].some((m) => m[1] === "RESULT") ? text.replace(LINE, (_l, k, v) => (v ? `${k}: ${v}` : `${k}:`)) : text;
}
// A DMS page shows the job card of the selected service request, and only its title names that one. So the two numbers of a
// result must have been read together: on a page whose title names the SR, or in the SR's own row of a list.
export function foreignJobCard(transcript, answer) {
  if (!/^RESULT:[ \t]*(OPENED|EXISTS)\b/m.test(answer || "")) return null;
  const sr = /^SR:[ \t]*(SR-\S+)/m.exec(answer)?.[1]; const jc = /^JC:[ \t]*(JC-\S+)/m.exec(answer)?.[1];
  if (!sr || !jc) return null;
  const whole = (n) => new RegExp(`(?<![\\w/-])${n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?![\\w/-])`, "g");
  let titled = false; let owner = "";
  for (const r of transcript.flatMap((e) => (e.role === "tool" ? e.results || [] : []))) {
    const text = String(r.content ?? ""); const at = /^Title: .*?(SR-[\w/-]+)\s*$/m.exec(text)?.[1];
    if (at) titled = true;
    const jcs = [...text.matchAll(whole(jc))]; if (!jcs.length) continue;
    if (at === sr) return null;
    for (const m of jcs) {
      const before = text.slice(0, m.index); const last = [...before.matchAll(/SR-[\w/-]*\d/g)].at(-1);
      if (last?.[0] === sr && !/Customer Complaints|New Job Card/.test(before.slice(last.index))) return null;
    }
    if (at) owner = at;
  }
  return titled ? { sr, jc, owner } : null;
}
// Told twice, a third time it ends. Only the SAME claim counts: a changed answer is the employee using what it was told.
const claims = (state, name, key) => { const c = (state[name] ||= {}); c[key] = (c[key] || 0) + 1; return c[key]; };
/** Checks a final answer. null: fine. { note }: the employee goes on. { error }: the task ends as failed. */
export function checkResult(state, answer, { log }) {
  const bad = madeUpNumbers(state.transcript, answer);
  const other = bad.length ? null : foreignJobCard(state.transcript, answer);
  if (other) {
    const why = `${other.jc} was never read as the job card of ${other.sr}${other.owner ? `: on the page you read it belongs to ${other.owner}` : ""}`;
    if (claims(state, "foreign_claims", `${other.sr} ${other.jc}`) > 2) return { error: `The employee reported a job card of another service request, also after it was told twice: ${why}. Nothing it reported counts as done.` };
    log("answer.refused", `The answer was refused: ${why}.`);
    return { note: `[AI OS runner] Your answer was refused: ${why}. The lists under the Service Requests list belong to the selected row, which the page title names. The work is not finished. If you signed out, sign in again. Search the car, click the SR number cell of ${other.sr}, wait, take a browser_snapshot, check that the title names ${other.sr}, and read its own Job Card list. If that list is empty, ${other.sr} has no job card yet: go on with the step of your instructions for that case.` };
  }
  if (!bad.length) return null;
  const list = clip(bad.join(", "), 200);
  if (claims(state, "made_up_claims", [...bad].sort().join(" ")) > 2) return { error: `The employee reported ${list}, but that number was never on any page or in any answer it read, also after it was told twice. Nothing it reported counts as done: check in the application what really happened before you start the task again.` };
  log("answer.refused", `The answer was refused: ${list} was never on any page the employee read.`);
  return { note: `[AI OS runner] Your answer was refused: ${list} was never on any page you read, so it is not real. The work is not finished. Never write a number you have not read. Call browser_snapshot, see which step of your instructions you are really at, and go on from there. Give the RESULT only after the last step; if the task cannot go on, report that result as your instructions say, and leave a number you do not have empty.` };
}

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
    if (e.role === "assistant" && i < compact.before && e.raw?.ollama_thinking) { const { raw: _old, ...rest } = e; return rest; }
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

// ── Steps of the task loop (harness.js calls these; the rules are only here) ─
// Tells people what the server is doing with this answer, and the stall check that the task is alive. Silence alone
// never ends anything: the adapter asks the server, and only a server that is gone ends the wait.
const PHASE = { queued: "In the queue of the AI server", reading: "The model is working on its answer", writing: "The model is writing its answer", disconnected: "No connection to the AI server, trying again" };
export function inferenceReporter(task, agent, deps, { everyMs = 5 * 60_000 } = {}) {
  let shown = null; let shownAt = 0; let lost = false; let told = 0;
  const log = (action, summary, detail) => Promise.resolve(deps.store.log({ actor_type: "runner", actor_agent: agent.id, action, entity_type: "task", entity_id: task.id, summary, detail })).catch(() => {});
  return {
    state(s) {
      if (s.phase !== "disconnected") deps.onProgress?.(task.id);
      if (s.phase === "disconnected" && !lost) { lost = true; log("inference.disconnected", "The AI server does not answer; the task waits and keeps its place", { ms: s.ms }); }
      if (s.phase !== "disconnected") lost = false;
      // A long silence is worth a look by a person (status page, AI Providers); it is not a reason to stop.
      const half = Math.floor(s.ms / 1_800_000);
      if (s.phase === "reading" && half > told) { told = half; log("inference.long", `The model has been working on one answer for ${half * 30} minutes; the server is online`, { ms: s.ms }); }
      if (s.ms < 1000 && s.phase !== "queued") return; // short answers need no status line
      if (s.phase === shown && Date.now() - shownAt < everyMs) return;
      shown = s.phase; shownAt = Date.now();
      Promise.resolve(deps.store.setAgentStatus(agent.id, "working", clip(`${PHASE[s.phase]}${s.ms > 60_000 ? ` (${Math.round(s.ms / 60_000)} min)` : ""}: ${task.title || ""}`, 200))).catch(() => {});
    },
    async end() { if (shown) await Promise.resolve(deps.store.setAgentStatus(agent.id, "working", clip(task.title, 200))).catch(() => {}); },
  };
}

/** After an answer: what the next one of this task may build on. */
export function answered(state, res) {
  if (res.context) state.context = Math.max(state.context || 0, res.context);
  if (res.tokenRatio) state.token_ratio = res.tokenRatio;
  delete state.broken_answers; delete state.waiting_since;
}

/** After an answer that failed: true when `state` was changed so that the same step can be asked again. */
export function recoverAnswer(err, state, { isRead, log }) {
  // The model itself is full: everything stays saved, it is sent less of the old pages.
  if (err.code === "too_long" || err.code === "thought_too_long") {
    const next = nextCompaction(state.transcript, state.compact, isRead);
    if (!next) return false;
    state.compact = next;
    log("context.compacted", "The model was full: older page views are now sent in short form, and marked as such. The task goes on from where it was.", next);
    return true;
  }
  // The gateway ended the answer (its own limit), the model repeated itself or its tool call was unreadable: the same step
  // is tried again. Nothing was done in the meantime. When it goes on like that at the same step it is a real fault, and the task says which.
  const again = { server_timeout: 2, model_loop: 2, bad_call: 5 }[err.code] || 0;
  if ((state.broken_answers || 0) >= again) return false;
  state.broken_answers = (state.broken_answers || 0) + 1;
  if (err.code === "bad_call" && state.broken_answers === 1) state.transcript.push(userEntry("[AI OS runner] Your last tool call was not run: its arguments were not valid JSON. Make the call again, one call only, with plain JSON arguments."));
  if (err.code === "model_loop") state.transcript.push(userEntry("[AI OS runner] Your last answer repeated itself without end and was stopped; none of it was used. Answer again, shortly: make the next tool call, or give the final answer."));
  return true;
}

// Reminders that count only while nothing moves. (Each CRM has its own; the others are simply never set.)
const REMINDERS = ["empty_reply_nudges", "schema_retries", "job_card_footer_nudges", "estimate_finish_nudges", "made_up_claims"];
/** After the tools ran. { hint }: tell the employee; { stuck }: end the task with this reason. */
export function noteBatch(state, calls, results, { log }) {
  let hint; let stuck;
  for (const c of calls) {
    const step = noteStep(state, c, results[c.id]);
    if (step.moved) for (const k of REMINDERS) delete state[k];
    if (step.warn) hint = stuckNote(step.repeats, c);
    if (step.stop) stuck = clip(`Stopped: the employee went round in circles. Its last ${step.repeats} steps gave nothing new, also after it was told ${STUCK_STOP / STUCK_WARN - 1} times (last step: ${c.name} ${JSON.stringify(c.input || {})}). Everything before that is recorded; check what was done before you start the task again.`, 1000);
  }
  if (hint) log("task.no_progress", hint.replace("[AI OS runner] ", ""));
  return { hint, stuck };
}

/**
 * The server is off or busy: the change that puts the task back in the queue with its progress, to look again in a
 * minute. No limit, unless the employee has its own (max_wait_hours), counted from when the server went away; then null.
 */
export function waitForServer(err, task, agent, saved) {
  const since = saved?.waiting_since || Date.now();
  if (Date.now() - since >= (Number(agent.engine_config?.max_wait_hours) || Infinity) * 3600_000) return null;
  return { state: { ...(saved || {}), waiting_since: since }, status: "queued", runner_id: null, error: clip(err.message, 500), attempts: Math.max(0, (task.attempts || 1) - 1), not_before: new Date(Date.now() + 60_000).toISOString() };
}
