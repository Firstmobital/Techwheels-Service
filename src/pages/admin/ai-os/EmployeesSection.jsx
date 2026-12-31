// AI Employees: create, configure, pause and archive agents.
import React, { useMemo, useState } from "react";
import { Bot, FileUp, MessageSquare, ListChecks, Settings2, Plus, Pause, Play } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import {
  AGENT_BASIC_FIELDS, AGENT_SECURITY_FIELDS, CRM_MODULES, CONNECTOR_KINDS, DEFAULT_APPROVAL_REQUIRED, DEPARTMENTS, ENVIRONMENTS,
  EXECUTION_MODES, MANDATORY_APPROVAL_OPTIONS, OPERATIONS, PROVIDERS, PROVIDER_NAMES, EXECUTION_POLICIES, SELF_HOSTED,
  agentSecurityPatch, emptyAgent, safeAgentSecurity, validateAgentBasics, validateAgentSecurity,
} from "../../../lib/aiOs/constants";
import { AGENT_TABLE, fmtAgo, fmtTime, fmtUsd, must, rpc, useMonthSpend, useQuery } from "../../../lib/aiOs/api";
import { MODEL_PRICES, budgetState, monthSpend } from "../../../lib/aiOs/policy";
import { ACCOUNT_STATUS, RUNTIMES, runtimeForProvider } from "../../../lib/aiOs/providerCatalog";
import { useAiOs } from "./context";
import InstructionsAssist from "./InstructionsAssist";
import {
  Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, JsonField, ListInput, Loading, LockedChip, SectionHeader, Select,
  StatusBadge, Tabs, Textarea, Toggle, useAction,
} from "./ui";

const EDITABLE = [...AGENT_BASIC_FIELDS, ...AGENT_SECURITY_FIELDS];
const APPROVAL_LABELS = { ...OPERATIONS, ...MANDATORY_APPROVAL_OPTIONS };
const EDITOR_TABS = [
  ["identity", "Identity"], ["engine", "AI engine"], ["tools", "Tools"], ["access", "Access rights"],
  ["execution", "Execution"], ["collaboration", "Collaboration"], ["controls", "Controls"],
];

