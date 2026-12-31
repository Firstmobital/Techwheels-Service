// Runs on the agent host next to the browser host. It bridges staff actions in
// AI OS (ai_os_browser_commands) to the agents' browsers and publishes the live
// view (a screenshot in storage) and session state (ai_os_browser_sessions).
// Only this process holds Supabase credentials; the browser host holds none.
import { createBrowserClient } from "./client.js";
import { browserPolicy } from "../tools/browser.js";
import { browserSessionId } from "../dmsBrowser.js";

const BUCKET = "ai-os-agent-files";
const HUMAN_ACTIONS = { goto: "goto", click: "click", type: "type", press: "press", scroll: "scroll", back: "back" };

export function createBrowserSupervisor({ db, conf, hostId = null, clientFactory = createBrowserClient, now = () => new Date() }) {
  const client = clientFactory(conf);
  let agents = new Map();
  let agentsAt = 0;
  let lastSync = 0;
  let lastLook = 0;
  let watchers = new Map(); // agent id → ms until which someone watches its browser
  const written = new Map(); // agent id → the state sync() last saved
  let writtenAt = 0;
  let unusedAt = 0;
  let openBefore = new Set(); // browsers open at the last sync
  const LOOK_EVERY_MS = 15_000; // in case a signal was lost
  const REWRITE_EVERY_MS = 60_000;
  const UNUSED_AFTER_MS = 30_000;
  const SOON_MS = 5 * 60_000; // work planned this soon keeps the browser open

  async function agent(id) {
    if (Date.now() - agentsAt > 30_000) {
      const { data } = await db.from("ai_control_agent_registry").select("id,name,access").eq("archived", false);
      agents = new Map((data || []).map((a) => [a.id, a]));
      agentsAt = Date.now();
    }
    return agents.get(id) || null;
  }

  // The employees of one DMS login share one browser (browserSessionId): the live view, takeover and clean-up of every
  // one of them mean that browser, never a second one that would sign in beside it.
  const browserOf = async (agentId) => { const a = await agent(agentId); return a ? browserSessionId(a) : agentId; };
  const usersOf = async (sessionId) => { await agent(""); return [...agents.values()].filter((a) => browserPolicy(a).allowedHosts.length && browserSessionId(a) === sessionId); };

  const upsertSession = (agentId, patch) => {
    written.delete(agentId);
    return db.from("ai_os_browser_sessions").upsert({ agent_id: agentId, ...patch, host_id: hostId, updated_at: now().toISOString() }, { onConflict: "agent_id" });
  };

  async function finish(cmd, status, result, extraArgs) {
    const patch = { status, result: String(result || "").slice(0, 500), done_at: now().toISOString() };
    if (extraArgs) patch.args = extraArgs;
    await db.from("ai_os_browser_commands").update(patch).eq("id", cmd.id);
  }

  async function runCommand(cmd) {
    const a = await agent(cmd.agent_id);
    if (!a) return finish(cmd, "error", "Unknown or archived agent");
    const policy = browserPolicy(a);
    if (!policy.allowedHosts.length) return finish(cmd, "error", "This agent has no browser configured (allowed sites)");
    const args = cmd.args || {};
    const id = cmd.agent_id;
    const sid = browserSessionId(a);
    // Typed text is not kept in the command log once it has been used.
    const redacted = cmd.kind === "type" ? { length: String(args.text || "").length, redacted: true } : undefined;
    try {
      let msg = "ok";
      if (cmd.kind === "open") {
        const r = await client.open(sid, { url: args.url || policy.startUrl || undefined, allowedHosts: policy.allowedHosts, actor: "human" });
        msg = `${r.title || ""} ${r.url || ""}`.trim();
      } else if (cmd.kind === "takeover") {
        await client.open(sid, { allowedHosts: policy.allowedHosts, actor: "human" });
        await client.control(sid, "human");
        await upsertSession(id, { status: "open", controller: "human", controlled_by: cmd.created_by, recording: [] });
        msg = "You have control";
      } else if (cmd.kind === "release") {
        const rec = await client.recording(sid).catch(() => ({ steps: [] }));
        await client.control(sid, "agent").catch(() => {});
        await upsertSession(id, { controller: "agent", controlled_by: null, recording: rec.steps || [] });
        msg = `Handed back to the agent (${(rec.steps || []).length} steps recorded)`;
      } else if (cmd.kind === "reset") {
        await client.reset(sid);
        await upsertSession(id, { status: "closed", controller: "agent", controlled_by: null, url: null, title: null, recording: [], dialogs: [] });
        msg = "Browser profile cleared (signed out)";
      } else if (cmd.kind === "close") {
        await client.close(sid);
        await upsertSession(id, { status: "closed" });
        msg = "Browser closed (profile kept)";
      } else if (cmd.kind === "fill_credential") {
        if (!policy.credentials.includes(args.credential)) throw new Error("That credential is not assigned to this agent's browser");
        const { data, error } = await db.rpc("ai_os_credential_for_agent", { p_name: args.credential, p_agent_id: id });
        const cred = Array.isArray(data) ? data[0] : data;
        if (error || !cred) throw new Error("Credential unavailable for this agent");
        const field = args.field === "username" ? "username" : "password";
        const value = field === "username" ? cred.username : cred.secret;
        if (!value) throw new Error(`No ${field} saved`);
        const r = await client.act(sid, { action: "fill_secret", value, field, label: args.credential, secretHosts: cred.allowed_hosts, ...(args.ref ? { ref: args.ref } : {}) }, "human");
        msg = r.note || `Filled ${field}`;
      } else if (HUMAN_ACTIONS[cmd.kind]) {
        const body = { action: HUMAN_ACTIONS[cmd.kind] };
        if (cmd.kind === "goto") body.url = String(args.url || "");
        if (cmd.kind === "click") Object.assign(body, { x: Number(args.x), y: Number(args.y), double: !!args.double, acceptDialog: !!args.accept_dialog });
        if (cmd.kind === "type") body.text = String(args.text || "");
        if (cmd.kind === "press") Object.assign(body, { key: String(args.key || ""), acceptDialog: !!args.accept_dialog });
        if (cmd.kind === "scroll") Object.assign(body, { dy: Number(args.dy) || 600, x: args.x, y: args.y });
        const r = await client.act(sid, body, "human");
        msg = `${r.note ? `${r.note} ` : ""}${r.title || ""}`.trim() || "ok";
        const rec = await client.recording(sid).catch(() => null);
        if (rec) await upsertSession(id, { recording: rec.steps || [] });
      }
      await finish(cmd, "done", msg, redacted);
      await publish(id, true).catch(() => {});
    } catch (err) {
      await finish(cmd, "error", String(err.message || err).split("\n")[0], redacted);
    }
  }

  async function commands() {
    const { data } = await db.from("ai_os_browser_commands").select("*").eq("status", "pending").order("id", { ascending: true }).limit(20);
    let ran = 0;
    for (const cmd of data || []) {
      // Claim it so a second supervisor never runs it twice.
      const { data: claimed } = await db.from("ai_os_browser_commands").update({ status: "running" }).eq("id", cmd.id).eq("status", "pending").select("id");
      if (claimed?.length) { ran++; await runCommand(cmd); }
    }
    return ran;
  }

  // Live view: a fresh screenshot for sessions someone is watching.
  async function publish(id, force = false) {
    const sid = await browserOf(id);
    const st = await client.status(sid).catch(() => ({ open: false }));
    if (!st.open) { await upsertSession(id, { status: "closed" }); return; }
    const img = await client.screenshot(sid);
    const path = `browser/${id}/live.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, img, { contentType: "image/jpeg", upsert: true, cacheControl: "0" });
    if (error) throw new Error(error.message);
    await upsertSession(id, { status: "open", url: st.url || null, controller: st.controller, dialogs: st.dialogs || [], screenshot_path: path, screenshot_at: now().toISOString(), last_error: null, ...(force ? {} : {}) });
  }

  // Only sessions someone is watching are refreshed (every tick). Opening the
  // live view sends a signal, so its first picture is taken at once.
  async function live(look = true) {
    if (look) {
      const { data, error } = await db.from("ai_os_browser_sessions").select("agent_id,watch_until").gt("watch_until", now().toISOString());
      if (!error) watchers = new Map((data || []).map((r) => [r.agent_id, Date.parse(r.watch_until)]));
    }
    const ids = [...watchers].filter(([, until]) => until > now().getTime()).map(([id]) => id);
    for (const id of ids) {
      await publish(id).catch(async (err) => { await upsertSession(id, { last_error: String(err.message).slice(0, 300) }); });
    }
    return ids.length;
  }

  // Keeps session rows in step with the browser host (open/closed, page, controller):
  // a row is written when it changed, and all of them are compared once a minute.
  async function sync() {
    if (Date.now() - lastSync < 10_000) return;
    lastSync = Date.now();
    const health = await client.health();
    const open = new Map((health.sessions || []).map((s) => [s.id, s]));
    const all = Date.now() - writtenAt >= REWRITE_EVERY_MS;
    if (all) { written.clear(); writtenAt = Date.now(); }
    let gone = all;
    for (const id of openBefore) if (!open.has(id)) gone = true;
    openBefore = new Set(open.keys());
    for (const s of open.values()) for (const a of await usersOf(s.id)) {
      const patch = { status: "open", url: s.url || null, controller: s.controller, dialogs: s.dialogs || [] };
      const key = JSON.stringify(patch);
      if (written.get(a.id) === key) continue;
      const res = await upsertSession(a.id, patch);
      if (!res?.error) written.set(a.id, key);
    }
    if (gone) {
      const { data } = await db.from("ai_os_browser_sessions").select("agent_id").eq("status", "open");
      for (const row of data || []) if (!open.has(await browserOf(row.agent_id))) await upsertSession(row.agent_id, { status: "closed", controller: "agent" });
    }
    if (Date.now() - unusedAt >= UNUSED_AFTER_MS / 2) { unusedAt = Date.now(); await closeUnused([...open.values()]); }
  }

  // A browser with no work left is closed (the profile and sign-in cookies are
  // kept on disk). It stays open while a person controls or watches it, while the
  // agent has work now or waits for an approval, after a failed run (the retry
  // continues on that page) and for agents with access.browser.keep_open.
  async function closeUnused(sessions) {
    const idle = sessions.filter((s) => s.controller !== "human" && Date.now() - Date.parse(s.lastActive) >= UNUSED_AFTER_MS);
    for (const s of idle) {
      const users = await usersOf(s.id);
      if (!users.length || users.some((a) => a.access?.browser?.keep_open === true)) continue;
      const ids = users.map((a) => a.id);
      const nowIso = now().toISOString();
      const [watched, work, last] = await Promise.all([
        db.from("ai_os_browser_sessions").select("agent_id").in("agent_id", ids).gt("watch_until", nowIso),
        db.from("ai_os_tasks").select("id,status,not_before").in("agent_id", ids).in("status", ["queued", "running", "awaiting_approval", "waiting"]).limit(50),
        db.from("ai_os_tasks").select("status").in("agent_id", ids).in("status", ["completed", "failed", "cancelled"]).order("finished_at", { ascending: false, nullsFirst: false }).limit(1),
      ]);
      if (watched.error || work.error || last.error) continue; // not sure: leave it open
      if (watched.data?.length || last.data?.[0]?.status === "failed") continue;
      if ((work.data || []).some((t) => t.status !== "queued" || !t.not_before || Date.parse(t.not_before) <= Date.now() + SOON_MS)) continue;
      await client.close(s.id);
      for (const id of ids) await upsertSession(id, { status: "closed", controller: "agent" });
    }
  }

  return {
    get watched() { return [...watchers.values()].some((until) => until > now().getTime()); },
    // look: read the database for commands and watchers (a signal came, or
    // signals do not work). Returns whether anyone is using or watching a browser.
    async tick({ look = true } = {}) {
      const read = look || Date.now() - lastLook >= LOOK_EVERY_MS;
      if (read) lastLook = Date.now();
      let ran = 0;
      if (read) for (let n = 1; n;) { n = await commands(); ran += n; }
      const shown = await live(read);
      await sync();
      return ran > 0 || shown > 0;
    },
    commands, live, sync, publish,
  };
}
