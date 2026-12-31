// Runs one task for one AI employee. The loop is provider-neutral and
// resumable: when a tool call needs approval, or the agent waits for a
// delegated task, the transcript is saved in ai_os_tasks.state and the task
// pauses. Any execution server can pick it up again later.
//
// Every write that moves a running task on is guarded by status = 'running'
// and runner_id = this runner: if the task was cancelled or taken over by
// another runner, the loop stops at its next persist without doing more work.
import { PROVIDERS } from "../../src/lib/aiOs/constants.js";
import { budgetState, checkOperation, needsApproval } from "../../src/lib/aiOs/policy.js";
import { clip, ProviderError, toolResultsEntry, userEntry } from "./adapters/transcript.js";
import { agentTurnLimitReached, buildToolset } from "./tools/index.js";
import { runNativeProcedure } from "./engines/crmNative.js";
import { sendChannelMessage } from "./tools/channels.js";
import { secretForHost, hostOf } from "./secrets.js";
import { blockedMessage, checkOutbound } from "./guardrails.js";
import { frameUntrusted, UNTRUSTED_PROMPT_NOTE } from "./untrusted.js";
import { priceUsage } from "./pricing.js";
import { liveAuthorization } from "./tools/liveAuth.js";
import { LIVE_BOOKING_CLI_TURNS } from "./stepLimit.js";
import { isProviderLimitError, providerLimitRetryMs } from "./providerLimit.js";
import { answerProblem } from "./adapters/selfHosted.js";
import { dmsLoginCredential } from "./dmsBrowser.js";
import { DmsWait, endedCleanly, managedDms, scriptedDms, withDmsLogin } from "./dmsLogin.js";
import { deferMs, isEstimateInfraError } from "./estimateInfra.js";
import { shapeInput } from "./toolInput.js";
import { browserConfig } from "./browser/client.js";
import { endInvoiceRun, invoiceTask, runInvoiceScript } from "./tools/bodyshopInvoice.js";
import { HELD_TEXT, heldBrowserCalls, isSelfHosted, modelView, nextCompaction, noteStep, stuckNote, textLimit } from "./selfHostedPolicy.js";

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const MAX_GUARDRAIL_RETRIES = 2;
const EMPTY_REPLY_NUDGES = 2;

/** True once the model has called tools or received tool results in this task's transcript. */
function transcriptUsedTools(transcript = []) {
  return transcript.some((e) => e.role === "tool" || (e.role === "assistant" && e.tool_calls?.length));
}

/** Bodyshop estimate tasks (input.bodyshop_estimate_id) must end in save_estimate_draft or estimate_needs_staff. */
export function estimateToolNames(transcript = [], extraCalls = []) {
  const names = new Set();
  for (const e of transcript) {
    for (const c of e.tool_calls || []) if (c.name) names.add(c.name);
    for (const r of e.results || []) if (r.name) names.add(r.name);
  }
  for (const c of extraCalls || []) if (c.name) names.add(c.name);
  return names;
}

const isEstimate = (task) => /^\d+$/.test(String(task?.input?.bodyshop_estimate_id ?? ""));
const ESTIMATE_END = new Set(["save_estimate_draft", "estimate_needs_staff"]);
/** Finished means saved: a save that was tried and refused does not count. */
export function estimateTaskFinished(task, transcript = []) {
  if (!isEstimate(task)) return true;
  return transcript.some((e) => (e.results || []).some((r) => ESTIMATE_END.has(r.name) && !r.is_error));
}

// Thrown when a guarded persist finds the task is no longer ours to run.
class TaskLost extends Error {}

// What stays of the working log once a task ends (state is cleared then).
export function compactLog(transcript, maxEntries = 60) {
  if (!Array.isArray(transcript)) return [];
  const small = (v) => { const j = JSON.stringify(v ?? {}); return j.length <= 1000 ? v : `${j.slice(0, 1000)}…`; };
  return transcript.slice(-maxEntries).map((e) => ({
    role: e.role,
    ...(e.text ? { text: clip(String(e.text), 2000) } : {}),
    ...(e.tool_calls?.length ? { tool_calls: e.tool_calls.map((c) => ({ id: c.id, name: c.name, input: small(c.input) })) } : {}),
    ...(e.results?.length ? { results: e.results.map((r) => ({ id: r.id, is_error: !!r.is_error, content: clip(String(r.content ?? ""), 500) })) } : {}),
  }));
}

// Aborts the running model call / CLI turn as soon as the task is cancelled
// (or taken over), instead of waiting for the turn to end.
function watchTask(store, task, everyMs) {
  const ctl = new AbortController();
  if (!(everyMs > 0) || !store.getTask) return { signal: ctl.signal, stop() {} };
  const timer = setInterval(async () => {
    const cur = await store.getTask(task.id).catch(() => null);
    if (cur && (cur.status !== "running" || (task.runner_id && cur.runner_id && cur.runner_id !== task.runner_id))) {
      clearInterval(timer);
      ctl.abort(new TaskLost());
    }
  }, everyMs);
  timer.unref?.();
  return { signal: ctl.signal, stop: () => clearInterval(timer) };
}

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

export function resolveModel(agent, settings) {
  return agent.model || settings?.default_model?.[agent.provider] || PROVIDERS[agent.provider]?.defaultModel || "";
}

