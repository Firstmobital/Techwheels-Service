// AI Providers: the accounts AI OS agents run on. Each account belongs to one
// place that runs agents:
//   - an agent host (a machine with the official agent CLIs installed), where
//     the account is signed in with the provider's own sign-in (Claude, ChatGPT,
//     Google, Cursor, GitHub…) or a pasted token, and turns run the real CLI;
//   - the serverless runner, which takes API keys only.
// Pasted credentials and sign-in codes are sealed in this browser to the
// host's public key, so the database (and anyone reading it) only ever holds
// ciphertext. AI OS never uses the CRM's own AI keys.
import React, { useEffect, useMemo, useState } from "react";
import { Copy, ExternalLink, KeyRound, LogIn, Plus, Server } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, rpc, useQuery } from "../../../lib/aiOs/api";
import { seal } from "../../../lib/aiOs/seal";
import {
  ACCOUNT_RUNTIME_IDS, ACCOUNT_STATUS, AUTH_METHODS, OP_OPEN, hostOnline, RUNTIMES, SIGN_IN_TIMEOUT_MINUTES, credentialProblem, methodsFor,
} from "../../../lib/aiOs/providerCatalog";
import { useAiOs } from "./context";
import InferenceServers from "./InferenceServers";
import { Badge, Button, Card, Drawer, Empty, ErrorText, Field, Input, Loading, SectionHeader, Select, Textarea, useAction } from "./ui";

const ACCOUNT_COLUMNS = "id,runtime,label,host_id,auth_method,status,status_detail,identity,credential_revision,is_default,last_checked_at,last_signed_in_at,last_test_at,last_test_ok,last_test_detail,created_at,monthly_budget_usd,models,models_checked_at";
const OP_COLUMNS = "id,account_id,host_id,kind,status,message,url,user_code,needs_code,code_taken,result,error,created_at,updated_at,finished_at,expires_at";
const TONE = { ok: "green", warn: "amber", down: "red", busy: "blue", idle: "gray" };
const OP_LABEL = { sign_in: "Sign-in", apply: "Connecting", check: "Sign-in check", test: "Test", logout: "Log out" };

function hostLabel(h) {
  if (!h) return "Unknown host";
  if (h.kind === "inference") return "Oracle inference gateway (own servers)";
  return h.kind === "edge" ? "Serverless runner (API keys only)" : `${h.name || h.id} (agent host)`;
}

function AccountStatus({ status }) {
  const s = ACCOUNT_STATUS[status] || { label: status, tone: "idle" };
  return <Badge tone={TONE[s.tone]}>{s.label}</Badge>;
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard unavailable */ }
}

