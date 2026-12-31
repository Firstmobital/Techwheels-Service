// Browser & Credentials: each AI employee's own persistent browser on the
// Oracle agent host. Watch it live, take control (click / type / keys), teach a
// skill by demonstration, and manage the credential vault. Passwords are typed
// into a password box, saved to Supabase Vault and never shown again.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Eye, Hand, KeyRound, RotateCcw, Save, Undo2 } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtTime, rpc, useQuery } from "../../../lib/aiOs/api";
import { parseCsvList } from "../../../lib/aiOs/constants";
import { useAiOs } from "./context";
import { Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, ListInput, SectionHeader, Select, Tabs, Textarea, useAction } from "./ui";

const VIEWPORT = { width: 1366, height: 820 };
const BUCKET = "ai-os-agent-files";

export default function BrowserSection() {
  const [tab, setTab] = useState("live");
  return (
    <div>
      <SectionHeader title="Browser & Credentials" subtitle="Each AI employee has its own signed-in browser on the Oracle server. Watch it, take control, teach it, and keep its passwords in the vault." />
      <Tabs tabs={[["live", "Live browser"], ["credentials", "Credential vault"]]} value={tab} onChange={setTab} />
      <div className="mt-4">{tab === "live" ? <LiveBrowser /> : <Credentials />}</div>
    </div>
  );
}

function browserAgents(agents) {
  return agents.filter((a) => (a.access?.browser?.allowed_hosts || []).length);
}

