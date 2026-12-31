// Builds the tool set an agent may use for one task. Every tool declares the
// operation it performs; the harness enforces grants and approvals per call,
// and runs the outbound guardrail for tools that declare `outbound`.
import crypto from "node:crypto";
import { checkDelegation, checkMessaging } from "../../../src/lib/aiOs/policy.js";
import { clip } from "../adapters/transcript.js";
import { CHANNEL_HOSTS, secretForHost } from "../secrets.js";
import { frameUntrusted } from "../untrusted.js";
import { auditModules, crmAuditToolSchema, crmToolSchema, planCrmAudit, planCrmQuery, runCrmAudit, runCrmQuery } from "./crm.js";
import { CRM_ACTION_TOOL, PROPOSE_TOOL, checkCrmAction, crmActionOutcome } from "../../../src/lib/aiOs/crmActions.js";
import { safeFetch, htmlToText, guardedFetch } from "./net.js";
import { createMcpClient } from "./mcp.js";
import { sendChannelMessage } from "./channels.js";
import { browserTools } from "./browser.js";
import { tmiClaimTask, tmiClaimTool } from "./tmiClaim.js";
import { tmiReadTask, tmiReadTools } from "./tmiRead.js";
import { bodyshopEstimateTools, estimateTask } from "./bodyshopEstimate.js";
import { evEstimateTask, evEstimateTools } from "./evEstimate.js";
import { jobCardDraftTools } from "./jobCardDraft.js";
import { pvEstimateAgent, pvEstimateTools } from "./pvEstimate.js";
import { bodyshopInvoiceTools, invoiceTask } from "./bodyshopInvoice.js";
import { dataScopeTools } from "./dataScope.js";
import { bookingProgressTool } from "./bookingProgress.js";
import { workflowPolicy } from "./liveAuth.js";
import { textLimit } from "../selfHostedPolicy.js";

const CHANNEL_KINDS = new Set(["slack", "teams", "telegram", "whatsapp"]);
const mcpCache = new Map(); // connector id → { at, tools }
const MCP_TTL_MS = 5 * 60_000;

export function toolName(...parts) {
  return parts.join("__").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

// Delegation loop guard: an identical hand-off (same target, same normalised
// instruction) within one task tree is refused while one is still open, or
// once it has happened DELEGATION_REPEAT_LIMIT times in the last hour.
export const DELEGATION_REPEAT_LIMIT = 3;
export function delegationFingerprint(targetId, instruction) {
  const norm = String(instruction || "").toLowerCase().replace(/\s+/g, " ").trim();
  return crypto.createHash("sha256").update(`${targetId}\n${norm}`).digest("hex").slice(0, 32);
}
const OPEN_STATUSES = new Set(["queued", "running", "awaiting_approval", "waiting"]);

// Conversations where agents can talk among themselves; a run of agent posts
// without a human in between is capped by settings.max_agent_turns_without_human.
export function agentTurnLimitReached(conv, settings) {
  if (!conv || conv.kind === "direct") return false;
  const max = Number(settings?.max_agent_turns_without_human ?? 6);
  return Number(conv.agent_turns_without_human || 0) >= max;
}

function resolveAgent(ref, agents, allowedIds) {
  const r = String(ref || "").trim().toLowerCase();
  return agents.find((a) => allowedIds.includes(a.id) && (a.id === ref || a.name.toLowerCase() === r));
}

// propose_crm_action: asks a human to run one allow-listed CRM RPC. Always
// approval-gated; the runner never executes the RPC — the approver runs it from
// the Approvals page under their own login, and the resumed agent receives the
// recorded outcome.
export async function crmActionTool(agent, store) {
  if (!(agent.access?.operations || []).includes("crm_write") || !store.listCrmActions) return null;
  let actions;
  try { actions = await store.listCrmActions(); } catch (err) { console.warn("[crm actions]", err.message); return null; }
  const modules = agent.access?.modules || [];
  const mine = actions.filter((a) => a.enabled !== false && modules.includes(a.module)).sort((a, b) => a.rpc.localeCompare(b.rpc));
  if (!mine.length) return null;
  const argList = (a) => Object.keys(a.args_schema?.properties || {}).map((k) => `${k}${(a.args_schema.required || []).includes(k) ? "" : "?"}`).join(", ");
  return {
    name: PROPOSE_TOOL,
    description: clip(`Propose ONE CRM action for human approval. You never run it yourself: an approver reviews the exact rpc and args and runs it under their own login; when you resume you get their recorded outcome. Give only ids and non-personal values. Available actions:\n${mine.map((a) => `- ${a.rpc}(${argList(a)}) — ${a.description}`).join("\n")}`, 9000),
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        rpc: { type: "string", enum: mine.map((a) => a.rpc) },
        args: { type: "object", description: "Named RPC arguments (p_...)." },
        reason: { type: "string", description: "Evidence and why the action is needed (shown to the approver)." },
      },
      required: ["rpc", "args", "reason"],
    },
    operation: "crm_write",
    alwaysApprove: true,
    validate(input) {
      if (!String(input.reason || "").trim()) return "Give a reason (the evidence) for the proposal.";
      const verdict = checkCrmAction(mine, modules, input.rpc, input.args);
      return verdict.error || null;
    },
    summarize: (i) => `CRM action ${i.rpc}(${clip(JSON.stringify(i.args || {}), 1500)}) — ${clip(String(i.reason || ""), 1500)}`,
    approvalPayload: (i) => ({ tool: CRM_ACTION_TOOL, tool_name: PROPOSE_TOOL, rpc: i.rpc, args: i.args || {}, reason: clip(String(i.reason || ""), 2000) }),
    async execute(_input, { approval } = {}) {
      if (!approval || approval.status !== "approved") return { content: "CRM actions run only after a human approves them.", is_error: true };
      return { content: crmActionOutcome(approval) };
    },
  };
}

