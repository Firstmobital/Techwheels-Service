// AI Providers → Self-Hosted AI / Ollama: our own inference servers. A server
// is a private address behind the Oracle AI gateway; adding another one needs
// no code. The browser never contacts a server: saving, checking and testing
// are done by the AI OS server on Oracle.
import React, { useMemo, useState } from "react";
import { KeyRound, Plus, Server } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, rpc, useQuery } from "../../../lib/aiOs/api";
import { seal } from "../../../lib/aiOs/seal";
import { hostOnline } from "../../../lib/aiOs/providerCatalog";
import { useAiOs } from "./context";
import { Badge, Button, Card, Drawer, ErrorText, Field, Input, Select, Toggle, useAction } from "./ui";

const HOST_ID = "oracle-inference";
const COLUMNS = "id,runtime,label,host_id,auth_method,status,status_detail,identity,is_default,last_checked_at,last_online_at,last_test_at,last_test_ok,last_test_detail,models,endpoint_url,server_kind,max_concurrency,request_timeout_seconds,max_retries,context_tokens,context_auto,server_info";
const KINDS = [["ollama", "Ollama"], ["vllm", "vLLM"], ["openai_compatible", "Other OpenAI-compatible server"]];
const secs = (ms) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)}s`);

function status(s) {
  if (s.status === "signed_out") return ["gray", "Switched off"];
  if (s.status === "pending") return ["blue", "Checking…"];
  if (s.status === "failed") return ["red", "Offline"];
  // Checked every minute: an old check means the checker itself has stopped.
  if (Date.now() - new Date(s.last_checked_at || 0).getTime() > 5 * 60_000) return ["amber", "Not checked lately"];
  return ["green", "Online"];
}

export default function InferenceServers({ hosts, agents, onOp }) {
  const { rights } = useAiOs();
  const serversQ = useQuery(() => supabase.from("ai_os_provider_accounts").select(COLUMNS).eq("runtime", "self_hosted").order("created_at"), [], { pollMs: 15000 });
  const perfQ = useQuery(() => supabase.from("ai_os_inference_performance").select("*").order("calls", { ascending: false }), [], { pollMs: 60000 });
  const [editing, setEditing] = useState(null);
  const host = hosts.find((h) => h.id === HOST_ID);
  const servers = serversQ.data || [];
  const perf = useMemo(() => { const m = {}; for (const p of perfQ.data || []) (m[p.account_id] ||= []).push(p); return m; }, [perfQ.data]);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-800">Self-Hosted AI / Ollama <span className="font-normal text-slate-500">· our own servers</span></h3>
          <p className="text-xs text-slate-500">Private inference servers (Ollama, vLLM and compatible). No charge per token.</p>
        </div>
        {rights.approve && <Button disabled={!host?.key_id} onClick={() => setEditing({})}><Plus size={14} /> Add server</Button>}
      </div>
      <ErrorText>{serversQ.error || perfQ.error}</ErrorText>
      {(!host || !hostOnline(host)) && (
        <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          The Oracle inference gateway {host ? "is offline" : "has not reported in yet"}. Self-hosted employees wait until it is back.
        </p>
      )}
      {servers.length === 0 ? <p className="rounded-md border border-dashed border-slate-200 p-3 text-xs text-slate-500">No servers yet.</p> : (
        <div className="grid gap-3 md:grid-cols-2">
          {servers.map((s) => <ServerCard key={s.id} server={s} perf={perf[s.id] || []} agents={agents.filter((a) => a.provider_account_id === s.id)} onEdit={() => setEditing(s)} onOp={onOp} onChanged={serversQ.reload} />)}
        </div>
      )}
      {editing && <ServerDrawer server={editing.id ? editing : null} host={host} onClose={() => setEditing(null)} onSaved={async (op) => { setEditing(null); await serversQ.reload(); if (op) onOp(op); }} />}
    </div>
  );
}

function ServerCard({ server: s, perf, agents, onEdit, onOp, onChanged }) {
  const { rights } = useAiOs();
  const { busy, error, run } = useAction();
  const [tone, label] = status(s);
  const act = (kind) => run(async () => { onOp(await rpc("ai_os_provider_account_op", { p_id: s.id, p_kind: kind })); await onChanged(); });
  async function remove() {
    if (!window.confirm(`Remove "${s.label}"?${agents.length ? ` ${agents.length} employee(s) use it and will not run until you choose another server.` : ""}`)) return;
    await run(async () => { await rpc("ai_os_provider_account_remove", { p_id: s.id }); await onChanged(); });
  }
  const models = Object.entries(s.server_info?.models || {});
  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Server size={16} className="shrink-0 text-slate-500" />
          <div className="min-w-0">
            <h4 className="truncate font-semibold" title={s.label}>{s.label}</h4>
            <p className="truncate font-mono text-xs text-slate-500">{s.endpoint_url}</p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1"><Badge tone={tone}>{label}</Badge>{s.is_default && <Badge tone="violet" title="Used by self-hosted employees that have no server chosen">Default</Badge>}</div>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        {KINDS.find(([k]) => k === s.server_kind)?.[1]}{s.server_info?.version ? ` ${s.server_info.version}` : ""} · {s.max_concurrency} request{s.max_concurrency === 1 ? "" : "s"} at a time, shared by both CRMs · {s.context_auto !== false ? "context follows the model" : `${s.context_tokens.toLocaleString("en-IN")} token context`} · no time limit per answer
        {s.auth_method === "api_key" && <> · <KeyRound size={11} className="inline" /> key saved</>}
      </p>
      <p className="mt-1 text-xs text-slate-500">{s.last_online_at ? `Last online ${fmtAgo(s.last_online_at)}` : "Never online yet"}{s.last_checked_at ? ` · checked ${fmtAgo(s.last_checked_at)}` : ""}</p>
      {s.status_detail && <p className="mt-1 text-xs text-red-700">{s.status_detail}</p>}
      {s.last_test_at && <p className={`mt-1 text-xs ${s.last_test_ok ? "text-emerald-700" : "text-red-700"}`}>Test {s.last_test_ok ? "passed" : "failed"} {fmtAgo(s.last_test_at)} — {s.last_test_detail}</p>}
      <div className="mt-2 space-y-1">
        {models.map(([name, m]) => (
          <div key={name} className="flex flex-wrap items-center gap-1 text-xs">
            <span className="font-mono">{name}</span>
            {m.chat && <Badge tone="gray">Text</Badge>}{m.vision && <Badge tone="violet">Vision</Badge>}{m.tools && <Badge tone="green">Tools</Badge>}{m.thinking && <Badge tone="blue">Thinking</Badge>}
          </div>
        ))}
      </div>
      {perf.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500"><tr><th className="pr-2 font-medium">Last 7 days</th><th className="pr-2 font-medium">Calls</th><th className="pr-2 font-medium">Average</th><th className="pr-2 font-medium">Slowest 5%</th><th className="pr-2 font-medium">Waited</th><th className="font-medium">Tokens/s</th></tr></thead>
            <tbody>{perf.map((p) => <tr key={p.model}><td className="pr-2 font-mono">{p.model}</td><td className="pr-2">{p.calls}</td><td className="pr-2">{secs(p.avg_ms)}</td><td className="pr-2">{secs(p.p95_ms)}</td><td className="pr-2">{secs(p.avg_queue_ms)}</td><td>{p.avg_tokens_per_second ?? "–"}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">{agents.length ? `Used by ${agents.map((g) => g.name).join(", ")}` : "No employee chose this server"}</p>
      <ErrorText>{error}</ErrorText>
      {rights.approve && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button disabled={busy || s.status === "signed_out"} onClick={() => act("test")} title="Ask the smallest model for a one-word answer">Test connection</Button>
          <Button disabled={busy} onClick={() => act("check")} title={s.status === "signed_out" ? "Switch the server on again" : "Look for the server and refresh its model list"}>{s.status === "signed_out" ? "Switch on" : "Check"}</Button>
          <Button disabled={busy} onClick={onEdit}>Edit</Button>
          {!s.is_default && <Button disabled={busy} onClick={() => run(async () => { await rpc("ai_os_provider_account_update", { p_id: s.id, p_label: null, p_is_default: true }); await onChanged(); })}>Make default</Button>}
          {s.status !== "signed_out" && <Button variant="ghost" disabled={busy} onClick={() => act("logout")} title="Employees on this server stop until it is switched on">Switch off</Button>}
          <Button variant="danger" disabled={busy} onClick={remove}>Remove</Button>
        </div>
      )}
    </Card>
  );
}

function ServerDrawer({ server, host, onClose, onSaved }) {
  const [f, setF] = useState({
    label: server?.label || "", endpoint_url: server?.endpoint_url || "http://10.77.0.2:11434", server_kind: server?.server_kind || "ollama", max_concurrency: server?.max_concurrency || 1,
    request_timeout_seconds: server?.request_timeout_seconds || 300, max_retries: server?.max_retries ?? 1, context_tokens: server?.context_tokens || 8192, context_auto: server?.context_auto !== false,
  });
  const caps = server?.server_info?.capabilities || {};
  const [tools, setTools] = useState(caps.tools !== false);
  const [vision, setVision] = useState(caps.vision === true);
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const { busy, error, setError, run } = useAction();
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function save() {
    if (!f.label.trim()) { setError("Give the server a name."); return; }
    if (/\s/.test(key.trim())) { setError("A key has no spaces or line breaks."); return; }
    await run(async () => {
      const id = server?.id || crypto.randomUUID();
      const sealed = key.trim() ? await seal(host.public_key, { method: "api_key", credential: key.trim() }, { hostId: HOST_ID, accountId: id }) : null;
      setKey("");
      const config = { ...f, label: f.label.trim(), endpoint_url: f.endpoint_url.trim(), ...Object.fromEntries(["max_concurrency", "request_timeout_seconds", "max_retries", "context_tokens"].map((k) => [k, Number(f[k])])),
        ...(f.server_kind === "ollama" ? {} : { capabilities: { tools, vision } }), ...(clearKey && !sealed ? { clear_key: true } : {}) };
      await onSaved(await rpc("ai_os_inference_server_save", { p_id: id, p_config: config, p_sealed: sealed }));
    });
  }
  const num = (k, props) => <Input type="number" value={f[k]} onChange={(e) => set({ [k]: e.target.value })} {...props} />;
  return (
    <Drawer open title={server ? `Edit — ${server.label}` : "Add inference server"} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !host?.key_id} onClick={save}>{busy ? "Saving…" : "Save and check"}</Button></>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Name"><Input maxLength={80} value={f.label} onChange={(e) => set({ label: e.target.value })} placeholder="e.g. Techwheels Local AI Server 01" /></Field>
      <Field label="Server type"><Select value={f.server_kind} onChange={(e) => set({ server_kind: e.target.value })} options={KINDS} /></Field>
      <Field label="Private address" hint="The server's own address in the private tunnel and its port. Public addresses are refused."><Input value={f.endpoint_url} onChange={(e) => set({ endpoint_url: e.target.value })} className="font-mono" /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Requests at a time" hint="Shared by Sales and Service: the lower of the two CRMs' settings applies.">{num("max_concurrency", { min: 1, max: 64 })}</Field>
        <Field label="Context size" hint="Automatic: as much as the task needs, up to what the model can hold. What does not fit in graphics memory uses normal memory.">
          <Toggle checked={f.context_auto} onChange={(v) => set({ context_auto: v })} label="Automatic" />
          {!f.context_auto && num("context_tokens", { min: 2048, step: 1024 })}
        </Field>
        <Field label="Time limit for checks (seconds)" hint="For questions such as which models are installed. Answers have no time limit.">{num("request_timeout_seconds", { min: 10, max: 3600 })}</Field>
        <Field label="Tries again when the server drops out">{num("max_retries", { min: 0, max: 5 })}</Field>
      </div>
      {f.server_kind !== "ollama" && (
        <Field label="What its models can do" hint="This kind of server does not report it.">
          <div className="flex gap-4"><Toggle checked={tools} onChange={setTools} label="Tools" /><Toggle checked={vision} onChange={setVision} label="Vision" /></div>
        </Field>
      )}
      <Field label="Server key (optional)" hint={server?.auth_method === "api_key" ? "A key is saved. Leave empty to keep it." : "Ollama has none: the private gateway protects it. Sealed in this browser before it is saved."}>
        <Input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
      </Field>
      {server?.auth_method === "api_key" && <Toggle checked={clearKey} onChange={setClearKey} label="Remove the saved key" />}
    </Drawer>
  );
}