function LiveBrowser() {
  const { agents, rights, params } = useAiOs();
  const list = browserAgents(agents);
  const [agentId, setAgentId] = useState(() => (list.some((a) => a.id === params?.get("agent")) ? params.get("agent") : list[0]?.id) || "");
  const agent = agents.find((a) => a.id === agentId);
  const sessQ = useQuery(() => agentId ? supabase.from("ai_os_browser_sessions").select("*").eq("agent_id", agentId).maybeSingle() : Promise.resolve({ data: null }), [agentId], { pollMs: 1500, enabled: !!agentId });
  const cmdQ = useQuery(() => agentId ? supabase.from("ai_os_browser_commands").select("id,kind,status,result,created_at").eq("agent_id", agentId).order("id", { ascending: false }).limit(8) : Promise.resolve({ data: [] }), [agentId], { pollMs: 3000, enabled: !!agentId });
  const s = sessQ.data;
  const human = s?.controller === "human";
  const { busy, error, run } = useAction();
  const [signed, setSigned] = useState({ url: "", at: 0 });
  const [text, setText] = useState("");

  // Keep the live picture refreshing while this page is open and visible: a
  // forgotten background tab must not keep the AI server awake.
  useEffect(() => {
    if (!agentId) return undefined;
    const ping = () => { if (document.visibilityState === "visible") void supabase.rpc("ai_os_browser_watch", { p_agent_id: agentId }).then(() => {}); };
    ping();
    const t = setInterval(ping, 20_000);
    document.addEventListener("visibilitychange", ping);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", ping); };
  }, [agentId]);
  useEffect(() => {
    if (!s?.screenshot_path || Date.now() - signed.at < 50_000) return;
    supabase.storage.from(BUCKET).createSignedUrl(s.screenshot_path, 120).then(({ data }) => data?.signedUrl && setSigned({ url: data.signedUrl, at: Date.now() }));
  }, [s?.screenshot_path, s?.screenshot_at, signed.at]);

  const cmd = (kind, args = {}) => run(async () => { await rpc("ai_os_browser_command", { p_agent_id: agentId, p_kind: kind, p_args: args }); await Promise.all([sessQ.reload(), cmdQ.reload()]); });
  const onImageClick = (e) => {
    if (!human || !rights.approve) return;
    const r = e.currentTarget.getBoundingClientRect();
    cmd("click", { x: Math.round(((e.clientX - r.left) * VIEWPORT.width) / r.width), y: Math.round(((e.clientY - r.top) * VIEWPORT.height) / r.height), double: e.detail === 2 });
  };
  const creds = agent?.access?.browser?.credentials || [];

  if (!list.length) return <Empty>No AI employee has a browser yet. Give one allowed sites under its browser settings (below, once selected) or via its configuration.</Empty>;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} options={list.map((a) => [a.id, a.name])} />
          {s ? <Badge tone={s.status === "open" ? "green" : "gray"}>{s.status === "open" ? "Browser open" : "Browser closed"}</Badge> : <Badge>Not started</Badge>}
          {human ? <Badge tone="amber">You are in control</Badge> : <Badge tone="blue">Agent in control</Badge>}
          {s?.screenshot_at && <span className="text-xs text-slate-500">Picture {fmtTime(s.screenshot_at)}</span>}
        </div>
        <ErrorText>{error || sessQ.error || s?.last_error}</ErrorText>
        <Card className="p-2">
          <div className="mb-1 truncate font-mono text-xs text-slate-500">{s?.url || "—"}</div>
          {s?.screenshot_path && signed.url ? (
            <img alt="Live view of the agent's browser" src={`${signed.url}&v=${encodeURIComponent(s.screenshot_at || "")}`}
              onClick={onImageClick} className={`w-full rounded border ${human && rights.approve ? "cursor-crosshair" : ""}`} style={{ aspectRatio: `${VIEWPORT.width}/${VIEWPORT.height}` }} />
          ) : <Empty>No picture yet. Open the browser to start it.</Empty>}
          {(s?.dialogs || []).length > 0 && <div className="mt-2 text-xs text-slate-600">Dialogs: {s.dialogs.slice(-3).map((d) => `${d.action} “${d.message}”`).join(" · ")}</div>}
        </Card>
        {rights.approve && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => cmd("open")}><Eye size={16} /> Open browser</Button>
            {!human ? <Button variant="primary" disabled={busy} onClick={() => cmd("takeover")}><Hand size={16} /> Take control</Button>
              : <Button variant="primary" disabled={busy} onClick={() => cmd("release")}><Undo2 size={16} /> Hand back to agent</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => cmd("close")}>Close (stay signed in)</Button>
            <Button variant="ghost" disabled={busy} onClick={() => window.confirm("Clear this browser's profile? It will be signed out of every site.") && cmd("reset")}><RotateCcw size={16} /> Reset profile</Button>
          </div>
        )}
        {human && rights.approve && (
          <Card className="space-y-2 p-3">
            <div className="text-sm font-medium">You are driving. Click on the picture to click in the browser.</div>
            <div className="flex flex-wrap gap-2">
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Text to type into the focused field (not passwords)" className="min-w-[260px] flex-1" autoComplete="off" />
              <Button disabled={busy || !text} onClick={() => { cmd("type", { text }); setText(""); }}>Type</Button>
              {["Enter", "Tab", "Escape", "Backspace"].map((k) => <Button key={k} variant="ghost" disabled={busy} onClick={() => cmd("press", { key: k })}>{k}</Button>)}
              <Button variant="ghost" disabled={busy} onClick={() => cmd("scroll", { dy: -600 })}>Scroll up</Button>
              <Button variant="ghost" disabled={busy} onClick={() => cmd("scroll", { dy: 600 })}>Scroll down</Button>
            </div>
            {creds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <KeyRound size={16} /> Click into the field first, then:
                {creds.map((c) => (
                  <React.Fragment key={c}>
                    <Button variant="ghost" disabled={busy} onClick={() => cmd("fill_credential", { credential: c, field: "username" })}>Fill {c} user</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => cmd("fill_credential", { credential: c, field: "password" })}>Fill {c} password</Button>
                  </React.Fragment>
                ))}
              </div>
            )}
          </Card>
        )}
      </div>
      <div className="space-y-3">
        <Teach agentId={agentId} session={s} />
        <Card className="p-3">
          <div className="mb-2 text-sm font-medium">Recent actions</div>
          {(cmdQ.data || []).map((c) => (
            <div key={c.id} className="border-t py-1 text-xs">
              <span className="font-medium">{c.kind}</span> <Badge tone={c.status === "done" ? "green" : c.status === "error" ? "red" : "gray"}>{c.status}</Badge>
              <div className="text-slate-500">{c.result} · {fmtTime(c.created_at)}</div>
            </div>
          ))}
        </Card>
        {agent && <BrowserSettings agent={agent} />}
        {agent && <SafetyPanel agent={agent} />}
      </div>
    </div>
  );
}