export default function ProvidersSection() {
  const { rights, agents } = useAiOs();
  const hostsQ = useQuery(() => supabase.from("ai_os_agent_hosts").select("*").order("kind").order("name"), [], { pollMs: 30000 });
  const accountsQ = useQuery(() => supabase.from("ai_os_provider_accounts").select(ACCOUNT_COLUMNS).order("runtime").order("created_at"), [], { pollMs: 15000 });
  // This month's usage per account (USD estimates from verified prices).
  const usageQ = useQuery(() => supabase.from("ai_os_account_usage_month").select("*"), [], { pollMs: 60000 });
  const usageById = useMemo(() => Object.fromEntries((usageQ.data || []).map((u) => [u.account_id, u])), [usageQ.data]);
  const [adding, setAdding] = useState(null);
  const [opId, setOpId] = useState(null);
  const [replacing, setReplacing] = useState(null);
  const hosts = useMemo(() => hostsQ.data || [], [hostsQ.data]);
  const hostById = useMemo(() => Object.fromEntries(hosts.map((h) => [h.id, h])), [hosts]);
  const accounts = accountsQ.data || [];
  const agentHosts = hosts.filter((h) => h.kind === "agent_host");
  const reload = async () => { await Promise.all([accountsQ.reload(), hostsQ.reload()]); };

  if (hostsQ.loading && !hostsQ.data) return <Loading />;
  return (
    <div className="space-y-5">
      <SectionHeader title="AI Providers"
        subtitle="Accounts your AI employees run on. Sign in with a Claude, ChatGPT, Google, Cursor or GitHub account, or use an API key. These are separate from the CRM's own AI keys, which AI OS never uses."
        actions={<Button variant="primary" disabled={!rights.approve || hosts.length === 0} onClick={() => setAdding({})}><Plus size={16} /> Add account</Button>} />
      <ErrorText>{hostsQ.error || accountsQ.error}</ErrorText>
      {!rights.approve && <p className="rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">Read only. Adding, signing in, testing and removing accounts needs the &quot;approve&quot; right.</p>}

      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-700">Where agents run</h3>
        {hosts.length === 0 ? <Empty>No execution server has reported in yet.</Empty> : (
          <div className="grid gap-3 md:grid-cols-2">
            {hosts.map((h) => <HostCard key={h.id} host={h} />)}
          </div>
        )}
        {agentHosts.length === 0 && (
          <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            No agent host is connected. Signing in with a provider account (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode)
            runs the provider&apos;s own CLI, so it needs an AI OS agent host: a server with the CLIs installed (see <code>deploy/agent-host</code>).
            Until one is running you can add API keys to the serverless runner.
          </p>
        )}
      </div>

      <InferenceServers hosts={hosts} agents={agents} onOp={setOpId} />

      {ACCOUNT_RUNTIME_IDS.map((rt) => {
        const list = accounts.filter((a) => a.runtime === rt);
        const spec = RUNTIMES[rt];
        return (
          <div key={rt}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-800">{spec.label} <span className="font-normal text-slate-500">· {spec.vendor}</span></h3>
                <p className="text-xs text-slate-500">{spec.account}</p>
              </div>
              {rights.approve && hosts.some((h) => methodsFor(rt, h.kind).length) && (
                <Button onClick={() => setAdding({ runtime: rt })}><Plus size={14} /> Add {spec.label} account</Button>
              )}
            </div>
            {list.length === 0 ? <p className="rounded-md border border-dashed border-slate-200 p-3 text-xs text-slate-500">No {spec.label} accounts.</p> : (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {list.map((a) => (
                  <AccountCard key={a.id} account={a} host={hostById[a.host_id]} usage={usageById[a.id]} agents={agents.filter((g) => g.provider_account_id === a.id)}
                    onOp={setOpId} onReplace={() => setReplacing(a)} onChanged={reload} />
                ))}
              </div>
            )}
          </div>
        );
      })}

      {adding && <AddAccountDrawer initial={adding} hosts={hosts} onClose={() => setAdding(null)}
        onCreated={async (op) => { setAdding(null); await reload(); if (op) setOpId(op); }} />}
      {replacing && <ReplaceCredentialDrawer account={replacing} host={hostById[replacing.host_id]} onClose={() => setReplacing(null)}
        onDone={async (op) => { setReplacing(null); await reload(); if (op) setOpId(op); }} />}
      {opId && <OpDrawer opId={opId} hostById={hostById} accounts={accounts} onClose={() => { setOpId(null); reload(); }} onRetry={setOpId} />}
    </div>
  );
}

function HostCard({ host }) {
  const online = hostOnline(host);
  const runtimes = Object.entries(host.runtimes || {});
  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server size={16} className="text-slate-500" />
          <div>
            <h4 className="font-semibold">{host.kind === "edge" ? "Serverless runner" : host.name || host.id}</h4>
            <p className="text-xs text-slate-500">{host.kind === "edge" ? "API keys only" : host.kind === "inference" ? "Private link to our own AI servers" : "Agent host: signed-in CLIs"} · <span className="font-mono">{host.id}</span></p>
          </div>
        </div>
        <Badge tone={online ? "green" : "red"}>{online ? "Online" : "Offline"}</Badge>
      </div>
      <p className="mt-1 text-xs text-slate-500">Last seen {fmtAgo(host.last_seen_at)}{host.key_id ? <> · key <span className="font-mono">{host.key_id}</span></> : " · no key yet"}{host.version ? ` · v${host.version}` : ""}</p>
      {host.kind === "agent_host" && runtimes.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {runtimes.map(([k, r]) => (
            <Badge key={k} tone={r.installed ? "green" : "gray"} title={r.installed ? r.version : "Not installed"}>
              {RUNTIMES[k]?.label || k}{r.installed && r.version ? ` ${String(r.version).slice(0, 16)}` : r.installed ? "" : " — not installed"}
            </Badge>
          ))}
        </div>
      )}
    </Card>
  );
}

