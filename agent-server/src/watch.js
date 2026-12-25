// Queue watcher: notices new eligible rows in an agent's data scope, tells the
// right people, and (optionally) queues a read-only pre-check for the agent.
// Shared by every agent; configured per agent in access.watch:
//   [{ scope: "ev_booking_queue",              // one of the agent's data_scopes
//      notify_employee_ids: [7],               // staff bell (web_notification_inbox)
//      fingerprint_columns: ["crm_opty_id", "child_vc"], // a changed row is "new" again
//      subject_column: "crm_opty_id", subject_prefix: "opty",
//      title_columns: ["customer_name", "crm_opty_id"],
//      link_column: "booking_id",              // uuid passed to the bell (optional)
//      precheck: true,                         // queue a read-only pre-check task
//      instruction: "…" }]                     // what the pre-check should do
// Rows held or ignored in ai_os_queue_holds are skipped. A hold with a snapshot
// lifts itself when the row no longer matches it (e.g. a new opportunity or VC).
// Every row version is handled exactly once (unique ai_os_watch_seen), even with
// several agent servers. A pre-check runs even while the agent is paused, and is
// read-only: the harness refuses anything in it that would change data.
import crypto from "node:crypto";
import { applyFilters, normaliseScope, scopeTables } from "./tools/dataScope.js";
import { clip } from "./adapters/transcript.js";
import { workflowPolicy } from "./tools/liveAuth.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const ACTION_URL = "/admin/ai-control-centre";

export function watchConfigs(agent) {
  const list = Array.isArray(agent?.access?.watch) ? agent.access.watch : [];
  return list.filter((w) => w && typeof w.scope === "string").map((w) => ({
    scope: w.scope,
    notify: (w.notify_employee_ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0),
    fingerprintColumns: Array.isArray(w.fingerprint_columns) ? w.fingerprint_columns.map(String) : [],
    subjectColumn: typeof w.subject_column === "string" ? w.subject_column : null,
    subjectPrefix: typeof w.subject_prefix === "string" ? w.subject_prefix : "row",
    titleColumns: Array.isArray(w.title_columns) ? w.title_columns.map(String) : [],
    linkColumn: typeof w.link_column === "string" ? w.link_column : null,
    precheck: w.precheck !== false,
    instruction: typeof w.instruction === "string" ? w.instruction.slice(0, 6000) : "",
  }));
}

// Automatic booking (access.workflow_authorization.automation.enabled), turned
// ON/OFF by the owner with ai_os_set_auto_booking. The database decides hours,
// one-at-a-time and the payment rule (ai_os_auto_live_run).
export const autoBookingOn = (agent) => agent?.access?.workflow_authorization?.enabled === true && agent.access.workflow_authorization.automation?.enabled === true;
export const verdictOf = (text) => {
  const m = String(text || "").match(/VERDICT:\s*(READY|HOLD)[^\n]*/i);
  return m ? m[0].trim() : null;
};