// Teaching: the steps a person demonstrated while in control become a skill.
function Teach({ agentId, session }) {
  const { rights } = useAiOs();
  const steps = session?.recording || [];
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState("");
  return (
    <Card className="space-y-2 p-3">
      <div className="text-sm font-medium">Teach by demonstration</div>
      <p className="text-xs text-slate-500">Take control and do the task once. Your steps are recorded (passwords never are). Hand back, then save them as a skill the agent follows.</p>
      {steps.length ? <ol className="max-h-56 list-decimal overflow-auto pl-5 text-xs">{steps.map((st, i) => <li key={i}>{st.step}</li>)}</ol> : <div className="text-xs text-slate-400">No steps recorded yet.</div>}
      <ErrorText>{error}</ErrorText>
      {saved && <div className="text-xs text-green-700">{saved}</div>}
      {rights.create && steps.length > 0 && (
        <>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Skill title, e.g. Find an opportunity in EV DMS" />
          <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for the agent (when to use it, what to check)" />
          <Button variant="primary" disabled={busy || !title.trim()} onClick={() => run(async () => { await rpc("ai_os_browser_save_lesson", { p_agent_id: agentId, p_title: title, p_notes: notes }); setSaved(`Saved “${title}” to the agent's skills.`); setTitle(""); setNotes(""); })}><Save size={16} /> Save as skill</Button>
        </>
      )}
    </Card>
  );
}