export default function EmployeesSection() {
  const { agents, rights, reloadAgents, go } = useAiOs();
  const [showArchived, setShowArchived] = useState(false);
  const [dept, setDept] = useState("All");
  const [editing, setEditing] = useState(null); // agent object or "new"
  const archivedQ = useQuery(() => supabase.from(AGENT_TABLE).select("*").eq("archived", true).order("name"), [showArchived], { enabled: showArchived });
  const spendQ = useMonthSpend();
  const spend = useMemo(() => monthSpend(spendQ.data), [spendQ.data]);
  const { busy, error, run } = useAction();

  const list = [...agents, ...(showArchived ? archivedQ.data || [] : [])].filter((a) => dept === "All" || a.department === dept);

  return (
    <div>
      <SectionHeader
        title="AI Employees"
        subtitle="Each agent has an identity, an AI engine, tools, access rights, an execution mode, collaborators and controls."
        actions={<>
          <Button disabled={!rights.approve} title={rights.approve ? "Bring an agent from GrokBot or another platform" : "Needs the approve right"} onClick={() => go("migrations", { import: "1" })}><FileUp size={16} /> Import Agent</Button>
          <Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> Create Agent</Button>
        </>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select value={dept} onChange={(e) => setDept(e.target.value)} options={["All", ...DEPARTMENTS]} className="w-44" aria-label="Department filter" />
        <Toggle checked={showArchived} onChange={setShowArchived} label="Show archived" />
      </div>
      <ErrorText>{error}</ErrorText>
      {list.length === 0 ? <Empty>No agents yet. Create your first AI employee.</Empty> : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((a) => {
            const spent = spend.of(a.id);
            const b = budgetState(spent, a.monthly_budget_usd);
            return (
              <Card key={a.id} className={a.archived ? "opacity-60" : ""}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <div className="rounded-md bg-slate-100 p-2"><Bot size={18} aria-hidden="true" /></div>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-slate-900">{a.name}</h3>
                      <p className="text-sm text-slate-600">{a.provider} · {a.department}</p>
                      {a.role && <p className="truncate text-xs text-slate-500">{a.role}</p>}
                    </div>
                  </div>
                  {a.archived ? <Badge>Archived</Badge> : <StatusBadge status={a.status} />}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                  <Badge tone="blue">{ENVIRONMENTS[a.execution_environment] || a.execution_environment}</Badge>
                  <Badge>{a.execution_mode}</Badge>
                  <Badge tone={b.state === "exceeded" ? "red" : b.state === "warning" ? "amber" : "gray"} title="Spend this month / monthly budget">{fmtUsd(spent)} / {fmtUsd(a.monthly_budget_usd, 0)}</Badge>
                </div>
                <p className="mt-2 text-xs text-slate-500">{a.status_detail ? `${a.status_detail} · ` : ""}Last active {fmtAgo(a.last_active_at)}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button disabled={a.archived} onClick={() => go("conversations", { agent: a.id })}><MessageSquare size={14} /> Chat</Button>
                  <Button onClick={() => go("tasks", { agent: a.id })}><ListChecks size={14} /> Tasks</Button>
                  <Button onClick={() => setEditing(a)}><Settings2 size={14} /> Settings</Button>
                  {!a.archived && a.access?.workflow_authorization?.enabled && (() => {
                    const auto = a.access.workflow_authorization.automation || {};
                    const h = auto.hours || {};
                    return (
                      <Button variant={auto.enabled ? "primary" : "ghost"} disabled={busy || !rights.approve}
                        title={`Automatic booking is ${auto.enabled ? "ON" : "OFF"}${h.start ? ` · ${h.start}–${h.end} ${h.tz || ""}` : ""}${auto.payment ? ` · payment ${auto.payment.mode} / ${auto.payment.type} / ${auto.payment.amount}` : ""}`}
                        onClick={() => {
                          const on = !auto.enabled;
                          const msg = on
                            ? `Turn Automatic booking ON for ${a.name}?\n\nIt will book READY bookings by itself, one at a time, ${h.start ? `${h.start}–${h.end} (${h.tz || "IST"}), days ${(h.days || []).join(",")}` : "within its operating hours"}, recording ${auto.payment ? `${auto.payment.mode} / ${auto.payment.type} / ${auto.payment.amount}` : "the configured payment"}. Exceptions are held for you.`
                            : `Turn Automatic booking OFF for ${a.name}?\n\nNo new booking will start. A booking already running finishes its current steps safely and is reported.`;
                          if (window.confirm(msg)) run(async () => { await rpc("ai_os_set_auto_booking", { p_agent: a.id, p_on: on }); await reloadAgents(); });
                        }}>
                        Auto booking: {auto.enabled ? "ON" : "OFF"}
                      </Button>
                    );
                  })()}
                  {!a.archived && rights.edit && (
                    <Button variant="ghost" disabled={busy} title={a.status === "paused" ? "Resume" : "Pause"} aria-label={a.status === "paused" ? "Resume agent" : "Pause agent"}
                      onClick={() => run(async () => { await rpc("ai_os_set_agent_paused", { p_agent: a.id, p_paused: a.status !== "paused" }); await reloadAgents(); })}>
                      {a.status === "paused" ? <Play size={14} /> : <Pause size={14} />}
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {editing && <AgentEditor agent={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await reloadAgents(); await archivedQ.reload(); }} />}
    </div>
  );
}

function AgentEditor({ agent, onClose, onSaved }) {
  const { agents, rights, settings } = useAiOs();
  const mandatory = useMemo(() => settings?.mandatory_approvals || DEFAULT_APPROVAL_REQUIRED, [settings?.mandatory_approvals]);
  const [tab, setTab] = useState("identity");
  const [draft, setDraft] = useState(() => {
    // A new agent created without the approve right gets the database's safe
    // defaults for its security fields; show exactly those.
    const base = agent || rights.approve ? emptyAgent() : { ...emptyAgent(), ...safeAgentSecurity(mandatory) };
    if (!agent) return { ...base, approval_required: [...new Set([...base.approval_required, ...mandatory])] };
    const d = {};
    for (const k of EDITABLE) d[k] = agent[k] ?? base[k];
    d.access = { include_contact_details: false, ...base.access, ...(agent.access || {}) };
    d.engine_config = { ...(agent.engine_config || {}) };
    d.provider_account_id = agent.provider_account_id || "";
    return d;
  });
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setAccess = (patch) => setDraft((d) => ({ ...d, access: { ...d.access, ...patch } }));
  // Identity, model, execution mode and limits: create (new) / edit (existing).
  const canBasic = agent ? rights.edit : rights.create;
  // Approvals, access, tools, collaboration, environment, engine and budget: approve only.
  const canSecure = rights.approve;
  const canSave = canBasic || (!!agent && canSecure);
  const { busy, error, setError, run } = useAction();
  const connectorsQ = useQuery(() => supabase.from("ai_os_connectors").select("id,key,name,kind,enabled").order("name"), []);
  const locationsQ = useQuery(() => supabase.from("service_branches").select("id,name").eq("is_active", true).order("sort_order"), []);
  const historyQ = useQuery(() => supabase.from("ai_os_activity").select("*").in("entity_type", ["ai_control_agent_registry", "agent"]).eq("entity_id", agent?.id || "").order("created_at", { ascending: false }).limit(30), [agent?.id], { enabled: !!agent });
  const accountsQ = useQuery(() => supabase.from("ai_os_provider_accounts").select("id,runtime,label,host_id,auth_method,status,identity,is_default,models,server_info").order("label"), []);
  const hostsQ = useQuery(() => supabase.from("ai_os_agent_hosts").select("id,name,kind"), []);
  const runtime = runtimeForProvider(draft.provider);
  const accountChoices = (accountsQ.data || []).filter((a) => a.runtime === runtime);
  const others = agents.filter((a) => a.id !== agent?.id);
  const provider = PROVIDERS[draft.provider] || {};
  // OpenAI API: the models the chosen (or default) account's key can use.
  const chosenAccount = accountChoices.find((a) => a.id === draft.provider_account_id) || accountChoices.find((a) => a.is_default) || null;
  const local = draft.provider === SELF_HOSTED;
  const cloudAccounts = (accountsQ.data || []).filter((a) => a.runtime === "openai_api");
  const modelInfo = local ? chosenAccount?.server_info?.models?.[draft.model] : null;
  const modelChoices = runtime === "openai_api" || local
    ? (chosenAccount?.models?.length ? chosenAccount.models : [...new Set(accountChoices.flatMap((a) => a.models || []))])
    : (provider.models || []);
  const modelPrice = MODEL_PRICES[draft.model];

  async function save() {
    const problems = [
      ...(canBasic ? validateAgentBasics(draft) : []),
      ...(canSecure ? validateAgentSecurity(draft, { allowedEngineHosts: settings?.allowed_engine_hosts }) : []),
    ];
    if (problems.length) { setError(problems.join(" ")); return; }
    await run(async () => {
      let id = agent?.id;
      if (canBasic) {
        const basics = Object.fromEntries(AGENT_BASIC_FIELDS.map((k) => [k, draft[k]]));
        Object.assign(basics, { name: draft.name.trim(), instructions: draft.instructions.trim(), role: draft.role.trim(), timeout_seconds: Number(draft.timeout_seconds), max_turns: Number(draft.max_turns) });
        if (agent) {
          const changed = Object.fromEntries(Object.entries(basics).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(agent[k])));
          if (Object.keys(changed).length) await must(supabase.from(AGENT_TABLE).update(changed).eq("id", agent.id).select("id").single());
        } else {
          id = (await must(supabase.from(AGENT_TABLE).insert(basics).select("id").single())).id;
        }
      }
      if (canSecure && id) {
        const patch = agentSecurityPatch(draft, agent, mandatory);
        if (Object.keys(patch).length) await rpc("ai_os_configure_agent", { p_agent: id, p_config: patch });
        // The account binding also sets the environment to match the account's host.
        const account = accountChoices.some((a) => a.id === draft.provider_account_id) ? draft.provider_account_id : null;
        if ((account || null) !== (agent?.provider_account_id || null)) await rpc("ai_os_bind_agent_account", { p_agent: id, p_account: account });
      }
      await onSaved();
    });
  }
  async function archive() {
    await run(async () => {
      await must(supabase.from(AGENT_TABLE).update({ archived: !agent.archived }).eq("id", agent.id).select("id").single());
      await onSaved();
    });
  }

  const disabled = !canBasic;
  const secDisabled = !canSecure;
  const lockNote = !canSecure && (
    <p className="rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">
      Read only. Approvals, access rights, tools, collaboration, execution environment, engine settings and budget can only be changed by someone with the
      &quot;approve&quot; right{agent ? "" : ". New agents start read-only: no CRM modules, no tools, the mandatory approvals and a $25 budget, until an approver configures them"}.
    </p>
  );
  return (
    <Drawer open wide title={agent ? `Agent settings — ${agent.name}` : "Create agent"} onClose={onClose}
      footer={<>
        {agent && rights.edit && <Button variant="danger" disabled={busy} onClick={archive}>{agent.archived ? "Restore" : "Archive"}</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !canSave} onClick={save}>{busy ? "Saving…" : "Save agent"}</Button>
      </>}>
      <Tabs tabs={EDITOR_TABS} value={tab} onChange={setTab} />
      <ErrorText>{error}</ErrorText>

      {tab === "identity" && <div className="space-y-3">
        <Field label="Name"><Input maxLength={100} value={draft.name} disabled={disabled} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Job Card Auditor" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Department"><Select value={draft.department} disabled={disabled} onChange={(e) => set({ department: e.target.value })} options={DEPARTMENTS} /></Field>
          <Field label="Role"><Input maxLength={200} value={draft.role} disabled={disabled} onChange={(e) => set({ role: e.target.value })} placeholder="e.g. Follow-up quality auditor" /></Field>
        </div>
        {/* Not a <Field>: a <label> would press the Dictate button when its text is clicked. */}
        <div className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">Instructions</span>
          <InstructionsAssist draft={draft} disabled={disabled} onChange={(instructions) => set({ instructions })} />
          <span className="mt-1 block text-xs text-slate-500">How the agent should work: goals, tone, what to check, what to escalate. Type, dictate or let AI draft it, then check it. Never put passwords or API keys here.</span>
        </div>
      </div>}

      {tab === "engine" && <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="AI provider"><Select value={draft.provider} disabled={disabled} options={PROVIDER_NAMES}
            onChange={(e) => {
              const p = e.target.value;
              const patch = { provider: p, model: PROVIDERS[p].defaultModel, provider_account_id: "" };
              if (canSecure) {
                const browserHosts = (draft.access?.browser?.allowed_hosts || []).length;
                patch.execution_environment = p === "CRM Native" ? "crm_native" : PROVIDERS[p].adapter === "cli" ? "agent_host"
                  : p === SELF_HOSTED ? (browserHosts > 0 || draft.execution_environment === "agent_host" ? "agent_host" : "self_hosted")
                  : p === "OpenAI API" || draft.execution_environment === "self_hosted" ? "techwheels_runner"
                  : draft.execution_environment === "crm_native" ? "techwheels_runner" : draft.execution_environment;
              }
              set(patch);
            }} /></Field>
          <Field label="Model" hint={local ? (modelChoices.length ? `Installed on ${chosenAccount ? `"${chosenAccount.label}"` : "your servers"}` : "Add a server in AI Providers to list its models") : runtime === "openai_api"
            ? (modelChoices.length ? `${modelChoices.length} models available to ${chosenAccount ? `"${chosenAccount.label}"` : "your OpenAI API keys"}` : "Add an OpenAI API account (AI Providers) to list its models")
            : provider.models?.length ? `Suggested: ${provider.models.join(", ")}` : "Set by the external engine"}>
            {(runtime === "openai_api" || local) && modelChoices.length
              ? <Select value={draft.model || ""} disabled={disabled} onChange={(e) => set({ model: e.target.value })}
                  options={[["", "Choose a model"], ...(draft.model && !modelChoices.includes(draft.model) ? [[draft.model, `${draft.model} (not listed for this key)`]] : []), ...modelChoices.map((m) => [m, local || MODEL_PRICES[m] ? m : `${m} (no verified price)`])]} />
              : <>
                <Input list="ai-os-models" value={draft.model} disabled={disabled} onChange={(e) => set({ model: e.target.value })} placeholder={settings?.default_model?.[draft.provider] || provider.defaultModel || ""} />
                <datalist id="ai-os-models">{modelChoices.map((m) => <option key={m} value={m} />)}</datalist>
              </>}
            {modelInfo && <p className="mt-1 text-xs text-slate-500">Can do: {[modelInfo.chat && "text", modelInfo.vision && "vision", modelInfo.tools && "tools", modelInfo.thinking && "thinking"].filter(Boolean).join(", ")}. No charge per token.</p>}
            {runtime === "openai_api" && draft.model && (
              <p className="mt-1 text-xs text-slate-500">{modelPrice
                ? `OpenAI list price: $${modelPrice.input} input / $${modelPrice.output} output per 1M tokens`
                : "No verified price for this model: usage is estimated at the highest known rate."}</p>
            )}
          </Field>
        </div>
        {lockNote}
        <Field label="Execution environment" hint="Which execution servers run this agent. Switch is an optional, replaceable engine.">
          <Select value={draft.execution_environment} disabled={secDisabled} onChange={(e) => set({ execution_environment: e.target.value })} options={Object.entries(ENVIRONMENTS)} />
        </Field>
        {runtime && draft.provider !== "CRM Native" && (
          <Field label="Provider account" hint="Which AI Providers account this agent runs on. The default account is used when none is chosen. The CRM's own AI keys are never used.">
            <Select value={draft.provider_account_id || ""} disabled={secDisabled} onChange={(e) => {
              const id = e.target.value;
              const acct = accountChoices.find((a) => a.id === id);
              const host = (hostsQ.data || []).find((h) => h.id === acct?.host_id);
              set({ provider_account_id: id, ...(acct ? { execution_environment: host?.kind === "edge" ? "techwheels_runner" : host?.kind === "inference" ? "self_hosted" : "agent_host" } : {}) });
            }}
              options={[["", "Default account for this provider"], ...accountChoices.map((a) => {
                const host = (hostsQ.data || []).find((h) => h.id === a.host_id);
                return [a.id, `${a.label}${a.identity ? ` (${a.identity})` : ""} — ${host?.kind === "edge" ? "API key, serverless" : host?.kind === "inference" ? "own server" : "signed-in CLI"} · ${host?.kind === "inference" ? ({ signed_in: "Online", failed: "Offline", signed_out: "Switched off" }[a.status] || "Checking") : ACCOUNT_STATUS[a.status]?.label || a.status}`];
              })]} />
            {accountChoices.length === 0 && <p className="mt-1 text-xs text-amber-700">No {RUNTIMES[runtime].label} account yet. Add one in AI Providers.</p>}
          </Field>
        )}
        {local && <>
          <Field label="When the server is off" hint="Local only never sends data to a cloud provider. The task waits, and carries on when the server is back.">
            <Select value={draft.engine_config.execution_policy || "local_only"} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, execution_policy: e.target.value } })} options={Object.entries(EXECUTION_POLICIES)} />
          </Field>
          {draft.engine_config.execution_policy === "cloud_fallback" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Cloud account" hint="Billed per use, at the provider's price."><Select value={draft.engine_config.fallback_account_id || ""} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, fallback_account_id: e.target.value, fallback_model: "" } })} options={[["", "Choose an account"], ...cloudAccounts.map((a) => [a.id, a.label])]} /></Field>
              <Field label="Cloud model"><Select value={draft.engine_config.fallback_model || ""} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, fallback_model: e.target.value } })} options={[["", "Choose a model"], ...(cloudAccounts.find((a) => a.id === draft.engine_config.fallback_account_id)?.models || []).filter((m) => MODEL_PRICES[m]).map((m) => [m, m])]} /></Field>
            </div>
          )}
          {modelInfo?.thinking && <Toggle checked={draft.engine_config.thinking === true} disabled={secDisabled} onChange={(v) => set({ engine_config: { ...draft.engine_config, thinking: v } })} label="Let the model think first (slower, better on hard questions)" />}
          <Field label="Answer format (JSON Schema, optional)" hint='The final answer must match it. Leave {} for normal text.'>
            <JsonField disabled={secDisabled} rows={4} value={draft.engine_config.response_schema || {}} onChange={(v) => set({ engine_config: { ...draft.engine_config, response_schema: v && Object.keys(v).length ? v : undefined } })} />
          </Field>
        </>}
        {draft.execution_environment === "agent_host" && (
          <Field label="What the CLI may do" hint="Chat: answers only, no file or shell tools. Workspace: may read and edit files in this agent's own private folder on the agent host.">
            <Select value={draft.engine_config.cli_mode || "chat"} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, cli_mode: e.target.value } })}
              options={[["chat", "Chat only"], ["workspace", "Workspace (edit files in its own folder)"]]} />
          </Field>
        )}
        {draft.provider === "Claude Code" && !["switch", "agent_host"].includes(draft.execution_environment) && (
          <Field label="Reasoning effort" hint="Higher effort is more thorough and costs more.">
            <Select value={draft.engine_config.effort || "high"} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, effort: e.target.value } })} options={["low", "medium", "high", "xhigh", "max"]} />
          </Field>
        )}
        {(provider.adapter === "engine" && !["switch", "agent_host"].includes(draft.execution_environment)) && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Engine endpoint (https)" hint={`Host must be in Settings → Security → allowed engine hosts${(settings?.allowed_engine_hosts || []).length ? ` (${settings.allowed_engine_hosts.join(", ")})` : " (none yet)"}.`}><Input value={draft.engine_config.endpoint_url || ""} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, endpoint_url: e.target.value } })} placeholder="https://agents.example.com" /></Field>
          <Field label="Secret variable name" hint="Name of the variable on the execution server, e.g. AI_OS_SECRET_CURSOR. Never the key itself."><Input value={draft.engine_config.secret_env || ""} disabled={secDisabled} onChange={(e) => set({ engine_config: { ...draft.engine_config, secret_env: e.target.value.toUpperCase() } })} /></Field>
        </div>}
        {draft.provider === "CRM Native" && <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">CRM-native agents run fixed procedures inside Techwheels (e.g. <code>quotes-audit</code>, <code>stock-audit</code> — one <code>(e.g. <code>followup-audit</code>)lt;module(e.g. <code>followup-audit</code>)gt;-audit</code> per dealership audit). No data is sent to an AI provider.</p>}
      </div>}

      {tab === "tools" && <div className="space-y-3">
        {lockNote}
        <p className="text-sm text-slate-600">Connectors this agent may use. Admins enable connectors in the Connectors section; operations are limited by Access rights.</p>
        {connectorsQ.loading ? <Loading /> : (
          <CheckList disabled={secDisabled} value={draft.tools} onChange={(tools) => set({ tools })}
            options={(connectorsQ.data || []).map((c) => [c.key, `${c.name}${c.enabled ? "" : " (disabled)"}`, CONNECTOR_KINDS[c.kind]?.label])} />
        )}
        <p className="text-xs text-slate-500">Always available: knowledge search. With the right grants: memory, delegation, agent messaging.</p>
      </div>}

      {tab === "access" && <div className="space-y-4">
        {lockNote}
        <Field label="Permitted operations"><CheckList disabled={secDisabled} value={draft.access.operations} onChange={(operations) => setAccess({ operations })} options={Object.entries(OPERATIONS)} /></Field>
        <Field label="CRM modules (read)"><CheckList disabled={secDisabled} value={draft.access.modules} onChange={(modules) => setAccess({ modules })} options={Object.entries(CRM_MODULES)} /></Field>
        <Field label="Branches" hint="None selected = all branches. Modules without a branch (insurance renewal, telecalling, feedback) need all-branch access.">
          {locationsQ.error ? <ErrorText>{locationsQ.error}</ErrorText> : (
            <CheckList disabled={secDisabled} value={(draft.access.branches || []).map(String)} onChange={(branches) => setAccess({ branches })}
              options={(locationsQ.data || []).map((l) => [l.name, l.name])} />
          )}
        </Field>
        <Toggle disabled={secDisabled} checked={draft.access.include_contact_details} onChange={(v) => setAccess({ include_contact_details: v })} label="Allow customer contact details (names, phone numbers, email) to be read and sent to the AI provider" />
      </div>}

      {tab === "execution" && <div className="space-y-3">
        <Field label="Execution mode"><Select value={draft.execution_mode} disabled={disabled} onChange={(e) => set({ execution_mode: e.target.value })} options={Object.entries(EXECUTION_MODES)} /></Field>
        {draft.execution_mode === "scheduled" && <p className="text-sm text-slate-600">Create one or more schedules for this agent in the Schedules section.</p>}
        {draft.execution_mode === "event" && <>
          <Field label="Event types" hint="Comma-separated, e.g. job_card.created, complaint.*"><ListInput disabled={disabled} value={draft.trigger_config.events || []} onChange={(events) => set({ trigger_config: { ...draft.trigger_config, events } })} /></Field>
          <Field label="Instruction for each event"><Textarea rows={3} disabled={disabled} value={draft.trigger_config.instruction || ""} onChange={(e) => set({ trigger_config: { ...draft.trigger_config, instruction: e.target.value } })} /></Field>
        </>}
        {draft.execution_mode === "continuous" && <>
          <Field label="Interval (minutes)"><Input type="number" min={5} disabled={disabled} value={draft.trigger_config.interval_minutes || 60} onChange={(e) => set({ trigger_config: { ...draft.trigger_config, interval_minutes: Number(e.target.value) } })} /></Field>
          <Field label="Standing instruction"><Textarea rows={3} disabled={disabled} value={draft.trigger_config.instruction || ""} onChange={(e) => set({ trigger_config: { ...draft.trigger_config, instruction: e.target.value } })} /></Field>
        </>}
        {(draft.execution_mode === "event" || draft.execution_mode === "continuous") && <Field label="Advanced trigger config (JSON)" hint='Event filters, e.g. {"filter": {"branch": 4}}'><JsonField disabled={disabled} value={draft.trigger_config} onChange={(trigger_config) => set({ trigger_config })} rows={4} /></Field>}
      </div>}

      {tab === "collaboration" && <div className="space-y-4">
        {lockNote}
        {others.length === 0 ? <Empty>Create more agents to set up collaboration.</Empty> : <>
          <Field label="Can delegate tasks to" hint="Requires the 'delegate' operation."><CheckList disabled={secDisabled} value={draft.can_delegate_to} onChange={(can_delegate_to) => set({ can_delegate_to })} options={others.map((a) => [a.id, a.name, `${a.department} · ${a.provider}`])} /></Field>
          <Field label="Can message" hint="Requires the 'message' operation."><CheckList disabled={secDisabled} value={draft.can_message} onChange={(can_message) => set({ can_message })} options={others.map((a) => [a.id, a.name, a.department])} /></Field>
        </>}
      </div>}

      {tab === "controls" && <div className="space-y-4">
        {lockNote}
        <Field label="Require human approval for">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-slate-500">Always required (Settings → Security):</span>
            {mandatory.length === 0 ? <span className="text-xs text-slate-500">none</span> : mandatory.map((k) => <LockedChip key={k} title="Mandatory for every agent; change it in Settings → Security">{APPROVAL_LABELS[k] || k}</LockedChip>)}
          </div>
          <CheckList disabled={secDisabled} value={draft.approval_required.filter((k) => !mandatory.includes(k))}
            onChange={(picked) => set({ approval_required: [...new Set([...picked, ...mandatory])] })}
            options={Object.entries(OPERATIONS).filter(([k]) => k !== "read" && !mandatory.includes(k))} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Monthly budget (USD)"><Input type="number" min={0} step="1" disabled={secDisabled} value={draft.monthly_budget_usd} onChange={(e) => set({ monthly_budget_usd: e.target.value })} /></Field>
          {!local && <><Field label="Timeout per task (s)"><Input type="number" min={10} max={3600} disabled={disabled} value={draft.timeout_seconds} onChange={(e) => set({ timeout_seconds: Number(e.target.value) })} /></Field>
          <Field label="Max turns per task"><Input type="number" min={1} max={50} disabled={disabled} value={draft.max_turns} onChange={(e) => set({ max_turns: Number(e.target.value) })} /></Field></>}
          {local && <p className="text-sm text-slate-600 sm:col-span-2">Our own AI server: no limit on time, turns or tokens. A task stops only when a person cancels it, when it goes round in circles, or when the server or the model really fails.</p>}
        </div>
        {agent && <div>
          <h4 className="mb-2 text-sm font-semibold">Audit history</h4>
          {(historyQ.data || []).length === 0 ? <p className="text-sm text-slate-500">No changes recorded yet.</p> : (
            <ul className="divide-y rounded-md border text-sm">
              {historyQ.data.map((h) => <li key={h.id} className="flex justify-between gap-2 px-3 py-2"><span>{h.action}{h.detail?.changed ? `: ${h.detail.changed.join(", ")}` : ""}</span><span className="text-slate-500">{fmtTime(h.created_at)}</span></li>)}
            </ul>
          )}
        </div>}
      </div>}
    </Drawer>
  );
}