export function rowFingerprint(key, row, columns) {
  const parts = [String(key), ...columns.map((c) => `${c}=${String(row?.[c] ?? "").trim().toLowerCase()}`)];
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

// Is the row still covered by this hold? ignore: always. hold: while the row
// still matches the snapshot it was placed against (no snapshot = until lifted).
export function holdApplies(hold, row) {
  if (!hold) return false;
  if (hold.kind === "ignore") return true;
  const snap = hold.snapshot && typeof hold.snapshot === "object" ? hold.snapshot : null;
  if (!snap || !Object.keys(snap).length) return true;
  return Object.entries(snap).every(([c, v]) => String(row?.[c] ?? "").trim().toLowerCase() === String(v ?? "").trim().toLowerCase());
}

// Automatic booking only starts READY pre-checks younger than 3 days
// (ai_os_auto_live_run). Like GrokBot's 15-minute routine, a pending row is
// looked at again instead of being left: a READY pre-check that was never used
// is redone before it expires, and one that failed (not on a sign-in problem,
// which retried could lock the dealer login) is retried after 30 minutes, at
// most 3 pre-checks a day. A HOLD stays until the row changes, as in GrokBot,
// except a temporary DMS session conflict (a Siebel Session Warning or a busy
// server): the agent never clicks through it, so the row is looked at again
// every 15 minutes until the dealer login is free (at most 16 times a day). A
// automatic booking that stopped on such a conflict is picked up the same way;
// the new run continues from the recorded progress and never repeats a step.
export const PRECHECK_REFRESH_MS = 2 * 86_400_000;
export const PRECHECK_RETRY_MS = 30 * 60_000;
export const SESSION_RETRY_MS = 15 * 60_000;
export const SESSION_RETRIES_A_DAY = 16;
export const SESSION_BUSY = /session warning|another (siebel )?session is (currently )?(active|open)|initiated a siebel session|server you are trying to access is either busy/i;
const isSessionBusy = (...texts) => SESSION_BUSY.test(texts.filter(Boolean).join("\n"));
// The DMS refused the saved login. Never retried against the same password (that
// can lock the Tata account); retried once as soon as a person updates the login.
export const LOGIN_REJECTED = /SBL-UIF-00272|user ?id or password|password (that )?you entered is incorrect|(sign.?in|log.?in) (was )?(rejected|failed)|(rejected|refused) the (sign.?in|log.?in)/i;
const isLoginRejected = (...texts) => LOGIN_REJECTED.test(texts.filter(Boolean).join("\n"));
const loginFixedSince = (loginUpdatedAt, ended) => Number.isFinite(loginUpdatedAt) && loginUpdatedAt > ended;
// Tasks this agent started since its login was updated: wait while one is
// still running, and stop if one was rejected at sign-in again.
export function loginRetryAllowed(since) {
  for (const t of since) {
    if (!TERMINAL.has(t.status)) return false;
    if (isLoginRejected(verdictOf(t.output) || "", t.error)) return false;
  }
  return true;
}
export function precheckNeedsRefresh(task, { used = false, recentCount = 0, now = Date.now(), liveRun = null, loginUpdatedAt = NaN } = {}) {
  if (!task) return false;
  if (!TERMINAL.has(task.status)) return false;
  const ended = Date.parse(task.finished_at || task.created_at || 0) || 0;
  if (task.status === "completed") {
    const v = verdictOf(task.output) || "";
    if (/^VERDICT:\s*HOLD/i.test(v)) {
      if (isLoginRejected(v)) return loginFixedSince(loginUpdatedAt, ended) && recentCount < SESSION_RETRIES_A_DAY;
      return isSessionBusy(v) && recentCount < SESSION_RETRIES_A_DAY && now - ended > SESSION_RETRY_MS;
    }
    if (used) return sessionStoppedRun(liveRun, { recentCount, now });
    if (recentCount >= 3) return false;
    if (/^VERDICT:\s*READY/i.test(v)) return now - (Date.parse(task.created_at) || 0) > PRECHECK_REFRESH_MS;
    return now - ended > PRECHECK_RETRY_MS; // finished without a verdict
  }
  if (task.status === "cancelled" && /cancelled by user/i.test(task.error || "")) return false;
  if (/(password|credential|sign.?in|log.?in|otp|SBL-UIF-00272)/i.test(`${task.error || ""} ${task.output || ""}`)) {
    // An OTP needs a person; a rejected or missing login is retried once it is updated.
    if (/\botp\b/i.test(`${task.error || ""} ${task.output || ""}`)) return false;
    return loginFixedSince(loginUpdatedAt, ended) && recentCount < SESSION_RETRIES_A_DAY;
  }
  if (recentCount >= 3) return false;
  return now - ended > PRECHECK_RETRY_MS;
}

// A live run that ended (completed, not failed: failed runs belong to booking
// recovery) because the DMS session was taken, with the row still pending.
export function sessionStoppedRun(run, { recentCount = 0, now = Date.now() } = {}) {
  if (!run || run.status !== "completed" || recentCount >= SESSION_RETRIES_A_DAY) return false;
  if (!isSessionBusy(run.output, run.error)) return false;
  return now - (Date.parse(run.finished_at || run.created_at || 0) || 0) > SESSION_RETRY_MS;
}

function refreshReason(last, liveRun) {
  if (isLoginRejected(last.output, last.error) || /(password|credential|sign.?in|log.?in)/i.test(`${last.error || ""}`)) return "the DMS had rejected the saved login, and the login has since been updated";
  if (liveRun) return "the automatic booking stopped on a DMS session conflict; it continues from the recorded progress";
  if (last.status !== "completed") return `the last one ${last.status}`;
  return isSessionBusy(verdictOf(last.output)) ? "the DMS session was busy; looking again" : "the last one was over 2 days old";
}

function describeRow(row, w, key) {
  const bits = w.titleColumns.map((c) => row?.[c]).filter((v) => v !== null && v !== undefined && String(v).trim());
  return bits.length ? bits.join(" · ") : `row ${key}`;
}

function precheckInstruction(agent, w, scope, row, key) {
  const base = w.instruction || [
    `A new eligible row appeared in your ${scope.name} queue (${scope.table} ${scope.key} ${key}).`,
    "Do a READ-ONLY pre-check: verify it against the source systems you use (sign in if needed), using search fields only.",
    "Do not create, change, save or submit anything.",
    "Report: the details you verified, anything that does not match or blocks it, and the exact step-by-step execution plan you would follow once a person approves this specific case (which steps need approval).",
  ].join("\n");
  return `${base}\n\nRow (from ${scope.table}):\n${JSON.stringify(row, null, 2)}`;
}

async function notify(db, w, row, { title, body, eventKey, payload }) {
  if (!w.notify.length) return 0;
  const link = w.linkColumn && UUID.test(String(row?.[w.linkColumn] || "")) ? row[w.linkColumn] : null;
  const url = payload?.task_id ? `${ACTION_URL}?tab=tasks&task=${payload.task_id}` : ACTION_URL;
  const rows = w.notify.map((emp) => ({ event_key: eventKey, recipient_employee_id: emp, booking_id: link, title: clip(title, 200), body: clip(body, 1800), action_url: url, payload }));
  const { error } = await db.from("web_notification_inbox").upsert(rows, { onConflict: "event_key,recipient_employee_id,booking_id", ignoreDuplicates: true });
  if (error) console.warn("[watch] notify:", error.message);
  return error ? 0 : rows.length;
}

export function createQueueWatcher({ store, env = {}, log = console }) {
  const db = store.client;
  let watching = true;
  const allowed = scopeTables(env);

  async function createPrecheck(agent, w, scope, row, key, seenId, subject, what) {
    const { data: task, error: tErr } = await db.from("ai_os_tasks").insert({
      title: clip(`Pre-check (read-only): ${what}`, 190),
      instruction: precheckInstruction(agent, w, scope, row, key),
      kind: "task", agent_id: agent.id, priority: 6, max_attempts: 1,
      input: { read_only: true, subject, watch: { seen_id: seenId, scope: w.scope, row_key: key, table: scope.table } },
    }).select("id").single();
    if (tErr) { log.warn?.(`[watch] task: ${tErr.message}`); return null; }
    return task.id;
  }

  // Automatic booking ON: redo one stale or failed pre-check per pass (see precheckNeedsRefresh).
  async function refreshPrechecks(agent, stale) {
    if (!stale.length || !autoBookingOn(agent)) return 0;
    const hours = agent.access.workflow_authorization.automation?.hours;
    if (hours) {
      const { data: inHours, error } = await db.rpc("ai_os_within_hours", { p_hours: hours });
      if (error || inHours !== true) return 0;
    }
    // When was this agent's saved DMS login last changed (by a person)?
    const credNames = [...new Set([agent.access?.browser?.login?.credential, ...((agent.access?.browser?.credentials) || [])].filter((n) => typeof n === "string" && n))];
    let loginUpdatedAt = NaN;
    if (credNames.length) {
      const { data: creds } = await db.from("ai_os_credentials").select("name,updated_at").in("name", credNames);
      for (const c of creds || []) { const t = Date.parse(c.updated_at); if (Number.isFinite(t) && !(t <= loginUpdatedAt)) loginUpdatedAt = t; }
    }
    // One sign-in test at a time: after the login is updated, only one held
    // pre-check is redone; if the DMS rejects the login again, none are until
    // the next update (repeated failed sign-ins can lock the Tata account).
    if (Number.isFinite(loginUpdatedAt)) {
      const { data: since } = await db.from("ai_os_tasks").select("status,output,error").eq("agent_id", agent.id)
        .gt("created_at", new Date(loginUpdatedAt).toISOString()).limit(50);
      if (!loginRetryAllowed(since || [])) loginUpdatedAt = NaN;
    }
    for (const { w, scope, row, key, fp } of stale) {
      const { data: tasks } = await db.from("ai_os_tasks").select("id,status,output,error,created_at,finished_at")
        .eq("agent_id", agent.id).eq("input->>read_only", "true").eq("input->watch->>scope", w.scope).eq("input->watch->>row_key", key)
        .order("created_at", { ascending: false }).limit(SESSION_RETRIES_A_DAY + 1);
      const last = tasks?.[0];
      if (!last) continue;
      const recentCount = (tasks || []).filter((t) => Date.now() - (Date.parse(t.created_at) || 0) < 86_400_000).length;
      const { data: used } = await db.from("ai_os_live_approvals").select("task_id").eq("precheck_id", last.id).limit(1);
      let liveRun = null;
      if (used?.length) ({ data: liveRun } = await db.from("ai_os_tasks").select("id,status,output,error,created_at,finished_at").eq("id", used[0].task_id).maybeSingle());
      if (!precheckNeedsRefresh(last, { used: !!used?.length, recentCount, liveRun, loginUpdatedAt })) continue;
      const { data: seen } = await db.from("ai_os_watch_seen").select("id").eq("agent_id", agent.id).eq("scope", w.scope).eq("row_key", key).eq("fingerprint", fp).limit(1);
      if (!seen?.length) continue;
      const what = describeRow(row, w, key);
      const subject = w.subjectColumn && row[w.subjectColumn] ? `${w.subjectPrefix}:${String(row[w.subjectColumn]).trim()}` : `${scope.table}:${key}`;
      const taskId = await createPrecheck(agent, w, scope, row, key, seen[0].id, subject, what);
      if (!taskId) continue;
      await db.from("ai_os_watch_seen").update({ task_id: taskId, result_notified_at: null }).eq("id", seen[0].id);
      await store.log({ actor_type: "runner", actor_agent: agent.id, action: "queue.precheck_refreshed", entity_type: scope.table, entity_id: key, summary: clip(`${agent.name}: pre-check for ${w.scope} row ${key} redone (${refreshReason(last, liveRun)})`, 480) });
      return 1;
    }
    return 0;
  }

  async function scanAgent(agent) {
    const out = { found: 0, lifted: 0 };
    const stale = [];
    for (const w of watchConfigs(agent)) {
      const raw = (agent.access?.data_scopes || []).find((s) => s?.name === w.scope);
      if (!raw) continue;
      const { scope, error } = normaliseScope(raw, allowed);
      if (error) { log.warn?.(`[watch] ${agent.name}/${w.scope}: ${error}`); continue; }
      const cols = [...new Set([scope.key, ...scope.columns, ...w.fingerprintColumns, ...(w.linkColumn ? [w.linkColumn] : []), ...(w.subjectColumn ? [w.subjectColumn] : [])])].join(",");
      const { data: rows, error: qErr } = await applyFilters(db.from(scope.table).select(cols), scope).order(scope.orderBy, { ascending: true }).limit(200);
      if (qErr) { log.warn?.(`[watch] ${agent.name}/${w.scope}: ${qErr.message}`); continue; }
      if (!rows?.length) continue;
      const { data: holds } = await db.from("ai_os_queue_holds").select("id,row_key,kind,snapshot").eq("agent_id", agent.id).eq("scope", w.scope).eq("active", true);
      const byKey = new Map((holds || []).map((h) => [String(h.row_key), h]));
      for (const row of rows) {
        const key = String(row[scope.key]);
        const hold = byKey.get(key);
        if (hold && holdApplies(hold, row)) continue;
        if (hold) {
          // The row changed since it was held (e.g. a new opportunity or VC): lift the hold.
          await db.from("ai_os_queue_holds").update({ active: false, lifted_at: new Date().toISOString(), lifted_reason: `row changed: now ${JSON.stringify(Object.fromEntries(Object.keys(hold.snapshot || {}).map((c) => [c, row[c] ?? null])))}`.slice(0, 300) }).eq("id", hold.id).eq("active", true);
          await store.log({ actor_type: "runner", actor_agent: agent.id, action: "queue.hold_lifted", entity_type: scope.table, entity_id: key, summary: `${agent.name}: hold on ${w.scope} row ${key} lifted (the row changed)` });
          out.lifted++;
        }
        const fp = rowFingerprint(key, row, w.fingerprintColumns);
        const { data: seen, error: sErr } = await db.from("ai_os_watch_seen")
          .upsert({ agent_id: agent.id, scope: w.scope, row_key: key, fingerprint: fp, row_data: row }, { onConflict: "agent_id,scope,row_key,fingerprint", ignoreDuplicates: true })
          .select("id");
        if (sErr) { log.warn?.(`[watch] seen: ${sErr.message}`); continue; }
        if (!seen?.length) { if (w.precheck) stale.push({ w, scope, row, key, fp }); continue; } // already handled (by us or another server)
        out.found++;
        const what = describeRow(row, w, key);
        const subject = w.subjectColumn && row[w.subjectColumn] ? `${w.subjectPrefix}:${String(row[w.subjectColumn]).trim()}` : `${scope.table}:${key}`;
        const taskId = w.precheck ? await createPrecheck(agent, w, scope, row, key, seen[0].id, subject, what) : null;
        if (!autoBookingOn(agent)) await notify(db, w, row, {
          eventKey: `ai_os.watch.found:${agent.id}:${w.scope}:${key}:${fp}`,
          title: `${agent.name}: new item to check — ${what}`,
          body: `A new eligible row (${scope.table} ${key}) appeared in ${agent.name}'s ${w.scope} queue. ${taskId ? "A read-only pre-check is running now; nothing will be created or changed until you approve this specific case." : "Nothing will be done until you approve it."}`,
          payload: { kind: "ai_os_watch_found", agent_id: agent.id, scope: w.scope, row_key: key, subject, task_id: taskId },
        });
        await db.from("ai_os_watch_seen").update({ task_id: taskId, notified_at: new Date().toISOString(), ...(taskId ? {} : { result_notified_at: new Date().toISOString() }) }).eq("id", seen[0].id);
        await store.log({ actor_type: "runner", actor_agent: agent.id, action: "queue.found", entity_type: scope.table, entity_id: key, summary: clip(`${agent.name}: new eligible ${w.scope} row ${key} (${what})${taskId ? "; read-only pre-check queued" : ""}`, 480) });
      }
    }
    out.refreshed = await refreshPrechecks(agent, stale).catch((err) => { log.warn?.(`[watch] refresh ${agent.name}: ${err.message}`); return 0; });
    return out;
  }

  // Tell people how each pre-check ended (its report and proposed plan).
  async function reportResults(agents) {
    const byId = new Map(agents.map((a) => [a.id, a]));
    const { data: open } = await db.from("ai_os_watch_seen").select("id,agent_id,scope,row_key,fingerprint,row_data,task_id").in("agent_id", [...byId.keys()]).not("task_id", "is", null).is("result_notified_at", null).limit(50);
    let sent = 0;
    for (const s of open || []) {
      const { data: task } = await db.from("ai_os_tasks").select("id,status,output,error,title").eq("id", s.task_id).maybeSingle();
      if (task && !TERMINAL.has(task.status)) continue;
      const agent = byId.get(s.agent_id);
      const w = watchConfigs(agent).find((x) => x.scope === s.scope);
      const ready = task?.status === "completed" && /^VERDICT:\s*READY/i.test(verdictOf(task.output) || "");
      // With Automatic booking ON a READY pre-check simply starts (and is
      // reported when it finishes); only holds and failures need the owner now.
      if (w && !(ready && autoBookingOn(agent))) {
        const ok = task?.status === "completed";
        await notify(db, w, s.row_data, {
          eventKey: `ai_os.watch.result:${s.agent_id}:${s.scope}:${s.row_key}:${s.fingerprint}`,
          title: `${agent.name}: pre-check ${ok ? "ready for your review" : task ? task.status : "missing"} — ${describeRow(s.row_data, w, s.row_key)}`,
          body: ok ? `${clip(task.output || "(no report)", 1500)}\n\nTo run it live, open this task and press "Approve live run". Nothing is created until you do.` : `The read-only pre-check ${task ? `${task.status}: ${clip(task.error || "", 600)}` : "no longer exists"}. Nothing was changed.`,
          payload: { kind: "ai_os_watch_result", agent_id: s.agent_id, scope: s.scope, row_key: s.row_key, task_id: s.task_id, status: task?.status || "missing" },
        });
      }
      await db.from("ai_os_watch_seen").update({ result_notified_at: new Date().toISOString() }).eq("id", s.id);
      sent++;
    }
    return sent;
  }

  // Automatic booking: start the next READY pre-check (the database checks the
  // switch, hours, one-at-a-time, holds, ledger and payment rule).
  async function autoStart(agents) {
    let started = 0;
    for (const agent of agents.filter(autoBookingOn)) {
      const { data: taskId, error } = await db.rpc("ai_os_auto_live_run", { p_agent: agent.id });
      if (error) { log.warn?.(`[watch] auto ${agent.name}: ${error.message}`); continue; }
      if (!taskId) continue;
      started++;
      const w = watchConfigs(agent)[0];
      const { data: t } = await db.from("ai_os_tasks").select("id,title").eq("id", taskId).maybeSingle();
      if (w) await notify(db, w, {}, {
        eventKey: `ai_os.auto.started:${taskId}`,
        title: `${agent.name}: automatic booking started — ${clip(String(t?.title || "").replace(/^AUTO:\s*/, ""), 120)}`,
        body: "Automatic booking is ON, so this READY booking started by itself. Watch it live in AI OS → Browser; you can pause, take over or stop it.",
        payload: { kind: "ai_os_auto_started", agent_id: agent.id, task_id: taskId },
      });
    }
    return started;
  }

  // Booking recovery: a live run that failed (stalled, crashed, timed out) is
  // resumed once it is safe: the database checks the agent's recovery
  // settings, the resume limit and that no other live run is open, and the new
  // run starts by checking the DMS and the CRM (see ai_os_booking_resume_brief).
  async function autoResume(agents) {
    let resumed = 0;
    for (const agent of agents.filter((a) => workflowPolicy(a)?.recovery?.autoResume)) {
      const { data: taskId, error } = await db.rpc("ai_os_auto_resume_live_runs", { p_agent: agent.id });
      if (error) { log.warn?.(`[watch] resume ${agent.name}: ${error.message}`); continue; }
      if (taskId) resumed++;
    }
    return resumed;
  }

  // A live run that finished without completing its row (the agent stopped on
  // a GrokBot hold condition such as a wrong VC) holds that row, so it is not
  // left in limbo and nothing waits on it; the hold lifts by GrokBot's rule
  // when the row changes (fingerprint columns) or the owner lifts it. A stop
  // caused by a DMS session conflict is not held: it is looked at again
  // automatically (sessionStoppedRun).
  async function holdStoppedRun(agent, r, task) {
    if (!r.row_key || isSessionBusy(task.output, task.error)) return false;
    const w = watchConfigs(agent)[0];
    const raw = w && (agent.access?.data_scopes || []).find((s) => s?.name === w.scope);
    if (!raw) return false;
    const { scope, error } = normaliseScope(raw, allowed);
    if (error) return false;
    const cols = [...new Set([scope.key, ...w.fingerprintColumns])].join(",");
    const { data: row, error: qErr } = await applyFilters(db.from(scope.table).select(cols), scope).eq(scope.key, r.row_key).maybeSingle();
    if (qErr || !row) return false; // completed (SO written) or no longer eligible
    const snapshot = Object.fromEntries(w.fingerprintColumns.map((c) => [c, row[c] ?? null]));
    const { error: hErr } = await db.from("ai_os_queue_holds").insert({
      agent_id: agent.id, scope: w.scope, row_key: String(r.row_key), kind: "hold", snapshot,
      reason: clip(`${r.source === "auto" ? "Automatic" : r.source === "recovery" ? "Resumed" : "Live"} booking stopped before completion: ${String(task.output || "").replace(/\s+/g, " ")}`, 500),
    });
    if (hErr) { if (hErr.code !== "23505") log.warn?.(`[watch] hold: ${hErr.message}`); return false; } // 23505: already held
    await store.log({ actor_type: "runner", actor_agent: agent.id, action: "queue.held", entity_type: scope.table, entity_id: String(r.row_key), summary: clip(`${agent.name}: ${w.scope} row ${r.row_key} held (the booking stopped before completion); the queue continues with the next booking`, 480) });
    return true;
  }

  // Tell people how each live run (approved or automatic) ended.
  async function reportLiveRuns(agents) {
    const byId = new Map(agents.map((a) => [a.id, a]));
    const { data: rows } = await db.from("ai_os_live_approvals").select("task_id,agent_id,subject,source,row_key").in("agent_id", [...byId.keys()]).is("notified_at", null).limit(20);
    let sent = 0;
    for (const r of rows || []) {
      const { data: task } = await db.from("ai_os_tasks").select("id,status,output,error,title").eq("id", r.task_id).maybeSingle();
      if (task && !TERMINAL.has(task.status)) continue;
      const agent = byId.get(r.agent_id);
      const w = watchConfigs(agent)[0];
      if (task?.status === "completed") await holdStoppedRun(agent, r, task).catch((err) => log.warn?.(`[watch] hold ${agent.name}: ${err.message}`));
      if (w) {
        const ok = task?.status === "completed";
        await notify(db, w, {}, {
          eventKey: `ai_os.live.result:${r.task_id}`,
          title: `${agent.name}: ${r.source === "auto" ? "automatic" : r.source === "recovery" ? "resumed" : "live"} booking ${ok ? "finished" : task ? task.status : "missing"} — ${r.subject}`,
          body: ok ? clip(task.output || "(no report)", 1800) : `${task ? `${task.status}: ${clip(task.error || task.output || "", 900)}` : "The task no longer exists."}\n${task?.status === "failed" && workflowPolicy(agent)?.recovery?.autoResume
            ? "If it is safe, it resumes by itself in about 2 minutes: the new run first checks the DMS and the CRM and never repeats a step whose outcome is uncertain. Otherwise you are told that it needs you."
            : "Nothing is retried automatically. Check the transaction ledger and the DMS before deciding."}`,
          payload: { kind: "ai_os_live_result", agent_id: r.agent_id, task_id: r.task_id, status: task?.status || "missing" },
        });
      }
      await db.from("ai_os_live_approvals").update({ notified_at: new Date().toISOString() }).eq("task_id", r.task_id);
      sent++;
    }
    return sent;
  }

  return {
    // Whether any agent had a queue to watch at the last tick (true before the first).
    get watching() { return watching; },
    async tick() {
      if (!db) return { found: 0, lifted: 0, results: 0 };
      const agents = (await store.listAgents()).filter((a) => watchConfigs(a).length);
      watching = agents.length > 0;
      const total = { found: 0, lifted: 0, results: 0 };
      for (const a of agents) {
        try { const r = await scanAgent(a); total.found += r.found; total.lifted += r.lifted; if (r.refreshed) total.refreshed = (total.refreshed || 0) + r.refreshed; } catch (err) { log.warn?.(`[watch] ${a.name}: ${err.message}`); }
      }
      if (agents.length) total.results = await reportResults(agents).catch((err) => { log.warn?.(`[watch] results: ${err.message}`); return 0; });
      if (agents.length) total.live = await reportLiveRuns(agents).catch((err) => { log.warn?.(`[watch] live results: ${err.message}`); return 0; });
      if (agents.length) total.resumed = await autoResume(agents).catch((err) => { log.warn?.(`[watch] resume: ${err.message}`); return 0; });
      if (agents.length) total.auto = await autoStart(agents).catch((err) => { log.warn?.(`[watch] auto: ${err.message}`); return 0; });
      return total;
    },
  };
}