// Where the agent's browser may go, which credentials it may fill, and which
// buttons it must never press or may press only with approval.
function BrowserSettings({ agent }) {
  const { rights, reloadAgents } = useAiOs();
  const credQ = useQuery(() => supabase.from("ai_os_credentials").select("name,label").order("name"), []);
  const b = agent.access?.browser || {};
  const [d, setD] = useState(() => ({
    allowed_hosts: b.allowed_hosts || [], start_url: b.start_url || "", credentials: b.credentials || [], deny_texts: b.deny_texts || [], approve_texts: b.approve_texts || [], approve_keys: b.approve_keys || [],
    free_fields: b.free_fields || [], query_fields: b.query_fields || [], edit_approval: b.edit_approval !== false, auto_recover: b.auto_recover !== false,
    txn_text: Object.entries(b.txn_actions || {}).map(([k, v]) => `${k}=${v}`).join(", "), login_credential: b.login?.credential || "",
  }));
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    const ops = new Set(agent.access?.operations || []);
    ops.add("browser_act");
    const { txn_text, login_credential, ...rest } = d;
    const txn_actions = Object.fromEntries(parseCsvList(txn_text).map((pair) => pair.split("=").map((x) => x.trim())).filter(([k, v]) => k && v));
    const browser = { ...b, ...rest, txn_actions, allowed_hosts: d.allowed_hosts.map((h) => h.toLowerCase()) };
    if (login_credential) browser.login = { credential: login_credential }; else delete browser.login;
    await rpc("ai_os_configure_agent", { p_agent: agent.id, p_config: { access: { ...(agent.access || {}), operations: [...ops], browser } } });
    if (reloadAgents) await reloadAgents();
    setOpen(false);
  });
  return (
    <Card className="p-3 text-xs">
      <div className="mb-1 flex items-center justify-between"><span className="text-sm font-medium">Browser settings</span>{rights.approve && <Button variant="ghost" onClick={() => setOpen(true)}>Edit</Button>}</div>
      <div>Sites: {(b.allowed_hosts || []).join(", ") || "—"}</div>
      <div>Credentials: {(b.credentials || []).join(", ") || "—"}</div>
      <div>Never click: {(b.deny_texts || []).join(", ") || "—"}</div>
      <div>Ask first: {(b.approve_texts || []).join(", ") || "—"}{(b.approve_keys || []).length ? ` · keys: ${b.approve_keys.join(", ")}` : ""}</div>
      <div>Record field edits: {b.edit_approval === false ? "free" : (b.approve_texts || []).length || b.edit_approval ? "ask first" : "free"}{(b.free_fields || []).length ? ` · search fields: ${b.free_fields.join(", ")}` : ""}{(b.query_fields || []).length ? ` · in search mode: ${b.query_fields.join(", ")}` : ""}</div>
      <div>Once per booking: {Object.entries(b.txn_actions || {}).map(([k, v]) => `${k} (${v})`).join(", ") || "—"}</div>
      <div>Frozen page: {b.auto_recover === false ? "report only" : `recover automatically${b.login?.credential ? `, sign in again with ${b.login.credential}` : ""}`}</div>
      <Drawer open={open} title={`${agent.name}: browser settings`} onClose={() => setOpen(false)} footer={<Button variant="primary" disabled={busy} onClick={save}>Save</Button>}>
        <ErrorText>{error}</ErrorText>
        <Field label="Allowed sites" hint="Host names, comma separated. The browser cannot open anything else."><ListInput value={d.allowed_hosts} onChange={(v) => setD({ ...d, allowed_hosts: v })} parse={parseCsvList} /></Field>
        <Field label="Start page"><Input value={d.start_url} onChange={(e) => setD({ ...d, start_url: e.target.value })} placeholder="https://…" /></Field>
        <Field label="Credentials it may fill"><CheckList options={(credQ.data || []).map((c) => [c.name, c.label || c.name])} value={d.credentials} onChange={(v) => setD({ ...d, credentials: v })} /></Field>
        <Field label="Never click (button text)"><ListInput value={d.deny_texts} onChange={(v) => setD({ ...d, deny_texts: v })} parse={parseCsvList} /></Field>
        <Field label="Ask a person before clicking (button text)"><ListInput value={d.approve_texts} onChange={(v) => setD({ ...d, approve_texts: v })} parse={parseCsvList} /></Field>
        <Field label="Ask a person before pressing (keys)" hint="Shortcuts that save or submit, e.g. Control+s."><ListInput value={d.approve_keys} onChange={(v) => setD({ ...d, approve_keys: v })} parse={parseCsvList} /></Field>
        <Field label="Typing into record fields" hint="Some applications (e.g. Siebel) save a changed field as soon as the page moves on, so editing a record field needs approval.">
          <Select value={d.edit_approval ? "ask" : "free"} onChange={(e) => setD({ ...d, edit_approval: e.target.value === "ask" })} options={[["ask", "Ask a person first (recommended)"], ["free", "Allowed without asking"]]} />
        </Field>
        <Field label="Search fields it may type into freely" hint="Exact field labels, e.g. Find, Starting with."><ListInput value={d.free_fields} onChange={(v) => setD({ ...d, free_fields: v })} parse={parseCsvList} /></Field>
        <Field label="Record fields it may use to search (Siebel query mode)" hint="Exact field labels, e.g. Registration Number. Typed without asking only while the form is empty and shows Go and Cancel; in an open record it still asks first."><ListInput value={d.query_fields} onChange={(v) => setD({ ...d, query_fields: v })} parse={parseCsvList} /></Field>
        <Field label="Steps allowed once per booking" hint="Button text=kind, e.g. Sales Order=sales_order, New Payment=payment. Only in supervised tasks, always approved, recorded in the ledger and never repeated."><Input value={d.txn_text} onChange={(e) => setD({ ...d, txn_text: e.target.value })} /></Field>
        <Field label="Sign in again with" hint="Used to recover a frozen page (the profile is cleared and it signs in from the vault)."><Select value={d.login_credential} onChange={(e) => setD({ ...d, login_credential: e.target.value })} options={[["", "—"], ...d.credentials.map((c) => [c, c])]} /></Field>
        <Field label="Frozen page"><Select value={d.auto_recover ? "auto" : "report"} onChange={(e) => setD({ ...d, auto_recover: e.target.value === "auto" })} options={[["auto", "Recover automatically"], ["report", "Stop and report"]]} /></Field>
      </Drawer>
    </Card>
  );
}

