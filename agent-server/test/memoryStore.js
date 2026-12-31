// In-memory twin of src/store.js for tests.
import crypto from "node:crypto";
import { RUNTIMES } from "../../src/lib/aiOs/providerCatalog.js";

const RUNTIME_PROVIDER = Object.fromEntries(Object.entries(RUNTIMES).map(([k, r]) => [k, r.crmProvider]));

const OPEN = ["queued", "running", "awaiting_approval", "waiting"];

export function createMemoryStore(seed = {}) {
  const s = {
    settings: {
      id: 1, execution_enabled: true, org_monthly_budget_usd: 500, max_delegation_depth: 3, approval_expiry_hours: 48, default_model: {}, data_policy: "Test policy",
      mandatory_approvals: ["external_send", "crm_write", "github_write"], allowed_engine_hosts: [], max_agent_turns_without_human: 6,
      guardrails: { enabled: true, block_contact_details: true, block_price_commitments: true, max_chars: 4000 },
      ...(seed.settings || {}),
    },
    rooms: seed.rooms || [],
    agents: seed.agents || [],
    connectors: seed.connectors || [],
    conversations: seed.conversations || [],
    participants: seed.participants || [],
    messages: [],
    knowledge: seed.knowledge || [],
    agentFiles: seed.agentFiles || {},
    tasks: seed.tasks || [],
    approvals: [],
    usage: seed.usage || [],
    activity: [],
    events: seed.events || [],
    runners: [],
    schedules: seed.schedules || [],
    workflows: seed.workflows || [],
    runs: seed.runs || [],
    crmActions: seed.crmActions || [],
    hosts: seed.hosts || [],
    accounts: seed.accounts || [],
    ops: seed.ops || [],
    edgeKey: seed.edgeKey || null,
    ledger: seed.ledger || [],
    liveAuthorizations: seed.liveAuthorizations || [],
    progress: seed.progress || [],
    crmRows: seed.crmRows || {},
    notifications: [],
    beats: [],
    leases: seed.leases || {},
  };
  const now = () => new Date().toISOString();
  const id = () => crypto.randomUUID();

  const store = {
    _s: s,
    client: seed.client || null,
    async getSettings() { return s.settings; },
    async getAgent(aid) { return s.agents.find((a) => a.id === aid) || null; },
    async listAgents() { return s.agents.filter((a) => !a.archived); },
    async setAgentStatus(aid, status, detail = null) {
      const a = s.agents.find((x) => x.id === aid);
      if (a && a.status !== "paused") Object.assign(a, { status, status_detail: detail, last_active_at: now() });
    },
    async listConnectors() { return s.connectors; },
    async updateConnector(cid, patch) { Object.assign(s.connectors.find((c) => c.id === cid) || {}, patch); },
    async getConversation(cid) { return s.conversations.find((c) => c.id === cid) || null; },
    async conversationAgents(cid) { return s.participants.filter((p) => p.conversation_id === cid).map((p) => p.agent_id); },
    async recentMessages(cid, limit = 30) { return s.messages.filter((m) => m.conversation_id === cid).slice(-limit); },
    async getRoom(rid) { return s.rooms.find((r) => r.id === rid) || null; },
    async postAgentMessage({ conversation_id, agent_id, label, body, mentions = [], task_id = null, client_txn_id, metadata = {} }) {
      const c = s.conversations.find((x) => x.id === conversation_id);
      if (c && (c.archived || c.frozen_at)) return { refused: "The conversation is frozen or archived." };
      if (client_txn_id && s.messages.some((m) => m.conversation_id === conversation_id && m.sender_agent_id === agent_id && m.client_txn_id === client_txn_id)) return { duplicate: true };
      const m = { id: id(), created_at: now(), conversation_id, sender_type: "agent", sender_agent_id: agent_id, sender_label: label, body, mentions, task_id, client_txn_id, metadata };
      s.messages.push(m);
      if (c) c.agent_turns_without_human = (c.agent_turns_without_human || 0) + 1;
      return { id: m.id, duplicate: false };
    },
    async postMessage(row) { const m = { id: id(), created_at: now(), mentions: [], ...row }; s.messages.push(m); return m; },
    async findOrCreateChannelConversation(connector, ref, title, agentIds) {
      let c = s.conversations.find((x) => x.kind === "channel" && x.channel_connector_id === connector.id && x.external_ref === ref);
      if (!c) { c = { id: id(), kind: "channel", title, channel_connector_id: connector.id, external_ref: ref }; s.conversations.push(c); agentIds.forEach((a) => s.participants.push({ conversation_id: c.id, agent_id: a })); }
      return c;
    },
    async insertExternalMessage(row) {
      const ext = row.metadata?.external_id;
      if (ext != null && s.messages.some((m) => m.conversation_id === row.conversation_id && m.metadata?.external_id === ext)) return { duplicate: true, message: null };
      const m = { id: id(), created_at: now(), mentions: [], sender_type: "external", ...row };
      s.messages.push(m);
      return { duplicate: false, message: m };
    },
    async cancelConversationTasks(cid, aid, reason) {
      const open = s.tasks.filter((t) => t.conversation_id === cid && t.agent_id === aid && OPEN.includes(t.status));
      open.forEach((t) => Object.assign(t, { status: "cancelled", error: reason, runner_id: null, finished_at: now() }));
      return open.map((t) => t.id);
    },
    async getEngineCursor(connectorId, agentId) {
      return (s.engineCursors ||= []).find((c) => c.connector_id === connectorId && c.agent_id === agentId) || null;
    },
    async saveEngineCursor(connectorId, agentId, patch) {
      const list = (s.engineCursors ||= []);
      const row = list.find((c) => c.connector_id === connectorId && c.agent_id === agentId);
      if (row) Object.assign(row, structuredClone(patch), { updated_at: now() });
      else list.push({ connector_id: connectorId, agent_id: agentId, position: {}, ...structuredClone(patch), updated_at: now() });
    },
    async contextKnowledge(agent, limit = 12) {
      return s.knowledge.filter((k) => !k.archived && (k.scope === "global" || (k.scope === "department" && k.department === agent.department) || (k.scope === "agent" && k.agent_id === agent.id))).slice(0, limit);
    },
    async searchKnowledge(agent, query) {
      const words = query.toLowerCase().split(/\s+/);
      return (await store.contextKnowledge(agent, 100)).filter((k) => words.some((w) => `${k.title} ${k.content}`.toLowerCase().includes(w)));
    },
    async addMemory(agent, title, content, tags = []) {
      const row = { id: id(), scope: "agent", agent_id: agent.id, kind: "memory", title, content, tags, source: "agent", archived: false };
      s.knowledge.push(row);
      return { id: row.id };
    },
    // seed.agentFiles: { [agentId]: [{ name, mime, text?, bytes? }] }
    async listAgentFiles(agentId) {
      return (s.agentFiles?.[agentId] || []).map((f) => ({ name: f.name, bytes: f.bytes ?? (f.text || "").length, mime: f.mime || null }));
    },
    async readAgentFile(agentId, name) {
      const f = (s.agentFiles?.[agentId] || []).find((x) => x.name === name);
      if (!f) throw new Error("agent file: not found");
      return { mime: f.mime || "", bytes: f.bytes ?? (f.text || "").length, text: f.text ?? null };
    },
    async getTask(tid) { return s.tasks.find((t) => t.id === tid) || null; },
    async insertTask(row, { ignoreConflict = false } = {}) {
      if (row.workflow_run_id && s.tasks.some((t) => t.workflow_run_id === row.workflow_run_id && t.workflow_step_key === row.workflow_step_key)) {
        if (ignoreConflict) return null;
        throw new Error("duplicate step");
      }
      if (row.kind === "continuous" && s.tasks.some((t) => t.kind === "continuous" && t.agent_id === row.agent_id && OPEN.includes(t.status))) {
        if (ignoreConflict) return null;
        throw new Error("duplicate continuous");
      }
      const t = { id: id(), status: "queued", priority: 5, depth: 0, attempts: 0, max_attempts: 2, input: {}, state: null, created_at: now(), ...row };
      s.tasks.push(t);
      return t;
    },
    async updateTask(tid, patch, { onlyIfStatus, onlyIfRunner } = {}) {
      const t = s.tasks.find((x) => x.id === tid);
      if (!t) return false;
      if (onlyIfStatus && ![].concat(onlyIfStatus).includes(t.status)) return false;
      if (onlyIfRunner && t.runner_id !== onlyIfRunner) return false;
      Object.assign(t, structuredClone(patch));
      return true;
    },
    async pendingChannelDeliveries(cid, limit = 20) {
      return s.tasks.filter((t) => t.status === "completed" && t.result?.channel_delivery?.status === "pending" && t.result.channel_delivery.connector_id === cid).slice(0, limit);
    },
    async childTasks(pid) { return s.tasks.filter((t) => t.parent_task_id === pid); },
    async recentDelegations(root, fp, since) {
      return s.tasks.filter((t) => t.kind === "delegation" && t.input?.root_task_id === root && t.input?.delegation_fp === fp
        && (OPEN.includes(t.status) || new Date(t.created_at) >= new Date(since)));
    },
    async tasksForRun(rid) { return s.tasks.filter((t) => t.workflow_run_id === rid); },
    async openTaskExists(aid, kind) { return s.tasks.some((t) => t.agent_id === aid && t.kind === kind && OPEN.includes(t.status)); },
    async lastTaskAt(aid, kind) { const ts = s.tasks.filter((t) => t.agent_id === aid && t.kind === kind).map((t) => new Date(t.created_at)); return ts.length ? new Date(Math.max(...ts)) : null; },
    async createApprovals(rows) { const out = rows.map((r) => ({ id: id(), status: "pending", requested_at: now(), ...r })); s.approvals.push(...out); return out; },
    async listCrmActions() { return (s.crmActions || []).filter((a) => a.enabled !== false); },
    async approvalsForTask(tid) { return s.approvals.filter((a) => a.task_id === tid); },
    async recordUsage(row) { s.usage.push({ ...row, created_at: now() }); },
    async agentMonthSpend(aid) { return s.usage.filter((u) => u.agent_id === aid).reduce((n, u) => n + Number(u.cost_usd || 0), 0); },
    async accountMonthSpend(acc) { return s.usage.filter((u) => u.provider_account_id === acc).reduce((n, u) => n + Number(u.cost_usd || 0), 0); },
    async orgMonthSpend() { return s.usage.reduce((n, u) => n + Number(u.cost_usd || 0), 0); },
    async txnActive(subject, kind) { return s.ledger.find((r) => r.subject.toLowerCase() === String(subject).toLowerCase() && r.kind === kind && ["started", "done", "unknown"].includes(r.status)) || null; },
    async txnStart(row) {
      if (await store.txnActive(row.subject, row.kind)) return null;
      const r = { id: id(), ...row, status: "started", detail: row.detail || {} }; s.ledger.push(r); return { id: r.id };
    },
    async txnFinish(lid, status, detail = {}) { const r = s.ledger.find((x) => x.id === lid && x.status === "started"); if (r) Object.assign(r, { status, detail }); },
    async txnMarkUnknown(agentId, note) { const rows = s.ledger.filter((r) => r.agent_id === agentId && r.status === "started"); rows.forEach((r) => Object.assign(r, { status: "unknown", detail: { note } })); return rows; },
    async bookingProgress(agentId, subject) { return s.progress.find((p) => p.agent_id === agentId && p.subject.toLowerCase() === String(subject).toLowerCase()) || null; },
    async bookingLedger(subject) { return s.ledger.filter((r) => r.subject.toLowerCase() === String(subject).toLowerCase() && r.status !== "cleared"); },
    // Mirrors ai_os_booking_step.
    async bookingStep(agentId, subject, taskId, step, data = {}) {
      let p = await store.bookingProgress(agentId, subject);
      if (!p) { p = { agent_id: agentId, subject, steps: {}, status: "in_progress", resumes: 0 }; s.progress.push(p); }
      p.steps[step] = { ...(p.steps[step] || {}), ...data, at: now(), task_id: taskId };
      p.last_task_id = taskId;
      if (step === "crm_writeback") p.status = "completed"; else if (p.status !== "completed") p.status = "in_progress";
      const val = String(data.value ?? "").trim();
      let ledger = "none";
      if (["quote", "sales_order", "payment"].includes(step) && val) {
        const r = s.ledger.find((x) => x.subject.toLowerCase() === String(subject).toLowerCase() && x.kind === step && ["started", "unknown", "done"].includes(x.status));
        if (r) { Object.assign(r, { status: "done", detail: { ...(r.detail || {}), value: val, evidence: data.evidence, confirmed_by_task: taskId } }); ledger = "confirmed"; }
        else { s.ledger.push({ id: id(), agent_id: agentId, task_id: taskId, subject, kind: step, status: "done", detail: { value: val, evidence: data.evidence, source: "found in the application by the agent" } }); ledger = "locked"; }
      }
      return { ledger };
    },
    // Mirrors ai_os_booking_clear_unconfirmed.
    async bookingClearUnconfirmed(agentId, subject, taskId, kind, evidence) {
      const same = (r) => r.subject.toLowerCase() === String(subject).toLowerCase() && r.kind === kind;
      const r = [...s.ledger].reverse().find((x) => same(x) && ["done", "unknown", "started"].includes(x.status));
      if (!r) return { ok: false, reason: "nothing is recorded for that step" };
      if (r.status === "started" && r.task_id !== taskId) return { ok: false, reason: "another run is still doing that step" };
      if (String(r.detail?.value ?? "").trim()) return { ok: false, reason: `a ${kind} number (${r.detail.value}) was recorded: it exists` };
      if (s.ledger.filter((x) => same(x) && x.status === "cleared" && x.detail?.cleared_by_task === taskId).length >= 2) return { ok: false, reason: "this run already retried that step twice" };
      Object.assign(r, { status: "cleared", detail: { ...(r.detail || {}), not_created: evidence, cleared_by_task: taskId } });
      return { ok: true };
    },
    async bookingRow(table, key, columns) { const r = s.crmRows[`${table}:${key}`]; return r ? Object.fromEntries(columns.map((c) => [c, r[c] ?? null])) : null; },
    async notifyAgent(agentId, eventKey, title, body, payload = {}, taskId = null) {
      if (s.notifications.some((n) => n.event_key === eventKey)) return 0;
      s.notifications.push({ agent_id: agentId, event_key: eventKey, title, body, payload, task_id: taskId }); return 1;
    },
    async taskHeartbeat(runnerId, beats) {
      if (s.dbDown) throw new Error("task heartbeat: fetch failed");
      s.beats.push({ runnerId, beats }); return beats.length;
    },
    async liveApproval(taskId) { return (s.liveAuthorizations || []).find((r) => r.task_id === taskId) || null; },
    async leaseCredential(name, agentId, taskId, seconds = 900) {
      const cur = s.leases[name];
      if (!cur || cur.agent_id === agentId || cur.expires < Date.now()) s.leases[name] = { agent_id: agentId, task_id: taskId, expires: Date.now() + seconds * 1000 };
      const l = s.leases[name];
      return { granted: l.agent_id === agentId, holder: l.agent_id, expiresAt: new Date(l.expires).toISOString() };
    },
    // Mirrors ai_os_dms_lease / ai_os_dms_release / ai_os_dms_login_has_work.
    async leaseDmsLogin(name, owner, agentId, taskId, seconds) {
      const cur = s.dmsLeases?.[name];
      if (cur && cur.owner !== owner && cur.expires > Date.now()) return { granted: false };
      (s.dmsLeases ||= {})[name] = { owner, agentId, taskId, expires: Date.now() + seconds * 1000 };
      return { granted: true };
    },
    async releaseDmsLogin(name, owner) { if (s.dmsLeases?.[name]?.owner === owner) delete s.dmsLeases[name]; },
    async dmsLoginHasWork(name, except) {
      return s.tasks.some((t) => t.id !== except && (t.status === "running" || (t.status === "queued" && (!t.not_before || Date.parse(t.not_before) <= Date.now())))
        && s.agents.find((a) => a.id === t.agent_id)?.access?.browser?.login?.credential === name);
    },
    async log(entry) { s.activity.push(entry); },
    async claimTasks(runner, envs, limit, hostId = null) {
      if (!s.settings.execution_enabled) return [];
      const ready = s.tasks.filter((t) => t.status === "queued" && (!t.not_before || new Date(t.not_before) <= new Date()))
        .filter((t) => { const a = s.agents.find((x) => x.id === t.agent_id); return a && !a.archived && (a.status !== "paused" || (String(t.input?.read_only) === "true" && t.input?.watch !== undefined) || (s.liveApprovals || []).includes(t.id)) && envs.includes(a.execution_environment); })
        .filter((t) => {
          const a = s.agents.find((x) => x.id === t.agent_id);
          if (a.execution_environment !== "agent_host") return true;
          return s.accounts.some((x) => (
            a.provider === "Self-Hosted AI / Ollama" && x.runtime === "self_hosted"
            && (x.id === a.provider_account_id || (!a.provider_account_id && !["signed_out", "pending"].includes(x.status) && x.is_default))
          ) || (
            x.host_id === hostId
            && (x.id === a.provider_account_id || (!a.provider_account_id && !["signed_out", "pending"].includes(x.status) && RUNTIME_PROVIDER[x.runtime] === a.provider))
          ));
        })
        .sort((a, b) => b.priority - a.priority).slice(0, limit);
      for (const t of ready) Object.assign(t, { status: "running", runner_id: runner, attempts: t.attempts + 1, claimed_at: now() });
      return ready.map((t) => structuredClone(t));
    },
    async recoverStale() { return 0; },
    async nextDueAt(at = new Date()) {
      const times = [...s.schedules.filter((x) => x.enabled).map((x) => x.next_run_at), ...s.tasks.filter((t) => t.status === "queued").map((t) => t.not_before)]
        .filter(Boolean).map((x) => Date.parse(x)).filter((x) => x > at.getTime());
      return times.length ? Math.min(...times) : null;
    },
    async claimEvents(runner, limit = 50) {
      const evs = s.events.filter((e) => !e.processed_at).slice(0, limit);
      evs.forEach((e) => { e.processed_at = now(); e.processed_by = runner; });
      return evs;
    },
    async getRunner(id) { return s.runners.find((r) => r.id === id) || null; },
    async upsertHost(row) { const i = s.hosts.findIndex((h) => h.id === row.id); const h = { ...(i >= 0 ? s.hosts[i] : {}), ...row, last_seen_at: now() }; if (i >= 0) s.hosts[i] = h; else s.hosts.push(h); },
    async edgeHostKey(neu) { if (!s.edgeKey && neu) s.edgeKey = neu; return s.edgeKey; },
    async claimHostOps(hostId, limit) {
      const out = s.ops.filter((o) => o.host_id === hostId && o.status === "pending").slice(0, limit);
      out.forEach((o) => Object.assign(o, { status: "running", claimed_at: now() }));
      return out.map((o) => structuredClone(o));
    },
    async getOp(oid) { const o = s.ops.find((x) => x.id === oid); return o ? structuredClone(o) : null; },
    async updateOp(oid, patch, { onlyIfOpen = false } = {}) {
      const o = s.ops.find((x) => x.id === oid);
      if (!o || (onlyIfOpen && !["pending", "running", "awaiting_user"].includes(o.status))) return;
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) o[k] = v;
    },
    async getAccount(aid, { withCredential = false } = {}) {
      const a = s.accounts.find((x) => x.id === aid);
      if (!a) return null;
      const c = structuredClone(a);
      if (!withCredential) delete c.sealed_credential;
      return c;
    },
    async listInferenceServers(hostId) { return s.accounts.filter((x) => x.host_id === hostId && x.runtime === "self_hosted").map((x) => { const c = structuredClone(x); delete c.sealed_credential; return c; }); },
    async getInferenceServer(aid) { const x = s.accounts.find((y) => y.id === aid); if (!x) return null; const c = structuredClone(x); delete c.sealed_credential; return c; },
    async readAgentImage(agentId, name) { const f = (s.agentFiles[agentId] || {})[name]; if (!f?.data) throw new Error(`no picture ${name}`); return { media_type: f.mime, data: f.data }; },
    async updateAccount(aid, patch) { const a = s.accounts.find((x) => x.id === aid); if (a) for (const [k, v] of Object.entries(patch)) if (v !== undefined) a[k] = v; },
    async listHostAccounts(hostId) { return s.accounts.filter((a) => a.host_id === hostId).map((a) => { const c = structuredClone(a); delete c.sealed_credential; return c; }); },
    async defaultAccount(runtime, hostId) {
      const rows = s.accounts.filter((a) => a.runtime === runtime && a.host_id === hostId && !["signed_out", "pending"].includes(a.status));
      rows.sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default));
      return rows[0] ? structuredClone(rows[0]) : null;
    },
    async heartbeat(row) { const i = s.runners.findIndex((r) => r.id === row.id); const r = { ...row, last_heartbeat_at: now() }; if (i >= 0) s.runners[i] = r; else s.runners.push(r); },
    async insertEvent(event_type, payload, source) { s.events.push({ id: s.events.length + 1, event_type, payload, source }); },
    async enabledSchedules() { return s.schedules.filter((x) => x.enabled); },
    async advanceSchedule(sid, expected, patch) {
      const x = s.schedules.find((y) => y.id === sid);
      if (!x || (x.next_run_at ?? null) !== (expected ?? null)) return false;
      Object.assign(x, patch);
      return true;
    },
    async getWorkflow(wid) { return s.workflows.find((w) => w.id === wid) || null; },
    async workflowsWithTrigger(type) { return s.workflows.filter((w) => w.trigger_type === type && w.enabled && !w.archived); },
    async insertRun(row) { const r = { id: id(), status: "running", step_state: {}, input: {}, started_at: now(), ...row }; s.runs.push(r); return r; },
    async runningRuns() { return s.runs.filter((r) => r.status === "running"); },
    async getRun(rid) { return s.runs.find((r) => r.id === rid) || null; },
    async updateRun(rid, patch, { onlyIfStatus } = {}) {
      const r = s.runs.find((x) => x.id === rid);
      if (!r || (onlyIfStatus && r.status !== onlyIfStatus)) return false;
      Object.assign(r, patch);
      return true;
    },
  };
  return store;
}

export function makeAgent(overrides = {}) {
  return {
    id: crypto.randomUUID(), name: "Sales Auditor", department: "Sales", role: "Auditor", instructions: "Audit things.",
    provider: "Claude Code", model: "claude-opus-5-5", execution_environment: "techwheels_runner", engine_config: {},
    tools: [], access: { branches: [], modules: [], operations: ["read"] }, execution_mode: "manual", trigger_config: {},
    can_message: [], can_delegate_to: [], approval_required: ["external_send"], monthly_budget_usd: 25,
    timeout_seconds: 60, max_turns: 6, status: "idle", archived: false, ...overrides,
  };
}

// Adapter that replays scripted responses and records every request.
export function scriptedAdapter(responses) {
  const calls = [];
  return {
    calls,
    async complete(req) {
      calls.push(structuredClone({ ...req, signal: undefined }));
      const next = typeof responses === "function" ? responses(req, calls.length) : responses[calls.length - 1];
      if (!next) throw new Error(`No scripted response #${calls.length}`);
      if (next instanceof Error) throw next;
      return { text: "", toolCalls: [], stop: "end", model: req.model, usage: { input_tokens: 1000, output_tokens: 100 }, ...next };
    },
  };
}
