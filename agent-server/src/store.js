// Persistence for the execution server (service role). Every method here has
// an in-memory twin in test/memoryStore.js; keep the two in step.
import { Buffer } from "node:buffer";
import { createClient } from "@supabase/supabase-js";

const AGENTS = "ai_control_agent_registry";

function check({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

export function monthStartIst(now = new Date()) {
  // Budgets reset on the 1st of the month, Asia/Kolkata (UTC+5:30, no DST).
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000);
}

const INFERENCE_COLS = "id, runtime, label, host_id, auth_method, status, status_detail, credential_revision, is_default, last_signed_in_at, endpoint_url, server_kind, max_concurrency, request_timeout_seconds, max_retries, context_tokens, context_auto, server_info";

export function createSupabaseStore(cfg) {
  const db = createClient(cfg.supabaseUrl, cfg.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const sumCost = (rows) => (rows || []).reduce((s, r) => s + Number(r.cost_usd || 0), 0);

  return {
    client: db,

    async getSettings() {
      return check(await db.from("ai_os_settings").select("*").eq("id", 1).single(), "settings");
    },
    async getAgent(id) {
      return check(await db.from(AGENTS).select("*").eq("id", id).maybeSingle(), "agent");
    },
    async listAgents() {
      return check(await db.from(AGENTS).select("*").eq("archived", false), "agents");
    },
    async setAgentStatus(id, status, detail = null) {
      const patch = { status_detail: detail, last_active_at: new Date().toISOString() };
      // Never overwrite a human "paused" state.
      check(await db.from(AGENTS).update({ ...patch, status }).eq("id", id).neq("status", "paused"), "agent status");
    },
    async listConnectors() {
      return check(await db.from("ai_os_connectors").select("*"), "connectors");
    },
    async updateConnector(id, patch) {
      check(await db.from("ai_os_connectors").update(patch).eq("id", id), "connector");
    },

    async getConversation(id) {
      return check(await db.from("ai_os_conversations").select("*").eq("id", id).maybeSingle(), "conversation");
    },
    async conversationAgents(id) {
      return (check(await db.from("ai_os_conversation_agents").select("agent_id").eq("conversation_id", id), "participants") || []).map((r) => r.agent_id);
    },
    async recentMessages(conversationId, limit = 30) {
      const rows = check(await db.from("ai_os_messages").select("*").eq("conversation_id", conversationId)
        .order("created_at", { ascending: false }).limit(limit), "messages");
      return (rows || []).reverse();
    },
    async getRoom(id) {
      return check(await db.from("ai_os_rooms").select("id,name,department,instructions").eq("id", id).maybeSingle(), "room");
    },
    // Agent messages go through ai_os_runner_post_agent_message: idempotent per
    // (conversation, agent, client_txn_id), refused in frozen or archived
    // conversations, and counted for the agent-loop guard.
    // Returns { id, duplicate } or { refused: reason }.
    async postAgentMessage({ conversation_id, agent_id, body, mentions = [], task_id = null, client_txn_id, metadata = {} }) {
      if (client_txn_id) {
        const prior = check(await db.from("ai_os_messages").select("id").eq("conversation_id", conversation_id)
          .eq("sender_agent_id", agent_id).eq("client_txn_id", client_txn_id).limit(1), "prior agent message");
        if (prior?.length) return { id: prior[0].id, duplicate: true };
      }
      const { data, error } = await db.rpc("ai_os_runner_post_agent_message", {
        p_conversation: conversation_id, p_agent: agent_id, p_task: task_id, p_body: body,
        p_client_txn_id: client_txn_id || null, p_metadata: metadata || {},
      });
      if (error) {
        if (error.code === "23505") return { duplicate: true };
        if (/read_only|frozen|archived/i.test(error.message)) return { refused: "The conversation is frozen or archived." };
        throw new Error(`post agent message: ${error.message}`);
      }
      if (mentions.length) await db.from("ai_os_messages").update({ mentions }).eq("id", data);
      return { id: data, duplicate: false };
    },
    async postMessage(row) {
      const msg = check(await db.from("ai_os_messages").insert(row).select("*").single(), "post message");
      await db.from("ai_os_conversations").update({ last_message_at: msg.created_at }).eq("id", row.conversation_id);
      return msg;
    },
    async findOrCreateChannelConversation(connector, externalRef, title, agentIds) {
      const existing = check(await db.from("ai_os_conversations").select("*").eq("kind", "channel")
        .eq("channel_connector_id", connector.id).eq("external_ref", externalRef).maybeSingle(), "channel conversation");
      if (existing) return existing;
      const conv = check(await db.from("ai_os_conversations").insert({ kind: "channel", title, channel_connector_id: connector.id, external_ref: externalRef, created_by: null }).select("*").single(), "create channel conversation");
      if (agentIds.length) check(await db.from("ai_os_conversation_agents").insert(agentIds.map((a) => ({ conversation_id: conv.id, agent_id: a }))), "channel participants");
      return conv;
    },

    // External (inbound) message, idempotent on metadata.external_id via the
    // unique (conversation_id, metadata->>'external_id') index.
    async insertExternalMessage(row) {
      const { data, error } = await db.from("ai_os_messages").insert({ sender_type: "external", ...row }).select("*").single();
      if (error?.code === "23505") return { duplicate: true, message: null };
      const msg = check({ data, error }, "external message");
      await db.from("ai_os_conversations").update({ last_message_at: msg.created_at }).eq("id", row.conversation_id);
      return { duplicate: false, message: msg };
    },
    // Cancels the open tasks of one agent in one conversation; returns their ids.
    async cancelConversationTasks(conversationId, agentId, reason) {
      const rows = check(await db.from("ai_os_tasks").update({ status: "cancelled", finished_at: new Date().toISOString(), error: reason, runner_id: null })
        .eq("conversation_id", conversationId).eq("agent_id", agentId)
        .in("status", ["queued", "running", "awaiting_approval", "waiting"]).select("id"), "cancel conversation tasks");
      return (rows || []).map((r) => r.id);
    },

    // Engine (Switch) connection cursors: ai_os_engine_cursors, service role only.
    async getEngineCursor(connectorId, agentId) {
      return check(await db.from("ai_os_engine_cursors").select("*").eq("connector_id", connectorId).eq("agent_id", agentId).maybeSingle(), "engine cursor");
    },
    async saveEngineCursor(connectorId, agentId, patch) {
      check(await db.from("ai_os_engine_cursors").upsert({ connector_id: connectorId, agent_id: agentId, ...patch, updated_at: new Date().toISOString() },
        { onConflict: "connector_id,agent_id" }), "save engine cursor");
    },

    // limit null: all of it (employees on our own servers).
    async contextKnowledge(agent, limit = 12) {
      const q = db.from("ai_os_knowledge").select("id,scope,department,agent_id,kind,title,content,pinned,updated_at")
        .eq("archived", false)
        .or(`scope.eq.global,and(scope.eq.department,department.eq.${agent.department}),and(scope.eq.agent,agent_id.eq.${agent.id})`)
        .order("pinned", { ascending: false }).order("updated_at", { ascending: false });
      const rows = check(await (limit ? q.limit(limit) : q), "knowledge");
      return rows || [];
    },
    async searchKnowledge(agent, query, limit = 8) {
      const scope = `scope.eq.global,and(scope.eq.department,department.eq.${agent.department}),and(scope.eq.agent,agent_id.eq.${agent.id})`;
      const kbase = () => db.from("ai_os_knowledge").select("id,scope,kind,title,content,department,agent_id").eq("archived", false).or(scope);
      let rows = check(await kbase().textSearch("search", query, { type: "websearch", config: "simple" }).limit(limit), "knowledge search");
      if (!rows?.length) {
        const compact = String(query || "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 8).join(" ");
        if (compact && compact !== query) {
          rows = check(await kbase().textSearch("search", compact, { type: "websearch", config: "simple" }).limit(limit), "knowledge search (compact)");
        }
      }
      if (!rows?.length && String(query || "").trim()) {
        rows = check(await kbase().textSearch("search", query.trim(), { type: "plain", config: "simple" }).limit(limit), "knowledge search (plain)");
      }
      return rows || [];
    },
    async addMemory(agent, title, content, tags = []) {
      return check(await db.from("ai_os_knowledge").insert({
        scope: "agent", agent_id: agent.id, kind: "memory", title, content, tags, source: "agent", created_by: null, created_by_agent: agent.id,
      }).select("id").single(), "memory");
    },

    // The agent's private files: storage bucket ai-os-agent-files, folder <agent id>/.
    async listAgentFiles(agentId) {
      const { data, error } = await db.storage.from("ai-os-agent-files").list(agentId, { limit: 200, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`agent files: ${error.message}`);
      return (data || []).filter((f) => f.id).map((f) => ({ name: f.name, bytes: f.metadata?.size ?? null, mime: f.metadata?.mimetype ?? null }));
    },
    async readAgentFile(agentId, name) {
      if (!name || name.includes("/") || name.startsWith(".")) throw new Error("Bad file name");
      const { data, error } = await db.storage.from("ai-os-agent-files").download(`${agentId}/${name}`);
      if (error) throw new Error(`agent file: ${error.message}`);
      const mime = data.type || "";
      const bytes = data.size;
      const textual = /^text\/|json|xml|yaml|csv|javascript/.test(mime) || /\.(txt|md|csv|tsv|json|ya?ml|xml|html?|log|sql)$/i.test(name);
      return { mime, bytes, text: textual && bytes <= 2_000_000 ? await data.text() : null };
    },

    /** A picture from the employee's folder, for a vision model. */
    async readAgentImage(agentId, name) {
      if (!name || name.includes("/") || name.startsWith(".")) throw new Error("Bad file name");
      const { data, error } = await db.storage.from("ai-os-agent-files").download(`${agentId}/${name}`);
      if (error) throw new Error(`agent picture ${name}: ${error.message}`);
      if (!/^image\/(jpeg|png|webp)$/.test(data.type) || data.size > 8_000_000) throw new Error(`${name} must be a JPEG, PNG or WebP picture up to 8 MB`);
      return { media_type: data.type, data: Buffer.from(await data.arrayBuffer()).toString("base64") };
    },

    async getTask(id) {
      return check(await db.from("ai_os_tasks").select("*").eq("id", id).maybeSingle(), "task");
    },
    // ignoreConflict: a duplicate workflow step / continuous duty (unique index) returns null.
    async insertTask(row, { ignoreConflict = false } = {}) {
      const res = await db.from("ai_os_tasks").insert(row).select("*").single();
      if (ignoreConflict && res.error?.code === "23505") return null;
      return check(res, "insert task");
    },
    // onlyIfStatus / onlyIfRunner make the update conditional; returns whether a row changed.
    async updateTask(id, patch, { onlyIfStatus, onlyIfRunner } = {}) {
      let q = db.from("ai_os_tasks").update(patch).eq("id", id);
      if (onlyIfStatus) q = q.in("status", [].concat(onlyIfStatus));
      if (onlyIfRunner) q = q.eq("runner_id", onlyIfRunner);
      const rows = check(await q.select("id"), "update task");
      return (rows || []).length > 0;
    },
    // Completed channel replies queued by a server without the channel's sender.
    async pendingChannelDeliveries(connectorId, limit = 20) {
      return check(await db.from("ai_os_tasks").select("*").eq("status", "completed")
        .eq("result->channel_delivery->>status", "pending").eq("result->channel_delivery->>connector_id", connectorId)
        .order("finished_at", { ascending: true }).limit(limit), "pending deliveries") || [];
    },
    async childTasks(parentId) {
      return check(await db.from("ai_os_tasks").select("id,status,output,error,agent_id,title").eq("parent_task_id", parentId), "children") || [];
    },
    // Delegations with the same fingerprint in one task tree: open ones, or any since `sinceIso`.
    async recentDelegations(rootTaskId, fingerprint, sinceIso) {
      return check(await db.from("ai_os_tasks").select("id,status,created_at").eq("kind", "delegation")
        .eq("input->>root_task_id", rootTaskId).eq("input->>delegation_fp", fingerprint)
        .or(`created_at.gte."${sinceIso}",status.in.(queued,running,awaiting_approval,waiting)`).limit(50), "recent delegations") || [];
    },
    async tasksForRun(runId) {
      return check(await db.from("ai_os_tasks").select("id,status,output,error,workflow_step_key").eq("workflow_run_id", runId), "run tasks") || [];
    },
    async openTaskExists(agentId, kind) {
      const rows = check(await db.from("ai_os_tasks").select("id").eq("agent_id", agentId).eq("kind", kind)
        .in("status", ["queued", "running", "awaiting_approval", "waiting"]).limit(1), "open tasks");
      return (rows || []).length > 0;
    },
    async lastTaskAt(agentId, kind) {
      const rows = check(await db.from("ai_os_tasks").select("created_at").eq("agent_id", agentId).eq("kind", kind)
        .order("created_at", { ascending: false }).limit(1), "last task");
      return rows?.[0]?.created_at ? new Date(rows[0].created_at) : null;
    },

    async createApprovals(rows) {
      return check(await db.from("ai_os_approvals").insert(rows).select("*"), "approvals");
    },
    // Enabled CRM actions an agent may propose (public.ai_os_crm_actions).
    async listCrmActions() {
      return check(await db.from("ai_os_crm_actions").select("rpc, module, description, args_schema, enabled").eq("enabled", true), "crm actions") || [];
    },
    async approvalsForTask(taskId) {
      return check(await db.from("ai_os_approvals").select("*").eq("task_id", taskId), "task approvals") || [];
    },

    async recordUsage(row) {
      check(await db.from("ai_os_usage").insert(row), "usage");
    },
    async agentMonthSpend(agentId, now = new Date()) {
      return sumCost(check(await db.from("ai_os_usage").select("cost_usd").eq("agent_id", agentId).gte("created_at", monthStartIst(now).toISOString()), "agent spend"));
    },
    async accountMonthSpend(accountId, now = new Date()) {
      return sumCost(check(await db.from("ai_os_usage").select("cost_usd").eq("provider_account_id", accountId).gte("created_at", monthStartIst(now).toISOString()), "account spend"));
    },
    async orgMonthSpend(now = new Date()) {
      return sumCost(check(await db.from("ai_os_usage").select("cost_usd").gte("created_at", monthStartIst(now).toISOString()), "org spend"));
    },

    // Service role only (ai_os_credential_for_agent). The value is passed to the
    // browser host and never returned to a model or logged.
    async credentialForAgent(name, agentId) {
      const { data, error } = await db.rpc("ai_os_credential_for_agent", { p_name: name, p_agent_id: agentId });
      if (error) throw new Error("credential unavailable");
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error("credential unavailable");
      return row;
    },

    // ── Safety: transaction ledger and credential leases ──
    // Live entries (started/done/unknown) for a subject and kind block a repeat.
    async txnActive(subject, kind) {
      const rows = check(await db.from("ai_os_txn_ledger").select("id,status,task_id,created_at").ilike("subject", String(subject).replace(/[\\%_]/g, (m) => `\\${m}`)).eq("kind", kind)
        .in("status", ["started", "done", "unknown"]).limit(1), "txn ledger");
      return rows?.[0] || null;
    },
    // Returns the new entry, or null when a live entry already exists.
    async txnStart(row) {
      const { data, error } = await db.from("ai_os_txn_ledger").insert({ ...row, status: "started" }).select("id").single();
      if (error) { if (error.code === "23505") return null; throw new Error(`txn ledger: ${error.message}`); }
      return data;
    },
    async txnFinish(id, status, detail = {}) {
      check(await db.from("ai_os_txn_ledger").update({ status, detail, updated_at: new Date().toISOString() }).eq("id", id).eq("status", "started"), "txn finish");
    },
    // After a browser reset or crash nobody knows whether a started step landed.
    async txnMarkUnknown(agentId, note) {
      return check(await db.from("ai_os_txn_ledger").update({ status: "unknown", detail: { note }, updated_at: new Date().toISOString() }).eq("agent_id", agentId).eq("status", "started").select("id,subject,kind"), "txn unknown") || [];
    },
    // The booking authorisation of a live run (written only by the database's
    // ai_os_approve_live_run / ai_os_auto_live_run), by task id.
    async liveApproval(taskId) {
      const rows = check(await db.from("ai_os_live_approvals").select("task_id,agent_id,subject,row_key,authorization,source").eq("task_id", taskId).limit(1), "live approval");
      return rows?.[0] || null;
    },
    // ── Booking recovery: per-booking progress, notifications, task heartbeats ──
    async bookingProgress(agentId, subject) {
      const rows = check(await db.from("ai_os_booking_progress").select("subject,status,steps,resumes,last_task_id,last_event,updated_at").eq("agent_id", agentId)
        .ilike("subject", String(subject).replace(/[\\%_]/g, (m) => `\\${m}`)).limit(1), "booking progress");
      return rows?.[0] || null;
    },
    async bookingLedger(subject) {
      return check(await db.from("ai_os_txn_ledger").select("kind,status,detail,task_id,created_at").ilike("subject", String(subject).replace(/[\\%_]/g, (m) => `\\${m}`))
        .neq("status", "cleared").order("created_at"), "txn ledger") || [];
    },
    async bookingStep(agentId, subject, taskId, step, data = {}) {
      const { data: out, error } = await db.rpc("ai_os_booking_step", { p_agent: agentId, p_subject: subject, p_task: taskId || null, p_step: step, p_data: data });
      if (error) throw new Error(`booking progress: ${error.message}`);
      return out || {};
    },
    // One CRM row by primary key, only the named columns (compared, never written).
    // GrokBot's single retry: the agent saw on screen that its click created nothing.
    async bookingClearUnconfirmed(agentId, subject, taskId, kind, evidence) {
      const { data, error } = await db.rpc("ai_os_booking_clear_unconfirmed", { p_agent: agentId, p_subject: subject, p_task: taskId, p_kind: kind, p_evidence: evidence });
      if (error) throw new Error(`ledger: ${error.message}`);
      return data || { ok: false, reason: "no answer" };
    },
    // Allows "Service Requests:New" once more; only after the program searched the DMS (tools/jobCardDraft.js).
    async jobCardDraftClear(agentId, subject, taskId, evidence) {
      const { data, error } = await db.rpc("ai_os_job_card_draft_clear", { p_agent: agentId, p_subject: subject, p_task: taskId, p_evidence: evidence });
      if (error) throw new Error(`ledger: ${error.message}`);
      return data || { ok: false, reason: "no answer" };
    },
    async bookingRow(table, key, columns) {
      const cols = columns.filter((c) => /^[a-z_][a-z0-9_]*$/i.test(c));
      if (!/^[a-z_][a-z0-9_]*$/i.test(table) || !cols.length) throw new Error("bad table or columns");
      const rows = check(await db.from(table).select(cols.join(",")).eq("id", key).limit(1), "CRM row");
      return rows?.[0] || null;
    },
    async notifyAgent(agentId, eventKey, title, body, payload = {}, taskId = null) {
      const { data, error } = await db.rpc("ai_os_notify_agent", { p_agent: agentId, p_event_key: eventKey, p_title: title, p_body: body, p_payload: payload, p_task: taskId });
      if (error) throw new Error(`notify: ${error.message}`);
      return data || 0;
    },
    async taskHeartbeat(runnerId, beats) {
      const { data, error } = await db.rpc("ai_os_task_heartbeat", { p_runner: runnerId, p_beats: beats });
      if (error) throw new Error(`task heartbeat: ${error.message}`);
      return data || 0;
    },
    async leaseCredential(name, agentId, taskId, seconds = 900) {
      const { data, error } = await db.rpc("ai_os_credential_lease", { p_name: name, p_agent_id: agentId, p_task_id: taskId || null, p_seconds: seconds });
      if (error) throw new Error("credential lease unavailable");
      const row = Array.isArray(data) ? data[0] : data;
      return { granted: !!row?.lease_granted, holder: row?.lease_holder || null, expiresAt: row?.lease_expires_at || null };
    },
    // One session per DMS login. The owner is the session itself (see dmsLogin.js).
    async leaseDmsLogin(name, owner, agentId, taskId, seconds) {
      const { data, error } = await db.rpc("ai_os_dms_lease", { p_name: name, p_owner: owner, p_agent_id: agentId, p_task_id: taskId || null, p_seconds: seconds });
      if (error) throw new Error(`DMS login lease: ${error.message}`);
      return { granted: data === true };
    },
    async releaseDmsLogin(name, owner) {
      const { error } = await db.rpc("ai_os_dms_release", { p_name: name, p_owner: owner });
      if (error) throw new Error(`DMS login release: ${error.message}`);
    },
    // Has this employee another task that is due now (or already claimed and waiting for its turn)?
    async dmsAgentHasWork(agentId, exceptTaskId) {
      const { data, error } = await db.rpc("ai_os_dms_agent_has_work", { p_agent_id: agentId, p_except: exceptTaskId });
      if (error) throw new Error(`DMS work: ${error.message}`);
      return data === true;
    },
    async releaseCredential(name, agentId) {
      const { error } = await db.rpc("ai_os_credential_release", { p_name: name, p_agent_id: agentId });
      if (error) throw new Error(`credential release: ${error.message}`);
    },

    async log(entry) {
      const { error } = await db.from("ai_os_activity").insert({ actor_type: "runner", entity_type: "task", summary: "", detail: {}, ...entry });
      if (error) console.warn("[activity]", error.message);
    },

    async claimTasks(runnerId, environments, limit, hostId = null) {
      const args = { p_runner: runnerId, p_environments: environments, p_limit: limit };
      if (hostId) args.p_host = hostId;
      return check(await db.rpc("ai_os_runner_claim_tasks", args), "claim tasks") || [];
    },

    // ── AI provider accounts and hosts ──
    async upsertHost(row) {
      check(await db.from("ai_os_agent_hosts").upsert({ ...row, last_seen_at: new Date().toISOString() }), "host");
    },
    async edgeHostKey(newPrivateJwk) {
      return check(await db.rpc("ai_os_edge_host_key", { p_new_private_jwk: newPrivateJwk }), "edge host key");
    },
    async claimHostOps(hostId, limit) {
      return check(await db.rpc("ai_os_host_claim_ops", { p_host: hostId, p_limit: limit }), "claim provider ops") || [];
    },
    async getOp(id) {
      return check(await db.from("ai_os_provider_ops").select("*").eq("id", id).maybeSingle(), "provider op");
    },
    async updateOp(id, patch, { onlyIfOpen = false } = {}) {
      const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      let q = db.from("ai_os_provider_ops").update(clean).eq("id", id);
      if (onlyIfOpen) q = q.in("status", ["pending", "running", "awaiting_user"]);
      check(await q, "update provider op");
    },
    async getAccount(id, { withCredential = false } = {}) {
      const cols = withCredential ? "*" : "id, runtime, label, host_id, auth_method, status, status_detail, identity, credential_revision, is_default, last_checked_at, last_signed_in_at, last_test_at, last_test_ok, monthly_budget_usd, models_checked_at";
      return check(await db.from("ai_os_provider_accounts").select(cols).eq("id", id).maybeSingle(), "provider account");
    },
    async listInferenceServers(hostId) {
      return check(await db.from("ai_os_provider_accounts").select(INFERENCE_COLS).eq("host_id", hostId).eq("runtime", "self_hosted").order("created_at"), "inference servers") || [];
    },
    async getInferenceServer(id) {
      return check(await db.from("ai_os_provider_accounts").select(INFERENCE_COLS).eq("id", id).maybeSingle(), "inference server");
    },
    async updateAccount(id, patch) {
      const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      check(await db.from("ai_os_provider_accounts").update(clean).eq("id", id), "update provider account");
    },
    async listHostAccounts(hostId) {
      return check(await db.from("ai_os_provider_accounts").select("id, runtime, label, host_id, auth_method, status, status_detail, identity, credential_revision, is_default, last_checked_at, last_signed_in_at, last_test_at, last_test_ok, monthly_budget_usd, models_checked_at").eq("host_id", hostId), "host accounts") || [];
    },
    async defaultAccount(runtime, hostId) {
      const rows = check(await db.from("ai_os_provider_accounts").select("id, runtime, label, host_id, auth_method, status, credential_revision, is_default, monthly_budget_usd")
        .eq("runtime", runtime).eq("host_id", hostId).not("status", "in", "(signed_out,pending)")
        .order("is_default", { ascending: false }).order("created_at", { ascending: true }).limit(1), "default account") || [];
      return rows[0] || null;
    },
    async recoverStale(seconds) {
      return check(await db.rpc("ai_os_runner_recover_stale", { p_stale_seconds: seconds }), "recover stale");
    },
    async claimEvents(runnerId, limit = 50) {
      return check(await db.rpc("ai_os_runner_claim_events", { p_runner: runnerId, p_limit: limit }), "claim events") || [];
    },
    async getRunner(id) {
      return check(await db.from("ai_os_runners").select("id, capabilities, stats").eq("id", id).maybeSingle(), "runner");
    },
    async heartbeat(row) {
      check(await db.from("ai_os_runners").upsert({ ...row, last_heartbeat_at: new Date().toISOString() }), "heartbeat");
    },
    async insertEvent(event_type, payload, source) {
      check(await db.from("ai_os_events").insert({ event_type, payload, source }), "event");
    },

    // Earliest future moment something becomes due (a schedule, a task waiting
    // for its not_before time) as ms, or null. Used before the server sleeps.
    async nextDueAt(now = new Date()) {
      const iso = now.toISOString();
      const [s, t] = await Promise.all([
        db.from("ai_os_schedules").select("next_run_at").eq("enabled", true).gt("next_run_at", iso).order("next_run_at", { ascending: true }).limit(1),
        db.from("ai_os_tasks").select("not_before").eq("status", "queued").gt("not_before", iso).order("not_before", { ascending: true }).limit(1),
      ]);
      const times = [check(s, "next schedule")?.[0]?.next_run_at, check(t, "next task")?.[0]?.not_before].filter(Boolean).map((x) => Date.parse(x));
      return times.length ? Math.min(...times) : null;
    },

    async enabledSchedules() {
      return check(await db.from("ai_os_schedules").select("*").eq("enabled", true), "schedules") || [];
    },
    // Optimistic claim: only one runner wins a given (id, next_run_at).
    async advanceSchedule(id, expectedNextRunAt, patch) {
      let q = db.from("ai_os_schedules").update(patch).eq("id", id);
      q = expectedNextRunAt ? q.eq("next_run_at", expectedNextRunAt) : q.is("next_run_at", null);
      const rows = check(await q.select("id"), "advance schedule");
      return (rows || []).length > 0;
    },

    async getWorkflow(id) {
      return check(await db.from("ai_os_workflows").select("*").eq("id", id).maybeSingle(), "workflow");
    },
    async workflowsWithTrigger(type) {
      return check(await db.from("ai_os_workflows").select("*").eq("trigger_type", type).eq("enabled", true).eq("archived", false), "workflows") || [];
    },
    async insertRun(row) {
      return check(await db.from("ai_os_workflow_runs").insert(row).select("*").single(), "insert run");
    },
    // Every running run, paged (oldest first) so none is starved.
    async runningRuns({ pageSize = 200, max = 5000 } = {}) {
      const out = [];
      for (let from = 0; from < max; from += pageSize) {
        const rows = check(await db.from("ai_os_workflow_runs").select("*").eq("status", "running")
          .order("started_at", { ascending: true }).order("id", { ascending: true }).range(from, from + pageSize - 1), "running runs") || [];
        out.push(...rows);
        if (rows.length < pageSize) break;
      }
      return out;
    },
    async getRun(id) {
      return check(await db.from("ai_os_workflow_runs").select("*").eq("id", id).maybeSingle(), "run");
    },
    async updateRun(id, patch, { onlyIfStatus } = {}) {
      let q = db.from("ai_os_workflow_runs").update(patch).eq("id", id);
      if (onlyIfStatus) q = q.eq("status", onlyIfStatus);
      const rows = check(await q.select("id"), "update run");
      return (rows || []).length > 0;
    },
  };
}