const fmtTokens = (n) => { const v = Number(n) || 0; return v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(v); };

// This month's calls, tokens and estimated cost for one account, its budget and
// (OpenAI API) the models its key can use.
function AccountUsage({ account: a, host, usage }) {
  const { rights } = useAiOs();
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(a.monthly_budget_usd ?? "");
  const cost = Number(usage?.cost_usd) || 0;
  const budget = Number(a.monthly_budget_usd) || 0;
  const pct = budget ? Math.min(100, Math.round((cost / budget) * 100)) : 0;
  const apiKey = host?.kind === "edge";
  if (!apiKey && !usage) return null;
  async function save(v) {
    await run(async () => { await rpc("ai_os_provider_account_set_budget", { p_id: a.id, p_budget: v === "" ? null : Number(v) }); setEditing(false); });
  }
  return (
    <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
      <p className="font-medium">This month</p>
      <p>{usage ? `${usage.calls} calls · ${fmtTokens(usage.input_tokens)} input · ${fmtTokens(usage.output_tokens)} output${Number(usage.cache_read_tokens) ? ` · ${fmtTokens(usage.cache_read_tokens)} cached` : ""} tokens` : "No usage yet"}</p>
      <p>Estimated cost: <span className="font-semibold">${cost.toFixed(2)}</span>{budget ? ` of $${budget.toFixed(2)} budget (${pct}%)` : " · no budget set"}</p>
      {budget > 0 && (
        <div className="mt-1 h-1.5 w-full rounded bg-slate-200" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Budget used">
          <div className={`h-1.5 rounded ${pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-emerald-600"}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      {budget > 0 && pct >= 100 && <p className="mt-1 text-red-700">Budget reached: agents on this account stop until next month or a higher budget.</p>}
      <ErrorText>{error}</ErrorText>
      {apiKey && rights.approve && (editing ? (
        <div className="mt-1 flex items-center gap-1">
          <span>$</span>
          <Input type="number" min="1" step="1" value={value} onChange={(e) => setValue(e.target.value)} className="!w-24 !py-1" placeholder="e.g. 80" />
          <Button disabled={busy} onClick={() => save(value)}>Save</Button>
          {a.monthly_budget_usd != null && <Button variant="ghost" disabled={busy} onClick={() => save("")}>No budget</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      ) : <button type="button" className="mt-1 text-xs font-medium text-slate-900 underline" onClick={() => { setValue(a.monthly_budget_usd ?? ""); setEditing(true); }}>{budget ? "Change monthly budget" : "Set monthly budget"}</button>)}
      {a.runtime === "openai_api" && (
        <details className="mt-1">
          <summary className="cursor-pointer">{a.models?.length ? `${a.models.length} models available to this key` : "Models: shown after the key is checked"}{a.models_checked_at ? ` · listed ${fmtAgo(a.models_checked_at)}` : ""}</summary>
          <p className="mt-1 break-words font-mono text-[11px] text-slate-600">{(a.models || []).join(", ")}</p>
        </details>
      )}
      <p className="mt-1 text-[11px] text-slate-500">Estimates use OpenAI / Anthropic / Google list prices; your provider bill is authoritative.</p>
    </div>
  );
}

function AccountCard({ account: a, host, usage, agents, onOp, onReplace, onChanged }) {
  const { rights } = useAiOs();
  const { busy, error, run } = useAction();
  const [renaming, setRenaming] = useState(false);
  const [label, setLabel] = useState(a.label);
  const browser = a.auth_method === "browser";
  const signedIn = ["signed_in", "unconfirmed", "failed"].includes(a.status);
  const act = (kind) => run(async () => { const op = await rpc("ai_os_provider_account_op", { p_id: a.id, p_kind: kind }); onOp(op); await onChanged(); });

  async function remove() {
    const using = agents.length ? ` ${agents.length} agent(s) use it and will be paused until you choose another account.` : "";
    if (!window.confirm(`Remove "${a.label}"? The host signs it out and deletes its sign-in.${using}`)) return;
    await run(async () => { await rpc("ai_os_provider_account_remove", { p_id: a.id }); await onChanged(); });
  }

  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {renaming ? (
            <div className="flex gap-1">
              <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} className="!py-1" />
              <Button disabled={busy || !label.trim()} onClick={() => run(async () => { await rpc("ai_os_provider_account_update", { p_id: a.id, p_label: label.trim(), p_is_default: null }); setRenaming(false); await onChanged(); })}>Save</Button>
            </div>
          ) : <h4 className="truncate font-semibold" title={a.label}>{a.label}</h4>}
          <p className="text-xs text-slate-500">{AUTH_METHODS[a.auth_method]?.label || a.auth_method} · {hostLabel(host)}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <AccountStatus status={a.status} />
          {a.is_default && <Badge tone="violet" title="Used by agents of this provider that have no account chosen">Default</Badge>}
        </div>
      </div>
      {a.identity && <p className="mt-1 truncate text-sm text-slate-700" title={a.identity}>{a.identity}</p>}
      {a.status_detail && <p className="mt-1 line-clamp-2 text-xs text-slate-500" title={a.status_detail}>{a.status_detail}</p>}
      <p className="mt-1 text-xs text-slate-500">
        {a.last_signed_in_at ? `Signed in ${fmtAgo(a.last_signed_in_at)}` : "Never signed in"}
        {a.last_checked_at ? ` · checked ${fmtAgo(a.last_checked_at)}` : ""}
      </p>
      {a.last_test_at && (
        <p className={`mt-0.5 text-xs ${a.last_test_ok ? "text-emerald-700" : "text-red-700"}`} title={a.last_test_detail || ""}>
          Test {a.last_test_ok ? "passed" : "failed"} {fmtAgo(a.last_test_at)}{a.last_test_detail ? ` — ${a.last_test_detail}` : ""}
        </p>
      )}
      <p className="mt-1 text-xs text-slate-500">{agents.length ? `Used by ${agents.map((g) => g.name).join(", ")}` : "No agent chose this account"}</p>
      <AccountUsage account={a} host={host} usage={usage} />
      <ErrorText>{error}</ErrorText>
      {rights.approve && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {browser
            ? <Button disabled={busy} onClick={() => act("sign_in")}><LogIn size={14} /> {a.status === "signed_in" ? "Sign in again" : "Sign in"}</Button>
            : <Button disabled={busy} onClick={onReplace}><KeyRound size={14} /> Replace {AUTH_METHODS[a.auth_method]?.label.toLowerCase()}</Button>}
          <Button disabled={busy || a.status === "signed_out"} onClick={() => act("test")} title={a.runtime === "openai_api" ? "Send one tiny real request (a fraction of a cent) on the cheapest model this key can use" : "Send a short real request through this account"}>Test</Button>
          <Button disabled={busy || a.status === "signed_out"} onClick={() => act("check")} title={a.runtime === "openai_api" ? "Check the key and refresh its model list (no tokens used)" : "Check the sign-in without using the model"}>Check</Button>
          {!a.is_default && <Button disabled={busy} onClick={() => run(async () => { await rpc("ai_os_provider_account_update", { p_id: a.id, p_label: null, p_is_default: true }); await onChanged(); })}>Make default</Button>}
          {!renaming && <Button variant="ghost" disabled={busy} onClick={() => { setLabel(a.label); setRenaming(true); }}>Rename</Button>}
          {(signedIn || a.status === "expired" || a.status === "needs_sign_in" || a.status === "pending") && <Button variant="ghost" disabled={busy} onClick={() => act("logout")}>Log out</Button>}
          <Button variant="danger" disabled={busy} onClick={remove}>Remove</Button>
        </div>
      )}
    </Card>
  );
}

function AddAccountDrawer({ initial, hosts, onClose, onCreated }) {
  const usable = hosts.filter((h) => h.public_key && h.key_id);
  const [runtime, setRuntime] = useState(initial.runtime || ACCOUNT_RUNTIME_IDS[0]);
  const hostChoices = usable.filter((h) => methodsFor(runtime, h.kind).length);
  const [hostId, setHostId] = useState("");
  const host = hostChoices.find((h) => h.id === hostId) || hostChoices.find((h) => h.kind === "agent_host" && hostOnline(h)) || hostChoices[0];
  const methods = host ? methodsFor(runtime, host.kind) : [];
  const [method, setMethod] = useState("");
  const m = methods.includes(method) ? method : methods[0];
  const spec = RUNTIMES[runtime];
  const [label, setLabel] = useState("");
  const [credential, setCredential] = useState("");
  const { busy, error, setError, run } = useAction();
  const pasted = m && AUTH_METHODS[m].pasted;

  async function submit() {
    if (!host || !m) return;
    const name = label.trim() || `${spec.label} ${m === "browser" ? "account" : AUTH_METHODS[m].label.toLowerCase()}`;
    if (pasted) { const p = credentialProblem(runtime, m, credential); if (p) { setError(p); return; } }
    await run(async () => {
      const id = crypto.randomUUID();
      const sealed = pasted ? await seal(host.public_key, { method: m, credential: credential.trim() }, { hostId: host.id, accountId: id }) : null;
      setCredential("");
      await rpc("ai_os_provider_account_create", { p_id: id, p_runtime: runtime, p_label: name, p_host: host.id, p_method: m, p_sealed: sealed });
      const { data } = await supabase.from("ai_os_provider_ops").select("id").eq("account_id", id).order("created_at", { ascending: false }).limit(1);
      await onCreated(data?.[0]?.id || null);
    });
  }

  return (
    <Drawer open title="Add provider account" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !host || !m} onClick={submit}>{busy ? "Working…" : m === "browser" ? "Start sign-in" : "Seal and connect"}</Button></>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Provider"><Select value={runtime} onChange={(e) => { setRuntime(e.target.value); setMethod(""); }} options={ACCOUNT_RUNTIME_IDS.map((r) => [r, RUNTIMES[r].label])} /></Field>
      {hostChoices.length === 0 ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {spec.label} runs as its own CLI on an AI OS agent host, and none is connected yet. Set one up (deploy/agent-host), then come back.
        </p>
      ) : <>
        <Field label="Runs on" hint="An agent host runs the provider's real CLI. The serverless runner can only call the provider's API with a key.">
          <Select value={host?.id || ""} onChange={(e) => { setHostId(e.target.value); setMethod(""); }}
            options={hostChoices.map((h) => [h.id, `${hostLabel(h)}${hostOnline(h) ? "" : " — offline"}`])} />
        </Field>
        <Field label="Sign in with">
          <div className="space-y-2">
            {methods.map((k) => (
              <label key={k} className={`flex cursor-pointer gap-2 rounded-md border p-2 text-sm ${k === m ? "border-slate-900 bg-slate-50" : "border-slate-200"}`}>
                <input type="radio" name="method" checked={k === m} onChange={() => setMethod(k)} />
                <span><span className="font-medium">{AUTH_METHODS[k].label}</span><br /><span className="text-xs text-slate-600">{spec.methods[k]?.hint}</span></span>
              </label>
            ))}
          </div>
        </Field>
        <Field label="Name" hint="Something you will recognise, e.g. the account's email or team."><Input maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`e.g. ${spec.label} — sales team`} /></Field>
        {pasted && (
          <Field label={AUTH_METHODS[m].label} hint="Sealed in this browser for this host before it is saved. Nobody can read it back, including admins.">
            {spec.methods[m]?.json
              ? <Textarea rows={6} autoComplete="off" spellCheck={false} value={credential} onChange={(e) => setCredential(e.target.value)} placeholder={spec.methods[m].placeholder} className="font-mono text-xs" />
              : <Input type="password" autoComplete="off" spellCheck={false} value={credential} onChange={(e) => setCredential(e.target.value)} placeholder={spec.methods[m]?.placeholder} />}
          </Field>
        )}
        {m === "browser" && <p className="text-xs text-slate-500">The host starts {spec.label}&apos;s own sign-in. You will get a link (and a code, for device sign-in) to finish it in your browser within {SIGN_IN_TIMEOUT_MINUTES} minutes.</p>}
        {host && !hostOnline(host) && <p className="text-xs text-amber-700">This host is offline. The request waits until it is back (sign-ins expire after 15 minutes).</p>}
      </>}
    </Drawer>
  );
}

function ReplaceCredentialDrawer({ account, host, onClose, onDone }) {
  const spec = RUNTIMES[account.runtime];
  const m = account.auth_method;
  const [credential, setCredential] = useState("");
  const { busy, error, setError, run } = useAction();
  async function submit() {
    const p = credentialProblem(account.runtime, m, credential);
    if (p) { setError(p); return; }
    if (!host?.public_key) { setError("The host has not published its key."); return; }
    await run(async () => {
      const sealed = await seal(host.public_key, { method: m, credential: credential.trim() }, { hostId: host.id, accountId: account.id });
      setCredential("");
      const op = await rpc("ai_os_provider_account_set_credential", { p_id: account.id, p_sealed: sealed });
      await onDone(op);
    });
  }
  return (
    <Drawer open title={`New ${AUTH_METHODS[m]?.label.toLowerCase()} — ${account.label}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={submit}>{busy ? "Working…" : "Seal and connect"}</Button></>}>
      <ErrorText>{error}</ErrorText>
      <p className="text-sm text-slate-600">{spec.methods[m]?.hint}</p>
      <Field label={AUTH_METHODS[m]?.label} hint="Sealed in this browser for this host. It replaces the current one.">
        {spec.methods[m]?.json
          ? <Textarea rows={6} autoComplete="off" spellCheck={false} value={credential} onChange={(e) => setCredential(e.target.value)} className="font-mono text-xs" />
          : <Input type="password" autoComplete="off" spellCheck={false} value={credential} onChange={(e) => setCredential(e.target.value)} placeholder={spec.methods[m]?.placeholder} />}
      </Field>
    </Drawer>
  );
}

function OpDrawer({ opId, hostById, accounts, onClose, onRetry }) {
  const opQ = useQuery(() => supabase.from("ai_os_provider_ops").select(OP_COLUMNS).eq("id", opId).maybeSingle(), [opId], { pollMs: 2000 });
  const op = opQ.data;
  const account = accounts.find((a) => a.id === op?.account_id);
  const host = hostById[op?.host_id];
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  const open = op && OP_OPEN.includes(op.status);
  useEffect(() => { setCode(""); setSent(false); }, [opId]);

  async function sendCode() {
    const v = code.trim();
    if (!v || !/^[\x21-\x7e]{1,2048}$/.test(v)) return;
    await run(async () => {
      const sealed = await seal(host.public_key, { code: v }, { hostId: host.id, accountId: op.account_id });
      setCode("");
      await rpc("ai_os_provider_op_send_code", { p_op: op.id, p_sealed: sealed });
      setSent(true);
      await opQ.reload();
    });
  }
  const title = `${OP_LABEL[op?.kind] || "Request"}${account ? ` — ${account.label}` : ""}`;
  return (
    <Drawer open title={title} onClose={onClose}
      footer={<>
        {open && <Button variant="danger" disabled={busy} onClick={() => run(async () => { await rpc("ai_os_provider_op_cancel", { p_op: op.id }); await opQ.reload(); })}>Cancel</Button>}
        {op && !open && op.kind === "sign_in" && op.status !== "succeeded" && account && (
          <Button disabled={busy} onClick={() => run(async () => onRetry(await rpc("ai_os_provider_account_op", { p_id: account.id, p_kind: "sign_in" })))}>Try again</Button>
        )}
        <Button variant="primary" onClick={onClose}>{open ? "Hide" : "Close"}</Button>
      </>}>
      <ErrorText>{error || opQ.error}</ErrorText>
      {!op ? <Loading /> : <>
        <div className="flex items-center gap-2">
          <Badge tone={{ succeeded: "green", failed: "red", expired: "gray", cancelled: "gray", awaiting_user: "amber" }[op.status] || "blue"}>{op.status.replace(/_/g, " ")}</Badge>
          <span className="text-sm text-slate-600">{op.message || (op.status === "pending" ? `Waiting for ${host?.kind === "edge" ? "the serverless runner" : host?.kind === "inference" ? "the Oracle inference gateway" : "the agent host"} to pick this up…` : "")}</span>
        </div>
        {op.kind === "sign_in" && open && (op.url || op.user_code) && (
          <div className="space-y-3 rounded-md border border-slate-200 p-4">
            {op.url && <>
              <p className="text-sm text-slate-700">1. Open the {account ? RUNTIMES[account.runtime]?.vendor : "provider"} sign-in page and approve access with the account you want AI OS to use.</p>
              <a href={op.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800">
                <ExternalLink size={14} /> Open sign-in page
              </a>
              <p className="break-all text-xs text-slate-400">{op.url}</p>
            </>}
            {op.user_code && (
              <div>
                <p className="text-sm text-slate-700">{op.url ? "2. " : ""}When asked, enter this code:</p>
                <div className="mt-1 flex items-center gap-2">
                  <span className="rounded-md bg-slate-100 px-3 py-1.5 font-mono text-lg tracking-widest">{op.user_code}</span>
                  <Button variant="ghost" onClick={() => copy(op.user_code)} aria-label="Copy code"><Copy size={16} /></Button>
                </div>
              </div>
            )}
            {op.needs_code && !op.code_taken && !sent && (
              <div>
                <p className="text-sm text-slate-700">{op.url ? "2. " : ""}After approving, the page shows a code. Paste it here:</p>
                <div className="mt-1 flex gap-2">
                  <Input type="password" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code" onKeyDown={(e) => { if (e.key === "Enter") sendCode(); }} />
                  <Button variant="primary" disabled={busy || !code.trim()} onClick={sendCode}>Send</Button>
                </div>
                <p className="mt-1 text-xs text-slate-500">Sealed in this browser for the host. Used once.</p>
              </div>
            )}
            {(sent || op.code_taken) && <p className="text-sm text-slate-600">Code received. Finishing sign-in…</p>}
            {!op.needs_code && !op.user_code && <p className="text-sm text-slate-600">This page updates by itself once you have approved.</p>}
            {op.expires_at && <p className="text-xs text-slate-500">Expires {new Date(op.expires_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}.</p>}
          </div>
        )}
        {op.status === "succeeded" && (
          <p className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
            {op.kind === "logout" ? "Signed out." : op.kind === "test" ? `Test passed${op.result?.reply ? `: "${op.result.reply}"` : ""}.` : "Done."}
            {account?.identity ? ` Account: ${account.identity}.` : ""}
          </p>
        )}
        {op.error && <p className="whitespace-pre-wrap rounded-md bg-red-50 p-3 text-sm text-red-800">{op.error}</p>}
      </>}
    </Drawer>
  );
}