export async function buildToolset({ agent, task, store, cfg, settings, connectors, agents, fetchImpl, lookup, mcpFactory = createMcpClient, nextTxnId }) {
  const tools = [];
  const fit = textLimit(agent); // our own servers get every text in full
  const enabled = connectors.filter((c) => c.enabled && (agent.tools || []).includes(c.key));
  // Filing a TMI claim is fixed code: that task gets this one tool and nothing else.
  if (tmiClaimTask(agent, task)) {
    const tool = enabled.some((c) => c.kind === "browser") ? tmiClaimTool({ agent, cfg, store, task }) : null;
    return tool ? [tool] : [];
  }
  // Reading the claim papers of one TMI car: only the reading tools.
  if (tmiReadTask(agent, task)) return tmiReadTools({ agent, store, task });
  // An invoice the script could not finish: the AI may only look and write the missing rule.
  if (invoiceTask(agent, task)) return bodyshopInvoiceTools({ agent, task });
  // A car estimate (EV or PV): these tools besides the employee's own.
  const run = {}; // what the look-ups of this estimate tell the save tool
  if (estimateTask(task)) tools.push(...bodyshopEstimateTools({ store, task, run }));
  // EV: its DMS steps are fixed code, so this task gets the look-ups and no browser of its own.
  if (evEstimateTask(agent, task)) return [...tools, ...evEstimateTools({ agent, cfg, store, task, run })];
  const env = cfg.env || {};
  const secretFor = (c, url, implicitHosts = []) => secretForHost(env, c.secret_env, url, { implicitHosts });
  let txn = 0;
  const txnId = nextTxnId || (() => `task:${task.id}:tool:${++txn}`);
  const rootTaskId = task.input?.root_task_id || task.id;

  tools.push({
    name: "search_knowledge",
    description: "Search the knowledge base and your saved memory (global, your department, and your own notes).",
    input_schema: { type: "object", additionalProperties: false, properties: { query: { type: "string" } }, required: ["query"] },
    operation: null,
    async execute({ query }) {
      const rows = await store.searchKnowledge(agent, String(query).slice(0, 200));
      if (!rows.length) return { content: "No matching knowledge." };
      return { content: fit(rows.map((r) => `## ${r.title} [${r.kind}]\n${r.content}`).join("\n\n"), 30000) }; // room for one long SOP (the GrokBot knowledge transfer is ~16k)
    },
  });

  // Files in the agent's private store (e.g. imported from GrokBot). Offered only when it has some.
  const agentFiles = store.listAgentFiles ? await store.listAgentFiles(agent.id).catch(() => []) : [];
  if (agentFiles.length) {
    tools.push({
      name: "list_files",
      description: "List the files in your private file store (name, size, type).",
      input_schema: { type: "object", additionalProperties: false, properties: {} },
      operation: null,
      async execute() {
        return { content: agentFiles.map((f) => `${f.name} (${f.bytes ?? "?"} bytes${f.mime ? `, ${f.mime}` : ""})`).join("\n") };
      },
    });
    tools.push({
      name: "read_file",
      description: "Read a text file from your private file store by exact name (from list_files). Binary files return only their details.",
      input_schema: { type: "object", additionalProperties: false, properties: { name: { type: "string" } }, required: ["name"] },
      operation: null,
      async execute({ name }) {
        const f = agentFiles.find((x) => x.name === String(name));
        if (!f) return { content: `No file named "${clip(String(name), 100)}". Use list_files.`, is_error: true };
        const r = await store.readAgentFile(agent.id, f.name);
        if (r.text == null) return { content: `${f.name} is a binary file (${r.mime || "unknown type"}, ${r.bytes} bytes) and cannot be shown as text.` };
        return { content: fit(r.text, 30000) };
      },
    });
  }

  if ((agent.access?.operations || []).includes("memory_write")) {
    tools.push({
      name: "remember",
      description: "Save a durable note to your own memory so you can use it in future tasks (facts, preferences, decisions). Do not store passwords or personal contact details.",
      input_schema: { type: "object", additionalProperties: false, properties: { title: { type: "string" }, content: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["title", "content"] },
      operation: "memory_write",
      async execute({ title, content, tags }) {
        const row = await store.addMemory(agent, String(title).slice(0, 200), String(content).slice(0, 8000), (tags || []).slice(0, 10).map(String));
        return { content: `Saved to memory (${row.id}).` };
      },
    });
  }

  const delegateTargets = agents.filter((a) => (agent.can_delegate_to || []).includes(a.id) && !a.archived);
  if (delegateTargets.length && (agent.access?.operations || []).includes("delegate")) {
    tools.push({
      name: "delegate_task",
      description: `Hand a sub-task to another AI employee. Set wait_for_result to true to pause until it finishes and receive its result. Available: ${delegateTargets.map((a) => `${a.name} (${a.department}${a.role ? `, ${a.role}` : ""})`).join("; ")}.`,
      input_schema: {
        type: "object", additionalProperties: false,
        properties: {
          agent: { type: "string", enum: delegateTargets.map((a) => a.name) },
          title: { type: "string" },
          instruction: { type: "string" },
          wait_for_result: { type: "boolean" },
        },
        required: ["agent", "title", "instruction"],
      },
      operation: "delegate",
      async execute(input) {
        const target = resolveAgent(input.agent, agents, agent.can_delegate_to || []);
        if (!target) return { content: `Unknown or disallowed agent "${input.agent}".`, is_error: true };
        const verdict = checkDelegation(agent, target.id, task.depth || 0, settings.max_delegation_depth ?? 3);
        if (!verdict.allowed) return { content: verdict.reason, is_error: true };
        const instruction = String(input.instruction).slice(0, 20000);
        const fp = delegationFingerprint(target.id, instruction);
        const recent = await store.recentDelegations(rootTaskId, fp, new Date(Date.now() - 3600_000).toISOString());
        if (recent.some((t) => OPEN_STATUSES.has(t.status))) {
          return { content: `The same task is already delegated to ${target.name} and still open. Wait for it (task_status) instead of delegating it again.`, is_error: true };
        }
        if (recent.length >= DELEGATION_REPEAT_LIMIT) {
          await store.log({ actor_type: "agent", actor_agent: agent.id, action: "delegation.loop_blocked", entity_type: "task", entity_id: task.id, summary: `${agent.name} → ${target.name}: identical delegation repeated ${recent.length} times in the last hour` });
          return { content: `This exact delegation to ${target.name} already ran ${recent.length} times in the last hour. Do not repeat it; use the earlier results or report the problem.`, is_error: true };
        }
        const child = await store.insertTask({
          title: String(input.title).slice(0, 200), instruction, kind: "delegation",
          agent_id: target.id, parent_task_id: task.id, delegated_by_agent_id: agent.id, depth: (task.depth || 0) + 1,
          priority: task.priority ?? 5, conversation_id: task.conversation_id || null,
          input: { delegated_by: agent.name, root_task_id: rootTaskId, delegation_fp: fp }, created_by: task.created_by || null,
        });
        await store.log({ actor_type: "agent", actor_agent: agent.id, action: "task.delegated", entity_type: "task", entity_id: child.id, summary: `${agent.name} → ${target.name}: ${child.title}` });
        if (input.wait_for_result) return { content: `Delegated to ${target.name} (task ${child.id}). Waiting for the result.`, wait: child.id };
        return { content: `Delegated to ${target.name} as task ${child.id}. Use task_status to check on it.` };
      },
    });
    tools.push({
      name: "task_status",
      description: "Check the status and result of a task you delegated.",
      input_schema: { type: "object", additionalProperties: false, properties: { task_id: { type: "string" } }, required: ["task_id"] },
      operation: null,
      async execute({ task_id }) {
        const t = await store.getTask(task_id);
        if (!t || t.delegated_by_agent_id !== agent.id) return { content: "No such task delegated by you.", is_error: true };
        return { content: fit(JSON.stringify({ status: t.status, output: t.output, error: t.error }), 10000) };
      },
    });
  }

  const messageTargets = agents.filter((a) => (agent.can_message || []).includes(a.id) && !a.archived);
  if (messageTargets.length && (agent.access?.operations || []).includes("message")) {
    tools.push({
      name: "message_agent",
      description: `Send a message to another AI employee; they reply in the same conversation. Available: ${messageTargets.map((a) => a.name).join(", ")}.`,
      input_schema: { type: "object", additionalProperties: false, properties: { agent: { type: "string", enum: messageTargets.map((a) => a.name) }, message: { type: "string" } }, required: ["agent", "message"] },
      operation: "message",
      async execute(input) {
        const target = resolveAgent(input.agent, agents, agent.can_message || []);
        if (!target) return { content: `Unknown or disallowed agent "${input.agent}".`, is_error: true };
        const verdict = checkMessaging(agent, target.id);
        if (!verdict.allowed) return { content: verdict.reason, is_error: true };
        if ((task.depth || 0) + 1 > (settings.max_delegation_depth ?? 3)) return { content: "Conversation hop limit reached; summarise instead.", is_error: true };
        if (task.conversation_id) {
          const conv = await store.getConversation(task.conversation_id);
          if (agentTurnLimitReached(conv, settings)) {
            return { content: "Too many agent messages in this conversation without a human reply. Stop here and summarise for the staff instead.", is_error: true };
          }
          const posted = await store.postAgentMessage({ conversation_id: task.conversation_id, agent_id: agent.id, label: agent.name, body: `@${target.name} ${input.message}`.slice(0, 20000), mentions: [target.id], task_id: task.id, client_txn_id: txnId() });
          if (posted?.refused) return { content: `Message not posted: ${posted.refused}`, is_error: true };
          if (posted?.duplicate) return { content: `Message to ${target.name} was already sent.` };
        }
        await store.insertTask({
          title: `Message from ${agent.name}`.slice(0, 200), instruction: String(input.message).slice(0, 20000), kind: "chat",
          agent_id: target.id, depth: (task.depth || 0) + 1, conversation_id: task.conversation_id || null,
          delegated_by_agent_id: agent.id, input: { from_agent: agent.name }, priority: 6, created_by: task.created_by || null,
        });
        return { content: `Message sent to ${target.name}.` };
      },
    });
  }

  // Scoped data queues (e.g. BookingEV's booking_temp queue). Reads are
  // granted with "read"; write-back is "db_write" and always approval-gated.
  if ((agent.access?.data_scopes || []).length && (agent.access?.operations || []).includes("read")) {
    tools.push(...dataScopeTools({ agent, store, env, task }));
  }

  // Booking recovery: the persistent progress of the one booking an authorised
  // live run works on (only when the agent's workflow enables recovery).
  if (workflowPolicy(agent)?.recovery && task?.input?.live === true && task.input?.supervised === true
    && !(task.input?.read_only === true || task.input?.read_only === "true") && store.bookingProgress) {
    tools.push(bookingProgressTool({ agent, store, task }));
  }

  for (const c of enabled) {
    if (c.kind === "crm" && (agent.access?.modules || []).length) {
      tools.push({
        ...crmToolSchema(agent),
        operation: "read",
        async execute(input) {
          const plan = planCrmQuery(agent, input);
          return { content: await runCrmQuery(store.client, plan, fit) };
        },
      });
      if (auditModules(agent).length) {
        tools.push({
          ...crmAuditToolSchema(agent),
          operation: "read",
          async execute(input) {
            const data = await runCrmAudit(store.client, planCrmAudit(agent, input));
            return { content: fit(JSON.stringify(data), 30000) };
          },
        });
      }
      const proposeTool = await crmActionTool(agent, store);
      if (proposeTool) tools.push(proposeTool);
    } else if (c.kind === "browser" && pvEstimateAgent(agent)) {
      // The PV estimate employee reads the DMS with fixed look-ups; it never gets the general browser.
      tools.push(...pvEstimateTools({ agent, cfg, store, task, run }));
    } else if (c.kind === "browser") {
      // The agent's own persistent Chromium (agent host only), when configured.
      tools.push(...browserTools({ agent, cfg, store, task }));
      tools.push(...jobCardDraftTools({ agent, cfg, store, task }));
      tools.push({
        name: "fetch_url",
        description: "Read a public web page (text only, size-limited). Cannot reach internal or private addresses.",
        input_schema: { type: "object", additionalProperties: false, properties: { url: { type: "string" } }, required: ["url"] },
        operation: "browse",
        async execute({ url }) {
          const page = await safeFetch(url, { fetchImpl, lookup, maxBytes: Number(c.config?.max_bytes) || 200_000 });
          const body = page.contentType.includes("html") ? htmlToText(page.text) : page.text;
          return { content: `URL: ${page.url}\nHTTP ${page.status}${page.truncated ? " (truncated)" : ""}\n\n${frameUntrusted(fit(body, 29000), `the web page ${page.url}`)}` };
        },
      });
    } else if (c.kind === "gmail") {
      tools.push({
        name: "send_email",
        description: "Send an email from the Techwheels address. Requires human approval unless your configuration says otherwise.",
        input_schema: { type: "object", additionalProperties: false, properties: { to: { type: "array", items: { type: "string" } }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] },
        operation: "external_send",
        summarize: (i) => `Email "${i.subject}" to ${(i.to || []).join(", ")}`,
        outbound: (i) => ({ text: `${i.subject || ""}\n${i.body || ""}`, channel: "email" }),
        async execute({ to, subject, body }) {
          const recipients = (to || []).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).slice(0, 20);
          if (!recipients.length) return { content: "No valid recipients.", is_error: true };
          const html = `<div style="white-space:pre-wrap">${String(body).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch])}</div>`;
          const { error } = await store.client.functions.invoke("send-email", { body: { to: recipients, subject: String(subject).slice(0, 200), html, sender: c.config?.sender } });
          if (error) return { content: `Email failed: ${error.message}`, is_error: true };
          return { content: `Email sent to ${recipients.join(", ")}.` };
        },
      });
    } else if (c.kind === "github") {
      const repo = c.config?.repo;
      const gh = async (path, init = {}) => {
        const token = secretFor(c, "https://api.github.com/", CHANNEL_HOSTS.github) || cfg.githubToken;
        if (!token) throw new Error("GitHub token is not configured on the execution server");
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) throw new Error("GitHub connector has no valid repo (owner/name)");
        const res = await (fetchImpl || fetch)(`https://api.github.com/repos/${repo}${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "techwheels-ai-os", ...(init.body ? { "content-type": "application/json" } : {}) } });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`GitHub ${res.status}: ${json.message || "request failed"}`);
        return json;
      };
      tools.push({
        name: "github_list_issues",
        description: `List open issues and pull requests in ${repo}.`,
        input_schema: { type: "object", additionalProperties: false, properties: { state: { type: "string", enum: ["open", "closed", "all"] }, labels: { type: "string" } }, required: [] },
        operation: "read",
        async execute({ state = "open", labels }) {
          const q = new URLSearchParams({ state, per_page: "30", ...(labels ? { labels } : {}) });
          const items = await gh(`/issues?${q}`);
          return { content: fit(JSON.stringify(items.map((i) => ({ number: i.number, title: i.title, state: i.state, pr: !!i.pull_request, labels: i.labels?.map((l) => l.name), url: i.html_url }))), 20000) };
        },
      });
      tools.push({
        name: "github_create_issue",
        description: `Open an issue in ${repo}.`,
        input_schema: { type: "object", additionalProperties: false, properties: { title: { type: "string" }, body: { type: "string" }, labels: { type: "array", items: { type: "string" } } }, required: ["title", "body"] },
        operation: "github_write",
        summarize: (i) => `Open GitHub issue "${i.title}" in ${repo}`,
        async execute({ title, body, labels }) {
          const issue = await gh("/issues", { method: "POST", body: JSON.stringify({ title, body: `${body}\n\n_Opened by AI employee ${agent.name} via Techwheels AI OS._`, labels }) });
          return { content: `Opened ${issue.html_url}` };
        },
      });
    } else if (c.kind === "mcp" && c.endpoint_url) {
      let token;
      try { token = secretFor(c, c.endpoint_url); } catch (err) {
        await store.updateConnector(c.id, { status: "error", status_detail: String(err.message).slice(0, 300), last_checked_at: new Date().toISOString() });
        continue;
      }
      const client = mcpFactory({ url: c.endpoint_url, token, fetchImpl, lookup });
      let list;
      const cached = mcpCache.get(c.id);
      if (cached && Date.now() - cached.at < MCP_TTL_MS) list = cached.tools;
      else {
        try {
          list = await client.listTools();
          mcpCache.set(c.id, { at: Date.now(), tools: list });
          await store.updateConnector(c.id, { status: "ok", status_detail: `${list.length} tools`, last_checked_at: new Date().toISOString() });
        } catch (err) {
          await store.updateConnector(c.id, { status: "error", status_detail: String(err.message).slice(0, 300), last_checked_at: new Date().toISOString() });
          list = [];
        }
      }
      const allow = c.config?.allowed_tools;
      for (const t of list) {
        if (Array.isArray(allow) && allow.length && !allow.includes(t.name)) continue;
        tools.push({
          name: toolName("mcp", c.key, t.name),
          description: `[${c.name}] ${t.description || t.name}`.slice(0, 1000),
          input_schema: t.inputSchema && t.inputSchema.type === "object" ? t.inputSchema : { type: "object", properties: {} },
          operation: c.config?.operation || "read",
          alwaysApprove: (c.config?.approval_tools || []).includes(t.name),
          summarize: (i) => `${c.name}: ${t.name} ${clip(JSON.stringify(i), 300)}`,
          async execute(input) {
            const r = await client.callTool(t.name, input);
            return { content: frameUntrusted(fit(r.text, 29000), `the ${c.name} tool ${t.name}`), is_error: r.isError };
          },
        });
      }
    } else if (c.kind === "webhook" && c.endpoint_url) {
      tools.push({
        name: toolName(c.key),
        description: String(c.config?.description || `Call the ${c.name} integration.`).slice(0, 1000),
        input_schema: c.config?.input_schema?.type === "object" ? c.config.input_schema : { type: "object", properties: { request: { type: "string" } }, required: ["request"] },
        operation: c.config?.operation || "read",
        summarize: (i) => `${c.name}: ${clip(JSON.stringify(i), 300)}`,
        async execute(input) {
          const token = secretFor(c, c.endpoint_url);
          const res = await guardedFetch(c.endpoint_url, { method: "POST", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ input, agent: { id: agent.id, name: agent.name }, task_id: task.id }) }, { fetchImpl, lookup, httpsOnly: true, maxBytes: 1_000_000 });
          const text = await res.text();
          return { content: frameUntrusted(fit(text, 29000), `the ${c.name} integration`), is_error: !res.ok };
        },
      });
    } else if (CHANNEL_KINDS.has(c.kind)) {
      tools.push({
        name: toolName("send", c.key),
        description: `Send a message through ${c.name} (${c.kind}).`,
        input_schema: { type: "object", additionalProperties: false, properties: { to: { type: "string", description: "Channel / chat / phone id; omit for the connector default." }, text: { type: "string" } }, required: ["text"] },
        operation: "external_send",
        summarize: (i) => `${c.name}: send "${clip(i.text, 200)}"${i.to ? ` to ${i.to}` : ""}`,
        outbound: (i) => ({ text: String(i.text ?? ""), channel: c.kind }),
        async execute(input) {
          await sendChannelMessage(c, { to: input.to, text: String(input.text).slice(0, 4000) }, { env, fetchImpl, lookup });
          return { content: `Sent via ${c.name}.` };
        },
      });
    }
  }
  return tools;
}