// Duplicate guards and queue holds: what the agent has already done once per
// booking (never repeated), steps whose outcome is unknown after a crash or
// recovery, who holds a shared login, and queue rows on hold.
function SafetyPanel({ agent }) {
  const { rights } = useAiOs();
  const ledgerQ = useQuery(() => supabase.from("ai_os_txn_ledger").select("id,subject,kind,status,detail,created_at,cleared_reason").eq("agent_id", agent.id).order("created_at", { ascending: false }).limit(20), [agent.id], { pollMs: 10000 });
  const holdsQ = useQuery(() => supabase.from("ai_os_queue_holds").select("id,scope,row_key,kind,reason,snapshot,created_at").eq("agent_id", agent.id).eq("active", true).order("row_key"), [agent.id], { pollMs: 30000 });
  const leaseQ = useQuery(() => supabase.from("ai_os_credential_leases").select("name,agent_id,expires_at").gt("expires_at", new Date().toISOString()), [agent.id], { pollMs: 15000 });
  const { busy, error, run } = useAction();
  const clear = (e) => {
    const reason = window.prompt(`Clear "${e.kind}" for ${e.subject}? Say what you checked (e.g. "verified in DMS: not created").`);
    if (reason) run(async () => { await rpc("ai_os_txn_clear", { p_id: e.id, p_reason: reason }); ledgerQ.reload?.(); });
  };
  const lift = (h) => {
    const reason = window.prompt(`Lift the ${h.kind} on ${h.scope} row ${h.row_key}?`, "lifted");
    if (reason) run(async () => { await rpc("ai_os_queue_lift", { p_hold_id: h.id, p_reason: reason }); holdsQ.reload?.(); });
  };
  const tone = { done: "green", unknown: "red", started: "amber", cleared: "gray" };
  const ledger = ledgerQ.data || [];
  const holds = holdsQ.data || [];
  return (
    <Card className="p-3 text-xs">
      <div className="mb-1 text-sm font-medium">Safety</div>
      <ErrorText>{error}</ErrorText>
      {(leaseQ.data || []).map((l) => <div key={l.name}>Login “{l.name}” in use by {l.agent_id === agent.id ? agent.name : "another AI employee"} until {fmtTime(l.expires_at)}</div>)}
      <div className="mt-2 font-medium">Done once per booking</div>
      {!ledger.length && <div className="text-slate-500">Nothing recorded yet.</div>}
      {ledger.map((e) => (
        <div key={e.id} className="flex items-center justify-between border-t py-1">
          <span>{e.kind} · {e.subject} <Badge tone={tone[e.status] || "gray"}>{e.status}</Badge> <span className="text-slate-500">{fmtTime(e.created_at)}</span></span>
          {rights.approve && e.status !== "cleared" && <Button variant="ghost" disabled={busy} onClick={() => clear(e)}>Clear</Button>}
        </div>
      ))}
      <div className="mt-2 font-medium">Queue holds ({holds.length})</div>
      {holds.map((h) => (
        <div key={h.id} className="flex items-center justify-between border-t py-1">
          <span>{h.scope} {h.row_key} <Badge tone={h.kind === "ignore" ? "gray" : "amber"}>{h.kind}</Badge> <span className="text-slate-500">{h.reason}</span></span>
          {rights.approve && <Button variant="ghost" disabled={busy} onClick={() => lift(h)}>Lift</Button>}
        </div>
      ))}
    </Card>
  );
}