export function selectExecutor(agent, deps, settings) {
  if (agent.execution_environment === "crm_native" || agent.provider === "CRM Native") return { native: true };
  const engineOpts = { fetchImpl: deps.fetchImpl, lookup: deps.lookup };
  if (agent.execution_environment === "agent_host") {
    // Self-hosted inference uses the harness tool loop (browser, CRM tools, …).
    // CLI providers use the signed-in account and the MCP tool bridge instead.
    const hostSpec = PROVIDERS[agent.provider];
    if (hostSpec?.adapter === "self_hosted") {
      const inference = deps.adapters.self_hosted;
      if (!inference) throw new ProviderError("Self-hosted inference is not set up on this agent host. Configure the private AI gateway on the host.");
      return { adapter: inference, selfHosted: true };
    }
    if (!deps.cliAdapter) throw new ProviderError("This agent runs on an AI OS agent host, and this server is not one");
    return { adapter: deps.cliAdapter };
  }
  if (agent.execution_environment === "switch") {
    // Server-configured endpoint and token (operator-controlled environment).
    return { adapter: deps.engine({ baseUrl: deps.cfg.switchUrl, token: deps.cfg.switchToken, label: "Switch", ...engineOpts }) };
  }
  const spec = PROVIDERS[agent.provider];
  if (!spec) throw new ProviderError(`Unknown provider ${agent.provider}`);
  if (spec.adapter === "engine") {
    const ec = agent.engine_config || {};
    if (!ec.endpoint_url || !/^https:\/\//i.test(ec.endpoint_url)) throw new ProviderError(`${agent.provider} engine endpoint must be an https:// URL`);
    const host = hostOf(ec.endpoint_url);
    const allowedHosts = settings?.allowed_engine_hosts;
    if (Array.isArray(allowedHosts) && !allowedHosts.map((h) => String(h).toLowerCase()).includes(host)) {
      throw new ProviderError(`Engine host ${host} is not in the organisation's allowed engine hosts`);
    }
    let token;
    try { token = secretForHost(deps.cfg.env || {}, ec.secret_env, ec.endpoint_url); } catch (err) { throw new ProviderError(err.message); }
    return { adapter: deps.engine({ baseUrl: ec.endpoint_url, token, label: agent.provider, ...engineOpts }) };
  }
  const adapter = deps.adapters[spec.adapter];
  if (!adapter) throw new ProviderError(`No adapter for ${agent.provider} on this execution server`);
  return { adapter };
}

export function formatToday(now = new Date()) {
  return now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

export function buildSystemPrompt(agent, settings, knowledge, now = new Date(), { room } = {}) {
  const ops = agent.access?.operations || [];
  const branches = agent.access?.branches?.length ? agent.access.branches.join(", ") : "all branches";
  const approvals = (agent.approval_required || []).filter((o) => ops.includes(o));
  const selfHosted = isSelfHosted(agent);
  const fit = textLimit(agent); // our own servers get every text in full
  const kb = knowledge.length
    ? fit(knowledge.map((k) => `### ${k.title} (${k.kind}${k.scope === "agent" ? ", your memory" : k.scope === "department" ? `, ${k.department}` : ""})\n${k.content}`).join("\n\n"), 12000)
    : "None yet.";
  const roomInstructions = room?.instructions ? String(room.instructions).trim() : "";
  const browserStart = agent.access?.browser?.start_url;
  const ollamaBrowser = selfHosted && browserStart && (ops.includes("browser_act") || ops.includes("read"));
  return [
    `You are ${agent.name}, an AI employee in the ${agent.department} department of Techwheels (a Tata Motors dealership group in India).`,
    agent.role ? `Role: ${agent.role}.` : "",
    "",
    "## Your instructions",
    agent.instructions,
    "",
    ...(roomInstructions ? [`## Room instructions (${room.name || "this room"})`, fit(roomInstructions, 8000), ""] : []),
    "## Working rules",
    `- You may perform: ${ops.join(", ") || "nothing beyond answering"}. Data scope: ${branches}.`,
    approvals.length ? `- These operations pause for human approval before they run: ${approvals.join(", ")}. Propose them normally; a person decides.` : "",
    "- Use tools to check facts instead of guessing. If a tool reports an error or a denial, adapt; do not retry the same call unchanged.",
    ...(ollamaBrowser ? [
      `- DMS browser: for the first browser_open in a task use only this start URL: ${browserStart}. Never open Logoff URLs (SWECmd=Logoff).`,
      "- Do one browser action at a time: read its result, and the page after it, before you choose the next.",
    ] : []),
    managedDms(agent) && !scriptedDms(agent) ? "- DMS session: the system signs you in before you start and signs out, with a check, after your task. This replaces any sign-in or sign-out step in your instructions: do not sign in, do not open a Logoff address. Only if a page shows the sign-in form, use browser_login once and then search again before you change anything." : "",
    "- Never ask for, store or repeat passwords, API keys or OTPs.",
    "- Messages to customers and other outside parties are checked before sending: do not include phone numbers, email addresses, Aadhaar or PAN numbers, or binding price/discount promises.",
    UNTRUSTED_PROMPT_NOTE,
    "- Finish with a clear, concise answer for the person or agent who asked: findings first, then any actions taken or still needed.",
    `- Organisation policy: ${settings?.data_policy || ""}`,
    "",
    "## Knowledge and memory",
    kb,
    "",
    `Today is ${formatToday(now)} (Asia/Kolkata).`,
  ].filter((l) => l !== null).join("\n");
}

// The task an inbound external message created (ai-os-inbound): the only task
// whose final answer may be sent back out to the external channel.
export function isRootInboundChat(task) {
  return task.kind === "chat" && !!task.input?.message_id && !task.parent_task_id && !task.delegated_by_agent_id;
}

export async function initialPrompt(task, agent, store, conv) {
  if (task.kind === "chat" && task.conversation_id) {
    conv = conv === undefined ? await store.getConversation(task.conversation_id) : conv;
    const history = await store.recentMessages(task.conversation_id, 30);
    const fit = textLimit(agent);
    const lines = history.map((m) => {
      if (m.sender_type === "external") {
        const who = `${m.sender_label || "External"} (via ${conv?.kind === "channel" ? "external channel" : "external"})`;
        return `[${who}]\n${frameUntrusted(fit(m.body, 4000), `an external sender (${m.sender_label || "unknown"})`)}`;
      }
      const who = m.sender_type === "agent" ? `${m.sender_label || "Agent"}${m.sender_agent_id === agent.id ? " (you)" : ""}` : m.sender_type === "human" ? `${m.sender_label || "Staff"} (staff)` : "System";
      return `[${who}] ${fit(m.body, 4000)}`;
    });
    const external = conv?.kind === "channel" && !!task.input?.message_id && !task.input?.from_agent;
    const ask = task.input?.from_agent
      ? `${task.input.from_agent} sent you: ${task.instruction}`
      : external
        ? `Reply to the latest external message:\n${frameUntrusted(task.instruction, "the external sender")}`
        : `Reply to the latest message addressed to you: ${task.instruction}`;
    return [
      `Conversation: "${conv?.title || "Chat"}" (${conv?.kind || "direct"}).`,
      "Recent messages, oldest first:",
      ...lines,
      "",
      ask,
    ].join("\n");
  }
  const estimateBench = isReadOnlyTask(task) && (task.input?.repair_card_id != null || agent?.access?.ev_estimate === true || agent?.access?.pv_estimate === true);
  let mode = "";
  if (isReadOnlyTask(task)) {
    mode = estimateBench
      ? "READ-ONLY ESTIMATE TASK: use read_estimate_car and the other estimate look-up tools named in the instruction. Do not call save_estimate_draft or save lines. Do not use search_knowledge instead of estimate tools when a repair_card_id is given.\n\n"
      : "READ-ONLY TASK: only look things up. Do not change, save or submit anything; anything that would need a person's approval will be refused. Search with the search fields (not by typing into a record), and report findings and a proposed plan.\n\n";
  } else if (task.input?.supervised === true) {
    mode = `SUPERVISED TASK${task.input?.subject ? ` for ${task.input.subject}` : ""}: every saving or transactional step goes to a person for approval first; never repeat a step that may already have happened.\n\n`;
  }
  if (task.kind === "delegation") return `${mode}Task delegated to you by ${task.input?.delegated_by || "another agent"}: ${task.title}\n\n${task.instruction}`;
  return `${mode}${task.title}\n\n${task.instruction}`;
}

// Pictures named in a task's input (files in the employee's own storage folder)
// go with its first message. They are read for each call, never saved in state.
export async function withImages(transcript, task, agent, store) {
  const names = Array.isArray(task.input?.image_files) ? task.input.image_files.slice(0, 4) : [];
  if (!names.length || !store.readAgentImage) return transcript;
  const images = await Promise.all(names.map((n) => store.readAgentImage(agent.id, String(n))));
  return transcript.map((e, i) => (i === 0 && e.role === "user" ? { ...e, images } : e));
}

function guard(task) {
  return { onlyIfStatus: ["running"], ...(task.runner_id ? { onlyIfRunner: task.runner_id } : {}) };
}

async function safely(what, fn) {
  try { return await fn(); } catch (err) { console.warn(`[${what}]`, err.message); return null; }
}

// external: "send" (deliver the reply to the external channel), "rejected" /
// "blocked" (reply kept internal, with a notice), or undefined (internal only).
async function finish(task, agent, deps, { status, output, error, result, external, txnId, note }) {
  const { store } = deps;
  const current = store.getTask ? await store.getTask(task.id).catch(() => null) : null;
  const transcript = current?.state?.transcript || [];
  if (isEstimate(task)) {
    if (status === "failed" && (current?.state?.final || estimateTaskFinished(task, transcript))) {
      status = "completed";
      error = null;
      output = output ?? current?.state?.final ?? "The estimate was saved before this run ended.";
    } else if (status === "failed" && agent && isEstimateInfraError(error)
      && await deferTask(task, agent, deps, current?.state, `Retrying after a technical interruption: ${error}`, /execution server stopped/i.test(String(error)) ? Infinity : 3)) return; // a run that ends without a result is not repeated for ever
  }
  // The AI cannot know this: the system signs out after the task and records it (activity "dms.signed_out").
  if (output && managedDms(agent) && browserConfig(deps.cfg)) output = output.replace(/^(SIGNED_OUT:)[^\n]*$/m, "$1 by the system after the task");
  const patch = { status, finished_at: new Date().toISOString(), output: output ?? null, error: error ?? null, state: null };
  const log = compactLog(transcript);
  if (result !== undefined || log.length) patch.result = { ...(result !== undefined ? result : current?.result || {}), ...(log.length ? { log } : {}) };
  const updated = await store.updateTask(task.id, patch, guard(task));
  if (!updated) return; // cancelled or taken over meanwhile
  await store.log({ actor_type: "agent", actor_agent: agent?.id || null, action: `task.${status}`, entity_type: "task", entity_id: task.id, summary: clip(error || task.title, 400) });
  if (agent) {
    if (status === "failed" && isProviderLimitError(error)) {
      await store.setAgentStatus(agent.id, "waiting", clip(`Provider limit — retry scheduled: ${error}`, 300));
    } else if (status === "failed" && /returned no result/i.test(String(error || ""))) {
      // Empty CLI with no tools is an infrastructure/config failure, not a reason to block the employee.
      await store.setAgentStatus(agent.id, "idle", clip(error, 300));
    } else {
      await store.setAgentStatus(agent.id, status === "failed" ? "error" : "idle", status === "failed" ? clip(error, 300) : null);
    }
  }
  if (task.conversation_id) {
    if (status === "completed" && agent) {
      const body = clip(output || "(no reply)", 19000);
      const [settings, conv] = await Promise.all([store.getSettings(), store.getConversation(task.conversation_id)]);
      if (agentTurnLimitReached(conv, settings)) {
        await store.log({ actor_type: "runner", actor_agent: agent.id, action: "message.loop_blocked", entity_type: "conversation", entity_id: task.conversation_id, summary: `${agent.name}: reply held back after ${conv.agent_turns_without_human} agent turns without a human` });
        await safely("system notice", () => store.postMessage({ conversation_id: task.conversation_id, sender_type: "system", sender_label: "AI OS", body: `${agent.name}'s reply was held back: too many agent messages in a row without a human. Post a message to continue. The reply is on task ${task.id}.`, task_id: task.id }));
      } else {
        const posted = await store.postAgentMessage({ conversation_id: task.conversation_id, agent_id: agent.id, label: agent.name, body, task_id: task.id, client_txn_id: txnId || `task:${task.id}:final` });
        if (posted?.refused) {
          await store.log({ actor_type: "runner", actor_agent: agent.id, action: "message.refused", entity_type: "conversation", entity_id: task.conversation_id, summary: clip(posted.refused, 300) });
        } else if (external === "send" && !posted?.duplicate && deps.onChannelReply) {
          await deps.onChannelReply(task, body, { agent, checked: true }).catch((e) => console.warn("[channel reply]", e.message));
        }
      }
      if (external === "rejected" || external === "blocked") {
        await safely("system notice", () => store.postMessage({ conversation_id: task.conversation_id, sender_type: "system", sender_label: "AI OS", body: clip(`${agent.name}'s reply was not sent to the external channel: ${note || external}.`, 2000), task_id: task.id }));
      }
    } else {
      const body = status === "completed" ? output || "(no reply)" : `⚠️ ${agent?.name || "Agent"} could not finish "${task.title}": ${error}`;
      await safely("system notice", () => store.postMessage({ conversation_id: task.conversation_id, sender_type: "system", sender_agent_id: agent?.id || null, sender_label: "AI OS", body: clip(body, 19000), task_id: task.id }));
    }
  }
  if (task.parent_task_id) await store.updateTask(task.parent_task_id, { status: "queued" }, { onlyIfStatus: ["waiting"] });
  if (task.workflow_run_id && deps.onWorkflowStep) await deps.onWorkflowStep(task.workflow_run_id);
}

// Something outside the task is in the way (the DMS login is in use, a technical break): the task goes back to the
// queue with all its progress and goes on by itself, each time a little later. After about 5 hours a person is asked.
async function deferTask(task, agent, deps, state, reason, most = Infinity) {
  const times = Number(state?.deferrals) || 0;
  const delay = deferMs(times);
  if (delay == null || times >= most) return false;
  const next = { ...(state || {}), deferrals: times + 1, elapsed_ms: 0 };
  // A new start gets its full number of turns and reminders again.
  if (next.transcript) { next.turns = 0; delete next.estimate_finish_nudges; delete next.step_limits; }
  const ok = await deps.store.updateTask(task.id, {
    status: "queued", runner_id: null, finished_at: null, state: next, error: clip(reason, 480),
    attempts: Math.max(0, (task.attempts || 1) - 1), not_before: new Date(Date.now() + delay).toISOString(),
  }, guard(task));
  if (ok) {
    await deps.store.setAgentStatus(agent.id, "idle", clip(`Goes on by itself: ${reason}`, 300));
    await deps.store.log({ actor_type: "runner", actor_agent: agent.id, action: "task.deferred", entity_type: "task", entity_id: task.id, summary: clip(`Goes on in ${Math.round(delay / 60_000)} minutes (${times + 1}): ${reason}`, 480) });
  }
  return true;
}

// Returns a running task to the queue with its progress, without spending an attempt.
async function yieldTask(task, agent, deps, state) {
  const ok = await deps.store.updateTask(task.id, { status: "queued", state, runner_id: null, attempts: Math.max(0, (task.attempts || 1) - 1) }, guard(task));
  if (ok) await deps.store.setAgentStatus(agent.id, "working", `Continuing: ${clip(task.title, 180)}`);
}

async function pause(task, agent, deps, state, status) {
  const { store } = deps;
  const ok = await store.updateTask(task.id, { status, state, attempts: 0, runner_id: null, wait_for_children: status === "waiting" }, guard(task));
  if (!ok) return;
  await store.setAgentStatus(agent.id, "waiting", status === "awaiting_approval" ? "Waiting for approval" : "Waiting for delegated work");
  if (status === "waiting") {
    // A child may have finished before this pause landed (its wake-up found the
    // parent still running). Re-check now so the parent is not stranded.
    const waits = Object.values(state.batch?.waits || {});
    const children = new Map((await store.childTasks(task.id)).map((t) => [t.id, t]));
    if (waits.length && waits.every((id) => !children.has(id) || TERMINAL.has(children.get(id).status))) {
      await store.updateTask(task.id, { status: "queued" }, { onlyIfStatus: ["waiting"] });
    }
  }
}

// Model-supplied call ids must be unique within a turn: approvals and results
// are keyed by them. Duplicates (or missing ids) are renamed.
export function uniqueCallIds(calls) {
  const seen = new Set();
  let changed = false;
  const out = calls.map((c, i) => {
    let id = c.id ? String(c.id) : "";
    if (!id || seen.has(id)) { id = `${id || "call"}_${i}_dup`; changed = true; }
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    return id === c.id ? c : { ...c, id };
  });
  return { calls: out, changed };
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

async function outboundVerdict(tool, input, ctx) {
  if (!tool.outbound) return null;
  const { text, channel } = tool.outbound(input || {});
  const verdict = await checkOutbound(text, { settings: ctx.settings, env: ctx.env, fetchImpl: ctx.fetchImpl, store: ctx.store, agent: ctx.agent, task: ctx.task, channel });
  return verdict.allowed ? null : { content: blockedMessage(verdict.reasons), is_error: true };
}

// Operations that change something outside the agent's own notes.
const READ_ONLY_BLOCKED_OPS = new Set(["crm_write", "db_write", "external_send", "github_write", "delegate"]);
export const isReadOnlyTask = (task) => task?.input?.read_only === true || task?.input?.read_only === "true";

// Executes the model's tool calls. Returns a batch: results keyed by call id,
// approvals that must be decided, and delegated tasks to wait for.
async function processCalls(calls, ctx) {
  const { agent, task, toolMap, store, settings } = ctx;
  const batch = { calls, results: {}, approvals: {}, waits: {} };
  const approvalRows = [];
  for (const call of calls) {
    const tool = toolMap.get(call.name);
    if (!tool) { batch.results[call.id] = { content: `Unknown tool "${call.name}".`, is_error: true }; continue; }
    if (call.input?.__invalid_json !== undefined) { batch.results[call.id] = { content: "Tool input was not valid JSON.", is_error: true }; continue; }
    // The same checks for every provider: a list sent as text is read as a list, a wrong type is told before anything runs.
    const shaped = shapeInput(tool.input_schema, call.input);
    if (shaped.problem) {
      batch.results[call.id] = { content: shaped.problem, is_error: true };
      await store.log({ actor_type: "agent", actor_agent: agent.id, action: "tool.called", entity_type: "task", entity_id: task.id, summary: clip(`${call.name}: input not understood`, 480), detail: { tool: call.name, error: true, message: clip(shaped.problem, 300) } });
      continue;
    }
    call.input = shaped.input;
    let approval = !!tool.alwaysApprove;
    if (tool.operation) {
      const verdict = checkOperation(agent, tool.operation);
      if (!verdict.allowed) { batch.results[call.id] = { content: verdict.reason, is_error: true }; continue; }
      approval = approval || verdict.approval;
    }
    if (tool.validate) {
      // Tool-level checks (e.g. the CRM action allow-list) run before anyone is asked.
      const invalid = await tool.validate(call.input || {});
      if (invalid) { batch.results[call.id] = { content: invalid, is_error: true }; continue; }
    }
    // Tool-specific approvals decided per call (e.g. clicking "Create Opportunity").
    if (!approval && tool.needsApproval) {
      try { approval = !!(await tool.needsApproval(call.input || {})); } catch { approval = true; }
    }
    // A read-only task (e.g. a watcher's pre-check, an audit) never changes
    // anything: whatever would need a person's approval, or writes, is refused
    // outright instead of being proposed.
    if (isReadOnlyTask(task) && (approval || READ_ONLY_BLOCKED_OPS.has(tool.operation))) {
      const what = clip(tool.summarize ? tool.summarize(call.input || {}) : activityLine(tool, call), 300);
      batch.results[call.id] = { content: `This is a read-only task, so this was not done: ${what}${tool.readOnlyHint ? `\n${tool.readOnlyHint}` : ""}\nOnly look things up; report what a person should approve in a separate, supervised task.`, is_error: true };
      await store.log({ actor_type: "agent", actor_agent: agent.id, action: "tool.refused_read_only", entity_type: "task", entity_id: task.id, summary: clip(`${call.name}: ${what}`, 480) });
      continue;
    }
    // A booking-scoped authorisation (a person approved this one booking, or
    // turned its Automatic booking on) covers the predefined workflow's steps
    // for that booking only. Never mandatory approvals; the tool decides what
    // is inside the workflow and the database holds the authorisation.
    if (approval && tool.authorize && !(settings.mandatory_approvals || []).includes(tool.operation)) {
      let auth = null;
      try { auth = await tool.authorize(call.input || {}); } catch { auth = null; }
      if (auth) {
        await store.log({ actor_type: "agent", actor_agent: agent.id, action: "approval.covered", entity_type: "task", entity_id: task.id,
          summary: clip(`${activityLine(tool, call)} (covered by the ${auth.source === "auto" ? "automatic-booking" : "booking"} authorisation for ${auth.subject})`, 480) });
        await runTool(tool, call, batch, ctx, { authorization: auth });
        continue;
      }
    }
    if (approval) {
      // Do not ask a human to approve something the guardrail would block.
      const blocked = await outboundVerdict(tool, call.input, ctx);
      if (blocked) { batch.results[call.id] = blocked; continue; }
      approvalRows.push({
        call,
        row: {
          task_id: task.id, agent_id: agent.id, kind: "tool_call", action: tool.operation || call.name,
          summary: clip(tool.summarize ? tool.summarize(call.input || {}) : `${call.name} ${JSON.stringify(call.input || {})}`, 3900),
          payload: { tool: call.name, input: call.input || {}, call_id: call.id, ...(tool.approvalPayload ? tool.approvalPayload(call.input || {}) : {}) },
          expires_at: new Date(Date.now() + (settings.approval_expiry_hours ?? 48) * 3600_000).toISOString(),
        },
      });
      continue;
    }
    await runTool(tool, call, batch, ctx);
  }
  if (approvalRows.length) {
    const rows = await store.createApprovals(approvalRows.map((a) => a.row));
    rows.forEach((r, i) => { batch.approvals[approvalRows[i].call.id] = r.id; });
    await store.log({ actor_type: "agent", actor_agent: agent.id, action: "approval.requested", entity_type: "task", entity_id: task.id, summary: rows.map((r) => r.summary).join("; ").slice(0, 500) });
  }
  return batch;
}

// One readable line per tool call for the activity log ("click link "Opportunities"").
// Tools may define activity(input); otherwise the name and a short input, with
// long free-text fields (messages, evidence, instructions) left out.
const LONG_FIELDS = new Set(["message", "text", "body", "content", "instruction", "evidence", "reason", "html", "markdown"]);
export function activityLine(tool, call) {
  const input = call.input || {};
  if (tool?.activity) {
    try { return clip(`${call.name}: ${tool.activity(input)}`, 480); } catch { /* fall through */ }
  }
  const brief = Object.fromEntries(Object.entries(input).filter(([k]) => !LONG_FIELDS.has(k) && !k.startsWith("__")));
  const json = Object.keys(brief).length ? ` ${JSON.stringify(brief)}` : "";
  return clip(`${call.name}${json}`, 480);
}

async function runTool(tool, call, batch, ctx, extra = {}) {
  ctx.onProgress?.(ctx.task?.id); // the task is doing something (stall detection)
  try {
    const blocked = await outboundVerdict(tool, call.input, ctx);
    if (blocked) batch.results[call.id] = blocked;
    else {
      const out = await tool.execute(call.input || {}, extra);
      batch.results[call.id] = { content: textLimit(ctx.agent)(out.content ?? "", 30000), is_error: !!out.is_error };
      if (out.wait) batch.waits[call.id] = out.wait;
      if (out.final && !out.is_error && ctx.state) ctx.state.final = clip(String(out.content || "Done."), 2000);
      if (out.later) ctx.later = String(out.later);
      // Pictures go to the model that asked for them (a live CLI turn), never into the saved transcript.
      if (out.images?.length) ctx.images?.set(call.id, out.images);
    }
  } catch (err) {
    batch.results[call.id] = { content: `Tool error: ${err.message}`, is_error: true };
  }
  const res = batch.results[call.id] || {};
  await ctx.store.log({
    actor_type: "agent", actor_agent: ctx.agent.id, action: "tool.called", entity_type: "task", entity_id: ctx.task.id,
    summary: activityLine(tool, call),
    detail: { tool: call.name, error: !!res.is_error, ...(res.is_error ? { message: clip(String(res.content || ""), 300) } : {}) },
  });
}

// Resolves a paused batch. Returns "approval" | "waiting" | "ready".
// An approved call is marked as started (and persisted) before it runs and
// its result is persisted right after, so a crash or retry never runs it twice.
async function resolveBatch(batch, ctx) {
  const { store } = ctx;
  const pendingApprovals = Object.entries(batch.approvals || {});
  if (pendingApprovals.length) {
    const approvals = new Map((await store.approvalsForTask(ctx.task.id)).map((a) => [a.id, a]));
    for (const [callId, approvalId] of pendingApprovals) {
      const a = approvals.get(approvalId);
      if (a?.status === "pending") continue;
      delete batch.approvals[callId];
      const call = batch.calls.find((c) => c.id === callId);
      const tool = call && ctx.toolMap.get(call.name);
      if (!a) {
        batch.results[callId] = { content: "The approval request for this action no longer exists. It was not run.", is_error: true };
      } else if (a.status !== "approved") {
        batch.results[callId] = { content: `A human reviewer ${a.status === "rejected" ? "rejected" : `did not approve (${a.status})`} this action${a.decision_note ? `: ${a.decision_note}` : ""}. Do not retry it; continue without it.`, is_error: true };
      } else if (!call || (a.payload?.tool_name ?? a.payload?.tool) !== call.name || canonical(a.payload?.input ?? {}) !== canonical(call.input || {})) {
        batch.results[callId] = { content: "The approved request does not match this call. It was not run.", is_error: true };
      } else if (!tool) {
        batch.results[callId] = { content: `Tool "${call.name}" is no longer available. It was not run.`, is_error: true };
      } else if (batch.started?.[callId]) {
        batch.results[callId] = { content: "This approved action was started earlier but its outcome was not recorded (the execution server was interrupted). It was NOT run again; check whether it took effect before proposing it again.", is_error: true };
      } else {
        batch.started = { ...(batch.started || {}), [callId]: true };
        batch.approvals[callId] = approvalId; // keep until the result is saved
        await ctx.persist();
        delete batch.approvals[callId];
        await runTool(tool, call, batch, ctx, { approval: a });
      }
      await ctx.persist();
    }
    if (Object.keys(batch.approvals).length) return "approval";
  }
  const waits = Object.entries(batch.waits || {});
  if (waits.length) {
    const children = new Map((await store.childTasks(ctx.task.id)).map((t) => [t.id, t]));
    for (const [callId, childId] of waits) {
      const child = children.get(childId);
      if (child && !TERMINAL.has(child.status)) continue;
      delete batch.waits[callId];
      batch.results[callId] = !child
        ? { content: "The delegated task no longer exists.", is_error: true }
        : child.status === "completed"
          ? { content: textLimit(ctx.agent)(`Result from delegated task "${child.title}":\n${child.output || "(empty)"}`, 30000) }
          : { content: `Delegated task "${child.title}" ${child.status}: ${child.error || ""}`, is_error: true };
    }
    if (Object.keys(batch.waits).length) return "waiting";
  }
  return "ready";
}

// Tool calls a CLI makes during one turn (over the MCP tool bridge). Each runs
// through processCalls, the same checks as API tool calls. A call that needs
// approval or waits on a delegated task is recorded, and the CLI is told to
// end its turn; the harness then pauses the task on that batch.
function liveToolSession(ctx, turn) {
  const batch = { calls: [], results: {}, approvals: {}, waits: {} };
  let n = 0;
  let stopped = null;
  return {
    batch,
    async call(name, input) {
      if (ctx.state?.final) return { content: "This task is finished and saved. Nothing more may be done: end your turn with one short line.", is_error: true };
      if (stopped) return { content: `${stopped} Do not call more tools now: end your turn with one short line saying what you are waiting for.`, is_error: true };
      await ctx.persist(); // still our task? (and records progress for the live log)
      const call = { id: `cli_${turn}_${++n}`, name: String(name), input: input && typeof input === "object" ? input : {} };
      const images = new Map();
      const own = { ...ctx, images, later: null };
      const b = await processCalls([call], own);
      batch.calls.push(call);
      Object.assign(batch.results, b.results);
      Object.assign(batch.approvals, b.approvals);
      Object.assign(batch.waits, b.waits);
      if (b.approvals[call.id]) {
        stopped = "An earlier action is waiting for human approval.";
        return { content: "Sent for human approval: this action has NOT run yet. Do not call more tools. End your turn now with one short line saying what you are waiting for; you will be told the outcome.", is_error: false };
      }
      if (b.waits[call.id]) {
        stopped = "A delegated task is still running.";
        return { content: `${b.results[call.id]?.content || "Delegated."}\nThis task resumes with the delegated result when it is done. Do not call more tools. End your turn now with one short line saying what you are waiting for.`, is_error: false };
      }
      const result = b.results[call.id] || { content: "No result.", is_error: true };
      if (ctx.state?.final) await ctx.persist(); // a crash from here on does not undo that it is saved
      if (own.later && isEstimate(ctx.task)) {
        ctx.later = own.later;
        stopped = "The DMS cannot be used right now. AI OS keeps your work and goes on with this task by itself later.";
        return { ...result, content: `${result.content}\n${stopped} Do not call more tools: end your turn now with one short line.` };
      }
      return images.has(call.id) ? { ...result, images: images.get(call.id) } : result;
    },
  };
}

function batchToEntry(batch, note) {
  return toolResultsEntry(batch.calls.map((c) => ({ id: c.id, name: c.name, ...(batch.results[c.id] || { content: "No result.", is_error: true }) })), note);
}

// An agent with its own browser has one Chromium window, so its tasks must not
// run side by side (two tasks would fight over the same page). Tasks of such an
// agent wait their turn here, in claim order, inside this runner.
const agentLocks = new Map(); // agent id → tail of its queue
const credentialLocks = new Map(); // shared DMS login name → tail of its queue

export { dmsLoginCredential, browserSessionId } from "./dmsBrowser.js";

export async function withCredentialLock(name, fn) {
  const prev = credentialLocks.get(name) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  const mine = prev.then(() => gate);
  credentialLocks.set(name, mine);
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (credentialLocks.get(name) === mine) credentialLocks.delete(name);
  }
}

export async function withAgentLock(agentId, fn) {
  const prev = agentLocks.get(agentId) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  const mine = prev.then(() => gate);
  agentLocks.set(agentId, mine);
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (agentLocks.get(agentId) === mine) agentLocks.delete(agentId);
  }
}
export const hasOwnBrowser = (agent) => (agent?.access?.browser?.allowed_hosts || []).length > 0;

// The DMS login was not free, or the DMS did not let us in: the AI is not started at all.
async function finishDmsLoginWait(task, agent, deps, err) {
  const reason = clip(err.message, 500);
  const jobCard = /^(ev|pv)-jc:/.test(String(task.input?.subject || ""));
  if (jobCard && ["warning", "refused"].includes(err.kind)) {
    return finish(task, agent, deps, {
      status: "completed",
      output: `The DMS did not open; nothing was changed.\n\nRESULT: ${err.kind === "warning" ? "WAITING" : "HOLD"}\nREG:\nCHASSIS:\nSR:\nJC:\nSIGNED_OUT: yes\nREASON: ${reason}`,
      result: { turns: 0, cost_usd: 0 },
    });
  }
  // Back to the queue with its work, a little later each time. After about five hours a person is asked.
  if (err.kind !== "refused" && await deferTask(task, agent, deps, task.state, `Waiting for the DMS login: ${reason}`)) return undefined;
  return finish(task, agent, deps, { status: "failed", error: reason });
}

export async function runTask(task, deps) {
  const agent = await deps.store.getAgent(task.agent_id);
  const runInner = async () => {
    if (!hasOwnBrowser(agent)) return runTaskNow(task, deps, agent);
    return withAgentLock(agent.id, async () => {
      const fresh = await deps.store.getTask(task.id);
      if (fresh && !["running", "queued"].includes(fresh.status)) return undefined;
      return runTaskNow(task, deps, await deps.store.getAgent(task.agent_id));
    });
  };
  const cred = hasOwnBrowser(agent) && browserConfig(deps.cfg) ? dmsLoginCredential(agent) : null;
  if (!cred) {
    try { return await runInner(); } finally { await endInvoiceRun(task.id); }
  }
  try {
    if (managedDms(agent)) {
      return await withDmsLogin({ agent, task, deps }, async () => {
        const fresh = await deps.store.getTask(task.id); // cancelled while it waited for its turn
        if (fresh && !["running", "queued"].includes(fresh.status)) return { clean: true };
        let value;
        try { value = await runInner(); } finally { await endInvoiceRun(task.id); } // still open only when the AI ended without an answer: staff takes over
        return { value, clean: endedCleanly(await deps.store.getTask(task.id)) };
      });
    }
    // Other portals keep their own sign-in; only one employee at a time uses a login.
    return await withCredentialLock(cred, async () => {
      const lease = deps.store.leaseCredential ? await deps.store.leaseCredential(cred, agent.id, task.id).catch((err) => { throw new DmsWait("busy", clip(err.message, 200)); }) : { granted: true };
      if (!lease.granted) throw new DmsWait("busy", `Another AI employee is signed in with "${cred}" right now.`);
      const renew = setInterval(() => { Promise.resolve(deps.store.leaseCredential?.(cred, agent.id, task.id)).catch(() => {}); }, 5 * 60_000);
      renew.unref?.();
      try { return await runInner(); } finally { clearInterval(renew); await deps.store.releaseCredential?.(cred, agent.id).catch(() => {}); }
    });
  } catch (err) {
    if (err instanceof DmsWait) return finishDmsLoginWait(task, agent, deps, err);
    throw err;
  }
}

async function runTaskNow(task, deps, agent) {
  const { store } = deps;
  if (!agent || agent.archived) return finish(task, agent, deps, { status: "failed", error: "Agent is archived or missing." });
  const settings = await store.getSettings();
  const started = Date.now();
  deps.onProgress?.(task.id);
  await store.setAgentStatus(agent.id, "working", clip(task.title, 200));
  let liveAuth = null;
  try {
    // A bodyshop invoice is made by a script. The AI is only started when the DMS says something no rule knows.
    if (invoiceTask(agent, task) && !task.state?.transcript) {
      const r = await (deps.runInvoice || runInvoiceScript)({ agent, cfg: deps.cfg, store, task, onProgress: deps.onProgress });
      if (r.status !== "unknown") return await finish(task, agent, deps, { status: "completed", output: r.output, result: { turns: 0, cost_usd: 0 } });
      await store.log({ actor_type: "agent", actor_agent: agent.id, action: "invoice.new_situation", entity_type: "task", entity_id: task.id, summary: clip(`${r.step}: ${r.messages.join(" / ") || r.message}`, 400) });
      task = { ...task, instruction: r.instruction };
    }
    const executor = selectExecutor(agent, deps, settings);
    if (executor.native) {
      const output = await runNativeProcedure(agent, task, deps);
      return await finish(task, agent, deps, { status: "completed", output });
    }

    const [agentSpend, orgSpend] = await Promise.all([store.agentMonthSpend(agent.id), store.orgMonthSpend()]);
    if (budgetState(agentSpend, agent.monthly_budget_usd).state === "exceeded") {
      return await finish(task, agent, deps, { status: "failed", error: `Monthly budget of $${agent.monthly_budget_usd} reached ($${agentSpend.toFixed(2)} spent).` });
    }
    if (budgetState(orgSpend, settings.org_monthly_budget_usd).state === "exceeded") {
      return await finish(task, agent, deps, { status: "failed", error: "Organisation monthly AI budget reached." });
    }

    const conv = task.conversation_id ? await store.getConversation(task.conversation_id) : null;
    const room = conv?.kind === "room" && conv.room_id && store.getRoom ? await store.getRoom(conv.room_id) : null;
    const [agents, connectors, knowledge] = await Promise.all([store.listAgents(), store.listConnectors(), store.contextKnowledge(agent, ...(isSelfHosted(agent) ? [null] : []))]);
    const channelConnector = conv?.kind === "channel" && isRootInboundChat(task) ? connectors.find((c) => c.id === conv.channel_connector_id) : null;
    const autoReply = !!(channelConnector?.enabled && channelConnector.config?.auto_reply !== false);

    const seq = { n: 0 };
    const nextTxnId = () => `task:${task.id}:${++seq.n}`;
    const tools = await (deps.buildTools || buildToolset)({ agent, task, store, cfg: deps.cfg, settings, connectors, agents, fetchImpl: deps.fetchImpl, lookup: deps.lookup, nextTxnId });
    const toolMap = new Map(tools.map((t) => [t.name, t]));
    // An authorised live booking run (booking-scoped authorisation from the database).
    liveAuth = await liveAuthorization({ agent, store, task })();
    const toolDefs = tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
    const state = task.state?.transcript ? structuredClone(task.state) : { transcript: [userEntry(await initialPrompt(task, agent, store, conv))], turns: 0, spent: 0, ...(task.state?.deferrals ? { deferrals: task.state.deferrals } : {}), ...(task.state?.waiting_since ? { waiting_since: task.state.waiting_since } : {}) };
    seq.n = Number(state.msg_seq) || 0;
    // Interrupted between saving the model's tool calls and their results: the
    // calls are answered as unknown rather than run again.
    const lastEntry = state.transcript.at(-1);
    if (!state.batch && !state.pending_reply && lastEntry?.role === "assistant" && lastEntry.tool_calls?.length) {
      state.transcript.push(toolResultsEntry(lastEntry.tool_calls.map((c) => ({ id: c.id, name: c.name, is_error: true,
        content: "Interrupted: the execution server stopped before this call's result was recorded. It may or may not have run; check before repeating it." }))));
    }
    if (task.state?.transcript && managedDms(agent) && !scriptedDms(agent)) {
      state.transcript.push(userEntry("[AI OS runner] This run was interrupted and continues now in a NEW DMS session. The page you were on is gone and nothing unsaved was kept. Before any New, Save or Submit, search the DMS again and see what already exists; continue from there."));
    }
    const persist = async () => {
      state.msg_seq = seq.n;
      if (!(await store.updateTask(task.id, { state }, guard(task)))) throw new TaskLost();
    };
    const ctx = {
      agent, task, state, toolMap, store, settings, env: deps.cfg?.env || {}, fetchImpl: deps.fetchImpl, persist, onProgress: deps.onProgress,
    };
    const guardReply = (text) => checkOutbound(text, { settings, env: ctx.env, fetchImpl: deps.fetchImpl, store, agent, task, channel: channelConnector?.kind || "external" });

    // The system prompt and tool definitions are fixed for the life of a task,
    // so a resumed task replays its transcript (incl. provider thinking blocks)
    // against the exact prefix it was produced with. What changed meanwhile is
    // told to the model as a note next to the next results.
    const now = deps.now ? deps.now() : new Date();
    let note = null;
    // A task that began before the no-limits policy still has shortened instructions: it gets them whole.
    if (!state.system || (isSelfHosted(agent) && !state.whole)) {
      if (isSelfHosted(agent)) state.whole = true;
      state.system = buildSystemPrompt(agent, settings, knowledge, now, { room });
      state.tools = toolDefs;
      state.today = formatToday(now);
    } else {
      const notes = [];
      const current = new Set(toolDefs.map((t) => t.name));
      const gone = (state.tools || []).map((t) => t.name).filter((n) => !current.has(n));
      if (gone.length) notes.push(`These tools are no longer available and will fail if called: ${gone.join(", ")}.`);
      const today = formatToday(now);
      if (state.today && state.today !== today) { notes.push(`It is now ${today} (Asia/Kolkata).`); state.today = today; }
      if (notes.length) note = `[AI OS runner note] ${notes.join(" ")}`;
    }
    const system = state.system;
    const modelTools = state.tools || toolDefs;

    // A channel reply that waited for approval.
    if (state.pending_reply) {
      const pr = state.pending_reply;
      const a = (await store.approvalsForTask(task.id)).find((x) => x.id === pr.approval_id);
      if (a?.status === "pending") return await pause(task, agent, deps, state, "awaiting_approval");
      if (a?.status === "approved") {
        const verdict = autoReply ? await guardReply(pr.text) : { allowed: true };
        if (!verdict.allowed) return await finish(task, agent, deps, { status: "completed", output: pr.text, external: "blocked", note: `blocked by the outbound guardrail (${verdict.reasons.join("; ")})`, txnId: pr.txn_id, result: { turns: state.turns, cost_usd: Number((state.spent || 0).toFixed(6)) } });
        return await finish(task, agent, deps, { status: "completed", output: pr.text, external: autoReply ? "send" : undefined, txnId: pr.txn_id, result: { turns: state.turns, cost_usd: Number((state.spent || 0).toFixed(6)) } });
      }
      return await finish(task, agent, deps, { status: "completed", output: pr.text, external: "rejected", note: a ? `${a.status} by a reviewer${a.decision_note ? `: ${a.decision_note}` : ""}` : "approval missing", txnId: pr.txn_id, result: { turns: state.turns, cost_usd: Number((state.spent || 0).toFixed(6)) } });
    }

    if (state.batch) {
      const status = await resolveBatch(state.batch, ctx);
      if (status !== "ready") return await pause(task, agent, deps, state, status === "approval" ? "awaiting_approval" : "waiting");
      state.transcript.push(batchToEntry(state.batch, note));
      note = null;
      delete state.batch;
      await persist(); // results are saved before the next model call
    } else if (note) {
      const last = state.transcript.at(-1);
      if (last?.role === "tool" && !last.note) last.note = note;
      else state.transcript.push(userEntry(note));
      note = null;
    }

    const model = resolveModel(agent, settings);
    // Active time is accumulated across runs, so yielding does not reset the timeout.
    const priorMs = Number(state.elapsed_ms) || 0;
    // Our own servers: no turn and no time limit (selfHostedPolicy.js). Every limit below is Infinity for them.
    const local = isSelfHosted(agent);
    const deadline = local ? Infinity : started + agent.timeout_seconds * 1000 - priorMs;
    const maxTurns = local ? Infinity : agent.max_turns;
    const isRead = (name) => toolMap.get(name)?.operation == null || toolMap.get(name)?.operation === "read";
    const elapsed = () => priorMs + (Date.now() - started);
    let spent = agentSpend;
    const doneResult = () => ({ turns: state.turns, cost_usd: Number((state.spent || 0).toFixed(6)) });

    for (;;) {
      if (state.final) return await finish(task, agent, deps, { status: "completed", output: state.final, result: doneResult() });
      if (ctx.later && isEstimate(task)) {
        if (await deferTask(task, agent, deps, { ...state, msg_seq: seq.n }, ctx.later)) return undefined;
        return await finish(task, agent, deps, { status: "failed", error: `The DMS could not be used for several hours: ${ctx.later}` });
      }
      if (state.turns >= maxTurns) return await finish(task, agent, deps, { status: "failed", error: `Stopped after ${agent.max_turns} turns without a final answer.` });
      const remaining = deadline - Date.now();
      if (remaining <= 0) return await finish(task, agent, deps, { status: "failed", error: `Timed out after ${agent.timeout_seconds}s.` });
      // Serverless hosts: hand the task back before the host's time limit.
      const hostLeft = deps.yieldAt ? deps.yieldAt - Date.now() : Infinity;
      if (state.turns > 0 && hostLeft < (deps.cfg?.minTurnMs ?? 45_000)) return await yieldTask(task, agent, deps, { ...state, msg_seq: seq.n, elapsed_ms: elapsed() });

      // CLI engines run their own tool loop: their calls come in during the turn.
      const live = executor.adapter.liveTools ? liveToolSession(ctx, state.turns + 1) : null;
      let res;
      const watch = watchTask(store, task, deps.cfg?.cancelPollMs ?? 3000);
      let turnTranscript = executor.adapter.readsImages ? await withImages(state.transcript, task, agent, store) : state.transcript;
      if (local) turnTranscript = modelView(turnTranscript, state.compact, isRead); // whole, unless the model itself was full
      const turnLimit = Math.max(1000, Math.min(remaining, hostLeft));
      const report = local ? inferenceReporter(task, agent, deps) : null;
      try {
        res = await executor.adapter.complete({
          agent, task, model, system, maxTokens: local ? null : 16000, route: state.route,
          transcript: turnTranscript, session: state.session,
          tools: modelTools, ...(live ? { callTool: live.call } : {}),
          ...(live && liveAuth ? { maxTurns: LIVE_BOOKING_CLI_TURNS } : {}),
          effort: agent.engine_config?.effort || "high",
          ...(local ? { onState: report.state, context: state.context, tokenRatio: state.token_ratio } : {}),
          signal: Number.isFinite(turnLimit) ? AbortSignal.any([watch.signal, AbortSignal.timeout(turnLimit)]) : watch.signal,
        });
      } catch (err) {
        if (watch.signal.aborted) throw new TaskLost();
        // What the broken turn already did stays known: the next one does not start from zero.
        delete state.session;
        const did = live?.batch.calls.length || 0;
        if (did) {
          const b = live.batch;
          const waiting = Object.keys(b.approvals).length ? "awaiting_approval" : Object.keys(b.waits).length ? "waiting" : null;
          state.transcript.push({ role: "assistant", text: "", tool_calls: b.calls });
          state.elapsed_ms = elapsed();
          if (waiting) { state.batch = b; state.msg_seq = seq.n; return await pause(task, agent, deps, state, waiting); }
          state.transcript.push(batchToEntry(b));
          await persist();
          if (state.final) continue;
        }
        // The provider's own step limit is no reason to give up work that moves on.
        if (err?.stepLimit && !liveAuth && did && (state.step_limits || 0) < 6) {
          state.step_limits = (state.step_limits || 0) + 1;
          state.turns += 1;
          state.transcript.push(userEntry("[AI OS runner] Go on where you stopped. What you already looked up is above; do not repeat it."));
          await persist();
          continue;
        }
        // Cut off by the host budget rather than the task timeout: resume later.
        if (hostLeft < remaining && deps.yieldAt && Date.now() >= deps.yieldAt - 1000) return await yieldTask(task, agent, deps, { ...state, msg_seq: seq.n, elapsed_ms: elapsed() });
        if (local && err?.code) {
          await store.log({ actor_type: "runner", actor_agent: agent.id, action: "inference.interrupted", entity_type: "task", entity_id: task.id, summary: clip(err.message, 480), detail: { code: err.code, kind: err.kind, turn: state.turns + 1 } });
          const again = async () => { state.elapsed_ms = elapsed(); await persist(); };
          // The model itself is full: everything stays saved, it is sent less of the old pages.
          if (err.code === "too_long" || err.code === "thought_too_long") {
            const next = nextCompaction(state.transcript, state.compact, isRead);
            if (next) {
              state.compact = next;
              await store.log({ actor_type: "runner", actor_agent: agent.id, action: "context.compacted", entity_type: "task", entity_id: task.id, summary: "The model was full: older page views are now sent in short form, and marked as such. The task goes on from where it was.", detail: next });
              await again();
              continue;
            }
          }
          // The gateway ended the answer (its own limit), or the model repeated itself: the same step is tried again.
          // The third time in a row at the same step is a real fault, and the task says which.
          if ((err.code === "server_timeout" || err.code === "model_loop") && (state.broken_answers || 0) < 2) {
            state.broken_answers = (state.broken_answers || 0) + 1;
            if (err.code === "model_loop") state.transcript.push(userEntry("[AI OS runner] Your last answer repeated itself without end and was stopped; none of it was used. Answer again, shortly: make the next tool call, or give the final answer."));
            await again();
            continue;
          }
        }
        throw err;
      } finally {
        watch.stop();
        await report?.end();
      }
      if (local) {
        if (res.context) state.context = Math.max(state.context || 0, res.context);
        if (res.tokenRatio) state.token_ratio = res.tokenRatio;
        delete state.broken_answers; delete state.waiting_since;
      }
      state.turns += 1;
      if (res.route) state.route = res.route; // stays where it started: no change of model mid-task
      deps.onProgress?.(task.id);
      const priced = res.usage?.cost_usd != null ? { cost: res.usage.cost_usd, priced: true } : priceUsage(model, res.model, res.usage);
      if (!priced.priced && !state.unpriced_logged) {
        state.unpriced_logged = true;
        await store.log({ actor_type: "runner", actor_agent: agent.id, action: "usage.unpriced", entity_type: "task", entity_id: task.id, summary: clip(`No price for model ${res.model || model}; charged at the highest known rate`, 300) });
      }
      spent += priced.cost;
      state.spent = (state.spent || 0) + priced.cost;
      await store.recordUsage({
        agent_id: agent.id, task_id: task.id, provider_account_id: res.provider_account_id || null, provider: res.provider || (agent.execution_environment === "switch" ? `Switch/${agent.provider}` : agent.provider), model: res.model || model,
        input_tokens: res.usage?.input_tokens || 0, output_tokens: res.usage?.output_tokens || 0, cache_read_tokens: res.usage?.cache_read_tokens || 0, cost_usd: priced.cost, ...(res.metrics || {}),
      });
      if (live?.batch.calls.length) {
        const b = live.batch;
        const waiting = Object.keys(b.approvals).length ? "awaiting_approval" : Object.keys(b.waits).length ? "waiting" : null;
        state.transcript.push({ role: "assistant", text: waiting ? res.text || "" : "", tool_calls: b.calls });
        if (waiting) {
          // Resume exactly like a paused API turn: resolveBatch decides, then
          // the next CLI turn sees the results in its transcript.
          state.batch = b;
          if (res.session) state.session = { ...res.session, upto: state.transcript.length };
          else delete state.session;
          state.elapsed_ms = elapsed();
          state.msg_seq = seq.n;
          return await pause(task, agent, deps, state, waiting);
        }
        state.transcript.push(batchToEntry(b));
      }
      const ids = uniqueCallIds(res.toolCalls || []);
      const toolCalls = ids.calls;
      const raw = ids.changed ? undefined : res.raw; // renamed ids: replay from the neutral form
      state.transcript.push({ role: "assistant", text: res.text, tool_calls: toolCalls, ...(raw ? { raw } : {}) });
      const moved = !!live?.batch.calls.some((c) => !live.batch.results[c.id]?.is_error);
      if (res.session) state.session = { ...res.session, upto: state.transcript.length };
      else delete state.session;
      if (state.final || (ctx.later && isEstimate(task))) { state.elapsed_ms = elapsed(); await persist(); continue; }

      if (!toolCalls.length) {
        if (res.stop === "max_tokens" && !res.text) return await finish(task, agent, deps, { status: "failed", error: "The model ran out of output tokens." });
        const schema = agent.engine_config?.response_schema;
        const text = String(res.text || "").trim();
        if (!text) {
          const usedTools = transcriptUsedTools(state.transcript);
          if (!usedTools) return await finish(task, agent, deps, { status: "failed", error: "The model returned an empty response." });
          const nudges = state.empty_reply_nudges || 0;
          if (usedTools && nudges < EMPTY_REPLY_NUDGES && state.turns < maxTurns) {
            state.empty_reply_nudges = nudges + 1;
            state.transcript.push(userEntry(schema
              ? "[AI OS runner] Your last message was empty. Use the tool results and reply only with JSON in the required format."
              : "[AI OS runner] Your last message was empty. Summarise what you learned from the tools and give the final answer required by the task instruction."));
            state.elapsed_ms = elapsed();
            await persist();
            continue;
          }
          if (usedTools) return await finish(task, agent, deps, { status: "failed", error: "The model stopped without a final answer after using tools." });
        }
        if (schema && text && answerProblem(schema, text)) {
          const nudges = state.schema_retries || 0;
          if (nudges < 1 && state.turns < maxTurns) {
            state.schema_retries = nudges + 1;
            state.transcript.push(userEntry(`[AI OS runner] ${answerProblem(schema, text)} Give your final answer again, only as JSON in the required format.`));
            state.elapsed_ms = elapsed();
            await persist();
            continue;
          }
          return await finish(task, agent, deps, { status: "failed", error: `The model did not answer in the required format: ${answerProblem(schema, text)}` });
        }
        const jobCard = task.input?.reception_entry_id && /^ev-jc:|^pv-jc:/.test(String(task.input?.subject || ""));
        if (!schema && jobCard && text && !/^RESULT:/m.test(text) && state.turns < maxTurns) {
          const nudges = moved ? 0 : state.job_card_footer_nudges || 0; // reminders count only while nothing moves
          if (nudges < 2) {
            state.job_card_footer_nudges = nudges + 1;
            state.transcript.push(userEntry("[AI OS runner] This job-card task is not finished. Go on from what is above: use the DMS browser tools now and complete the flow, never repeat a New button that was clicked, then end with the RESULT:/REG:/CHASSIS:/SR:/JC:/SIGNED_OUT: footer from your instruction. Do not stop at planning."));
            state.elapsed_ms = elapsed();
            await persist();
            continue;
          }
        }
        if (!schema && !estimateTaskFinished(task, state.transcript) && state.turns < maxTurns) {
          const nudges = moved ? 0 : state.estimate_finish_nudges || 0; // reminders count only while nothing moves
          if (nudges < 3) {
            state.estimate_finish_nudges = nudges + 1;
            const used = estimateToolNames(state.transcript);
            const hint = !used.size
              ? "Call read_estimate_car, then see_estimate_pictures for every photo and the full video, then the part and labour look-up tools, then save_estimate_draft once or estimate_needs_staff. Do not stop at planning or narration."
              : "You have not called save_estimate_draft or estimate_needs_staff yet. What you looked up is above: do not repeat it. Finish the estimate and call one of those tools now.";
            state.transcript.push(userEntry(`[AI OS runner] This estimate task is not finished. ${hint}`));
            state.elapsed_ms = elapsed();
            await persist();
            continue;
          }
          return await finish(task, agent, deps, { status: "failed", error: "The estimate ended without save_estimate_draft or estimate_needs_staff after several reminders." });
        }
        const output = text || "(no reply)";
        if (!autoReply) return await finish(task, agent, deps, { status: "completed", output, result: doneResult(), txnId: `task:${task.id}:${seq.n + 1}` });
        // Reply to an external channel: guardrail, then approval if required.
        const verdict = await guardReply(output);
        if (!verdict.allowed) {
          state.guardrail_retries = (state.guardrail_retries || 0) + 1;
          if (state.guardrail_retries > MAX_GUARDRAIL_RETRIES) {
            return await finish(task, agent, deps, { status: "completed", output, result: doneResult(), external: "blocked", note: `blocked by the outbound guardrail (${verdict.reasons.join("; ")})`, txnId: `task:${task.id}:${seq.n + 1}` });
          }
          state.transcript.push(userEntry(`[AI OS runner] Your reply was not sent. ${blockedMessage(verdict.reasons)} Write a new reply for the customer.`));
          state.elapsed_ms = elapsed();
          await persist();
          continue;
        }
        const txnId = `task:${task.id}:${seq.n + 1}`;
        if (needsApproval(agent, "external_send")) {
          const [row] = await store.createApprovals([{
            task_id: task.id, agent_id: agent.id, kind: "tool_call", action: "external_send",
            summary: clip(`Reply on ${channelConnector.name || channelConnector.kind} to ${conv.external_ref || conv.title}: "${output}"`, 3900),
            payload: { tool: "channel_reply", input: { text: output, conversation_id: conv.id, connector: channelConnector.key } },
            expires_at: new Date(Date.now() + (settings.approval_expiry_hours ?? 48) * 3600_000).toISOString(),
          }]);
          await store.log({ actor_type: "agent", actor_agent: agent.id, action: "approval.requested", entity_type: "task", entity_id: task.id, summary: clip(row.summary, 500) });
          state.pending_reply = { text: output, approval_id: row.id, txn_id: txnId };
          state.elapsed_ms = elapsed();
          state.msg_seq = seq.n;
          return await pause(task, agent, deps, state, "awaiting_approval");
        }
        return await finish(task, agent, deps, { status: "completed", output, result: doneResult(), external: "send", txnId });
      }
      if (budgetState(spent, agent.monthly_budget_usd).state === "exceeded") {
        return await finish(task, agent, deps, { status: "failed", error: `Monthly budget of $${agent.monthly_budget_usd} reached during this task.` });
      }

      // Stop before running tools if the task is no longer ours.
      state.elapsed_ms = elapsed();
      await persist();
      const held = local ? heldBrowserCalls(toolCalls) : new Set();
      const batch = await processCalls(toolCalls.filter((c) => !held.has(c.id)), ctx);
      if (held.size) {
        batch.calls = toolCalls;
        for (const id of held) batch.results[id] = { content: HELD_TEXT, is_error: true };
      }
      if (Object.keys(batch.approvals).length || Object.keys(batch.waits).length) {
        state.batch = batch;
        state.elapsed_ms = elapsed();
        state.msg_seq = seq.n;
        return await pause(task, agent, deps, state, Object.keys(batch.approvals).length ? "awaiting_approval" : "waiting");
      }
      // Going round in circles is what ends a task on our own servers, not a number of turns.
      let stuck = null;
      let hint;
      if (local) {
        for (const c of toolCalls) {
          if (held.has(c.id)) continue;
          const step = noteStep(state, c, batch.results[c.id]);
          if (step.moved) for (const k of ["empty_reply_nudges", "schema_retries", "job_card_footer_nudges", "estimate_finish_nudges"]) delete state[k];
          if (step.warn) hint = stuckNote(step.repeats, c);
          if (step.stop) stuck = { call: c, repeats: step.repeats };
        }
        if (hint) await store.log({ actor_type: "runner", actor_agent: agent.id, action: "task.no_progress", entity_type: "task", entity_id: task.id, summary: clip(hint.replace("[AI OS runner] ", ""), 480) });
      }
      state.transcript.push(batchToEntry(batch, hint));
      if (stuck && !state.final) {
        return await finish(task, agent, deps, { status: "failed", error: clip(`Stopped: the employee went round in circles. Its last ${stuck.repeats} steps gave nothing new, also after it was told ${Math.floor(stuck.repeats / 6) - 1} times (last step: ${stuck.call.name} ${JSON.stringify(stuck.call.input || {})}). Everything before that is recorded; check the DMS before you start the task again.`, 1000) });
      }
      state.elapsed_ms = elapsed();
      // Persist progress so a crash resumes from here instead of re-running tools.
      await persist();
    }
  } catch (err) {
    if (err instanceof TaskLost) {
      await store.log({ actor_type: "runner", actor_agent: agent.id, action: "task.abandoned", entity_type: "task", entity_id: task.id, summary: "Stopped: the task was cancelled or taken over by another runner" });
      return;
    }
    if (err?.stepLimit && liveAuth) {
      // The CLI ran out of tool steps. If the booking had already passed its
      // final check and written its result back in THIS run, only the closing
      // summary is missing: the booking is complete, not failed.
      const done = await completedBooking(store, agent.id, task.id, liveAuth.subject);
      if (done) {
        return finish(task, agent, deps, { status: "completed", output: clip(`Booking completed for ${liveAuth.subject}${liveAuth.rowKey ? ` (row ${liveAuth.rowKey})` : ""}: ${done.summary}. `
          + "The run reached its tool-step limit after the CRM write-back, before writing its own summary; every booking step was already recorded and the final check had passed. Do not run this booking again.", 4000) });
      }
      return finish(task, agent, deps, { status: "failed", error: clip(`${err.message}. The booking run stopped at its tool-step limit before it finished. Do not start it again blindly: its recorded progress shows which steps already happened.`, 1000) });
    }
    // Its self-hosted server is off or busy: keep the progress and look again in
    // a minute, for as long as the employee allows (24 hours unless set).
    if (err?.waitForServer) {
      // Counted from when the server went away, not from the start of the task. No limit unless the employee has its own.
      const hours = Number(agent.engine_config?.max_wait_hours) || Infinity;
      const saved = (await store.getTask?.(task.id).catch(() => null))?.state || task.state;
      const since = saved?.waiting_since || Date.now();
      if (Date.now() - since < hours * 3600_000) {
        const ok = await store.updateTask(task.id, { state: { ...(saved || {}), waiting_since: since }, status: "queued", runner_id: null, error: clip(err.message, 500), attempts: Math.max(0, (task.attempts || 1) - 1), not_before: new Date(Date.now() + 60_000).toISOString() }, guard(task));
        if (ok) await store.setAgentStatus(agent.id, "waiting", clip(`Waiting for the server: ${err.message}`, 300));
        return;
      }
    }
    if (err instanceof ProviderError && err.providerLimit) {
      const hours = Number(agent.engine_config?.max_provider_wait_hours) || 168;
      if (Date.now() - new Date(task.created_at || Date.now()).getTime() < hours * 3_600_000) {
        const delay = providerLimitRetryMs(err.message);
        const ok = await store.updateTask(task.id, {
          status: "queued", runner_id: null, error: clip(err.message, 500),
          attempts: Math.max(0, (task.attempts || 1) - 1),
          not_before: new Date(Date.now() + delay).toISOString(),
        }, guard(task));
        if (ok) await store.setAgentStatus(agent.id, "waiting", clip(`Provider limit — retry scheduled: ${err.message}`, 300));
        return;
      }
    }
    const retryable = err instanceof ProviderError && err.retryable;
    if (retryable && task.attempts < task.max_attempts) {
      const ok = await store.updateTask(task.id, { status: "queued", runner_id: null, error: clip(err.message, 500), not_before: new Date(Date.now() + 30_000 * task.attempts).toISOString() }, guard(task));
      if (ok) await store.setAgentStatus(agent.id, "idle", `Retrying: ${clip(err.message, 200)}`);
      return;
    }
    return finish(task, agent, deps, { status: "failed", error: clip(err.message || String(err), 1000) });
  }
}

/**
 * The booking of `subject` finished in task `taskId`: its final check passed and
 * the result was written back to the CRM, both recorded by that task. Returns a
 * short summary, or null.
 */
export async function completedBooking(store, agentId, taskId, subject) {
  if (!store.bookingProgress || !subject) return null;
  const p = await store.bookingProgress(agentId, subject).catch(() => null);
  const st = p?.steps || {};
  const fc = st.final_check;
  const wb = st.crm_writeback;
  if (p?.status !== "completed" || fc?.ok !== true || fc.task_id !== taskId || wb?.status !== "done" || wb.task_id !== taskId) return null;
  const d = fc.dms || {};
  const parts = [
    d.so_no || Object.values(wb.values || {})[0] ? `Sales Order ${d.so_no || Object.values(wb.values)[0]}` : null,
    d.receipt ? `receipt ${d.receipt}` : null,
    d.payment_mode || d.payment_type || d.payment_total ? [d.payment_mode, d.payment_type, d.payment_total ? `Rs.${d.payment_total}` : null].filter(Boolean).join(", ") : null,
    "final check passed",
    `CRM updated (${Object.entries(wb.values || {}).map(([k, v]) => `${k} = ${v}`).join(", ") || "write-back done"})`,
  ].filter(Boolean);
  return { summary: parts.join("; ") };
}

// Replies to a channel conversation (Slack/Teams/Telegram/WhatsApp) go back
// out. Only the harness calls this, and only for the root inbound chat task.
// The guardrail always runs before delivery (`checked` means the harness has
// just run it on this exact text).
export function channelReplier(store, cfg, { fetchImpl, lookup } = {}) {
  return async (task, body, { agent, checked = false } = {}) => {
    if (!isRootInboundChat(task)) return;
    const conv = await store.getConversation(task.conversation_id);
    if (conv?.kind !== "channel" || !conv.channel_connector_id) return;
    const connector = (await store.listConnectors()).find((c) => c.id === conv.channel_connector_id);
    if (!connector?.enabled || connector.config?.auto_reply === false) return;
    const text = body.slice(0, 4000);
    if (!checked) {
      const verdict = await checkOutbound(text, { settings: await store.getSettings(), env: cfg.env || {}, fetchImpl, store, agent, task, channel: connector.kind });
      if (!verdict.allowed) return;
    }
    try {
      await sendChannelMessage(connector, { to: conv.external_ref, text }, { env: cfg.env || {}, fetchImpl, lookup });
    } catch (err) {
      if (err.code !== "CHANNEL_REMOTE") throw err;
      // This server has no sender for the channel (an agent host running a
      // Switch conversation): queue the already-checked reply for the server
      // that runs the bridge.
      const fresh = (await store.getTask(task.id)) || task;
      await store.updateTask(task.id, { result: { ...(fresh.result || {}), channel_delivery: { status: "pending", connector_id: connector.id, queued_at: new Date().toISOString() } } }, { onlyIfStatus: ["completed"] });
      await store.log({ actor_type: "agent", actor_agent: agent?.id || task.agent_id, action: "channel.queued", entity_type: "conversation", entity_id: conv.id, summary: `Reply queued for delivery via ${connector.name || connector.kind}` });
      return;
    }
    await store.log({ actor_type: "agent", actor_agent: agent?.id || task.agent_id, action: "channel.replied", entity_type: "conversation", entity_id: conv.id, summary: `Reply sent via ${connector.name || connector.kind}` });
  };
}