function Credentials() {
  const { agents, rights } = useAiOs();
  const credQ = useQuery(() => supabase.from("ai_os_credentials").select("id,name,label,username,allowed_hosts,agent_ids,secret_set,last_used_at,last_used_by_agent,updated_at").order("name"), []);
  const [editing, setEditing] = useState(null);
  const { busy, error, run } = useAction();
  const agentName = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">Passwords are encrypted in Supabase Vault. Nobody can read them back here; only the agent's own browser can type them, and only on the sites listed. Saving a new password replaces the old one.</p>
      {rights.approve && <Button variant="primary" onClick={() => setEditing("new")}><KeyRound size={16} /> Add credential</Button>}
      <ErrorText>{error || credQ.error}</ErrorText>
      {(credQ.data || []).length === 0 ? <Empty>No credentials yet.</Empty> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Credential</th><th className="px-3">User</th><th className="px-3">Sites</th><th className="px-3">Agents</th><th className="px-3">Password</th><th className="px-3">Last used</th><th className="px-3" /></tr></thead>
            <tbody>
              {credQ.data.map((c) => (
                <tr key={c.id} className="border-t">
                  <td className="px-3 py-2 font-medium">{c.label || c.name}<div className="font-mono text-xs text-slate-500">{c.name}</div></td>
                  <td className="px-3">{c.username || "—"}</td>
                  <td className="px-3 text-xs">{c.allowed_hosts.join(", ")}</td>
                  <td className="px-3 text-xs">{c.agent_ids.map((id) => agentName.get(id) || "—").join(", ") || "—"}</td>
                  <td className="px-3">{c.secret_set ? <Badge tone="green">Saved</Badge> : <Badge tone="amber">Missing</Badge>}</td>
                  <td className="px-3 text-xs">{fmtTime(c.last_used_at)}</td>
                  <td className="px-3 text-right">{rights.approve && (
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" onClick={() => setEditing(c)}>Edit</Button>
                      <Button variant="ghost" disabled={busy} onClick={() => window.confirm(`Delete credential ${c.name}? Only its own saved password is removed.`) && run(async () => { await rpc("ai_os_credential_delete", { p_name: c.name }); await credQ.reload(); })}>Delete</Button>
                    </div>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {editing && <CredentialEditor credential={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await credQ.reload(); }} />}
    </div>
  );
}

function CredentialEditor({ credential, onClose, onSaved }) {
  const { agents } = useAiOs();
  const [d, setD] = useState(() => ({ name: credential?.name || "", label: credential?.label || "", username: credential?.username || "", allowed_hosts: credential?.allowed_hosts || [], agent_ids: credential?.agent_ids || [] }));
  const pw = useRef(null); // uncontrolled: the password never lives in React state
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    const secret = pw.current?.value || null;
    await rpc("ai_os_credential_save", { p_name: d.name.trim(), p_label: d.label, p_username: d.username, p_secret: secret, p_allowed_hosts: d.allowed_hosts, p_agent_ids: d.agent_ids });
    if (pw.current) pw.current.value = "";
    await onSaved();
  });
  return (
    <Drawer open title={credential ? `Credential: ${credential.name}` : "Add credential"} onClose={onClose} footer={<Button variant="primary" disabled={busy} onClick={save}>Save to vault</Button>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Name" hint="Lowercase, e.g. tata-service-dms"><Input value={d.name} disabled={!!credential} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
      <Field label="Label"><Input value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} placeholder="Tata service DMS" /></Field>
      <Field label="User ID"><Input value={d.username} onChange={(e) => setD({ ...d, username: e.target.value })} autoComplete="off" /></Field>
      <Field label={credential ? "New password (leave empty to keep the saved one)" : "Password"} hint="Encrypted in the vault. It is never shown again, not even to you.">
        <input ref={pw} type="password" autoComplete="new-password" className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
      </Field>
      <Field label="Sites where it may be used" hint="Host names, comma separated"><ListInput value={d.allowed_hosts} onChange={(v) => setD({ ...d, allowed_hosts: v })} parse={parseCsvList} /></Field>
      <Field label="AI employees that may use it"><CheckList options={agents.map((a) => [a.id, a.name])} value={d.agent_ids} onChange={(v) => setD({ ...d, agent_ids: v })} /></Field>
    </Drawer>
  );
}
