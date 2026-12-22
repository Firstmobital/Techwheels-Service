// Integration Centre: CRM, Gmail, GitHub, browser, MCP servers, webhooks and
// external messaging channels. Secrets never live here — only the NAME of an
// environment variable on the execution server (AI_OS_SECRET_*).
import React, { useState } from "react";
import { Copy, Plus } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { CONNECTOR_KEY_PATTERN, CONNECTOR_KINDS, SECRET_ENV_PATTERN } from "../../../lib/aiOs/constants";
import { fmtAgo, must, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, Drawer, Empty, ErrorText, Field, Input, JsonField, ListInput, SectionHeader, Select, StatusBadge, Toggle, useAction } from "./ui";

const CONFIG_HELP = {
  crm: "No settings needed. What each agent may read is set in its Access rights.",
  gmail: 'Sends through the CRM "send-email" function. Optional: {"sender": "ai@yourdomain"}',
  github: 'Required: {"repo": "owner/name"}. Secret variable holds a fine-grained token (issues: read/write).',
  browser: 'Reads public pages only (private network addresses are blocked). Optional: {"max_bytes": 200000}',
  mcp: 'Endpoint = MCP Streamable HTTP URL. Optional: {"allowed_tools": ["search"], "approval_tools": ["create_record"], "operation": "read"}. Secret variable = bearer token.',
  webhook: 'POSTs the tool input to the endpoint. {"description": "…", "input_schema": {"type": "object", …}, "operation": "read" | "crm_write" | "external_send"}',
  slack: 'Secret variable = bot token (xoxb-…). Optional: {"default_channel": "C0123", "agent_ids": [...] or "room_id": "…", "allowed_refs": ["C0123"]}',
  teams: 'Secret variable = incoming webhook URL. Optional: {"agent_ids": [...] or "room_id": "…"}',
  telegram: 'Secret variable = bot token. Optional: {"default_chat_id": "…", "agent_ids": [...] or "room_id": "…", "allowed_refs": ["chat id"]}',
  whatsapp: 'Endpoint = your signed WhatsApp sender. Secret variable = signing secret. Optional: {"agent_ids": [...] or "room_id": "…"}',
  switch: "Connects the execution server to a Switch deployment as an AI employee (mode A: the agent server runs the model, Switch carries the rooms).",
};

const SWITCH_ID_PATTERN = /^[A-Za-z0-9._:@!-]{1,200}$/;

function inboundUrl(key) {
  const base = String(import.meta.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
  return `${base}/functions/v1/ai-os-inbound?connector=${encodeURIComponent(key)}`;
}

export default function ConnectorsSection() {
  const { rights } = useAiOs();
  const [editing, setEditing] = useState(null);
  const connQ = useQuery(() => supabase.from("ai_os_connectors").select("*").order("kind").order("name"), [], { pollMs: 30000 });
  const { busy, error, run } = useAction();

  return (
    <div>
      <SectionHeader title="Connectors" subtitle="Applications your agents can use, and channels they can talk on. Agents only get the connectors listed in their Tools."
        actions={<Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> Add connector</Button>} />
      <ErrorText>{error || connQ.error}</ErrorText>
      {(connQ.data || []).length === 0 ? <Empty>No connectors.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {connQ.data.map((c) => (
            <Card key={c.id}>
              <div className="flex items-start justify-between gap-2">
                <div><h3 className="font-semibold">{c.name}</h3><p className="text-xs text-slate-500"><span className="font-mono">{c.key}</span> · {CONNECTOR_KINDS[c.kind]?.label || c.kind}</p></div>
                <div className="flex flex-col items-end gap-1">{c.enabled ? <Badge tone="green">Enabled</Badge> : <Badge>Disabled</Badge>}<StatusBadge status={c.status} /></div>
              </div>
              {c.status_detail && <p className="mt-1 truncate text-xs text-slate-500" title={c.status_detail}>{c.status_detail}</p>}
              <p className="mt-1 text-xs text-slate-500">Checked {fmtAgo(c.last_checked_at)}{c.secret_env ? ` · secret: ${c.secret_env}` : ""}</p>
              <div className="mt-3 flex gap-2">
                {rights.approve && <Button disabled={busy} onClick={() => run(async () => { await rpc("ai_os_configure_connector", { p_connector: c.id, p_patch: { enabled: !c.enabled } }); await connQ.reload(); })}>{c.enabled ? "Disable" : "Enable"}</Button>}
                <Button onClick={() => setEditing(c)}>Configure</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && <ConnectorEditor connector={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await connQ.reload(); }} />}
    </div>
  );
}

function ConnectorEditor({ connector, onClose, onSaved }) {
  const { rights, agents } = useAiOs();
  const [d, setD] = useState(() => connector ? { ...connector, endpoint_url: connector.endpoint_url || "", secret_env: connector.secret_env || "", config: connector.config || {} }
    : { key: "", name: "", kind: "mcp", endpoint_url: "", config: {}, secret_env: "", enabled: false });
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const setConfig = (patch) => setD((x) => ({ ...x, config: { ...x.config, ...patch } }));
  const { busy, error, setError, run } = useAction();
  // Name: create (new) / edit (existing). Settings JSON: create (new) / approve.
  // Endpoint, secret variable and enabled: approve only (ai_os_configure_connector).
  const canName = connector ? rights.edit : rights.create;
  const canConfig = connector ? rights.approve : rights.create;
  const canSecure = rights.approve;
  const can = canName || canConfig || canSecure;
  const isChannel = !!CONNECTOR_KINDS[d.kind]?.channel;
  const isSwitch = d.kind === "switch";
  const [copied, setCopied] = useState(false);

  async function save() {
    if (!connector && !CONNECTOR_KEY_PATTERN.test(d.key)) { setError("Key must be 2–40 lowercase letters, digits or _ and start with a letter."); return; }
    if (!d.name.trim()) { setError("Name is required."); return; }
    if (canSecure) {
      if (d.endpoint_url && !/^https:\/\/[^/\s]+/.test(d.endpoint_url)) { setError("Endpoint must use https://"); return; }
      if (d.secret_env && !SECRET_ENV_PATTERN.test(d.secret_env)) { setError("Secret variable must look like AI_OS_SECRET_NAME (never paste the secret itself)."); return; }
      if (["mcp", "webhook", "whatsapp", "switch"].includes(d.kind) && !d.endpoint_url.trim() && d.enabled) {
        setError(isSwitch ? "A Switch connector needs the Switch base URL." : "This connector needs an endpoint URL."); return;
      }
    }
    if (isSwitch && canConfig) {
      if (d.config.agent_id && !SWITCH_ID_PATTERN.test(String(d.config.agent_id))) { setError("Switch agent id contains unsupported characters."); return; }
      if (d.enabled && !d.config.agent_id) { setError("Enter the Switch agent id before enabling."); return; }
    }
    const config = isSwitch ? { ...d.config, mode: "A", room_ids: d.config.room_ids || [] } : d.config;
    await run(async () => {
      let id = connector?.id;
      if (connector) {
        if (canName && d.name.trim() !== connector.name) await must(supabase.from("ai_os_connectors").update({ name: d.name.trim() }).eq("id", id).select("id").single());
      } else {
        // Connectors are always created disabled, without endpoint or secret; an approver adds those.
        id = (await must(supabase.from("ai_os_connectors").insert({ key: d.key, name: d.name.trim(), kind: d.kind, config }).select("id").single())).id;
      }
      const patch = {};
      if (canConfig && connector && JSON.stringify(config) !== JSON.stringify(connector.config || {})) patch.config = config;
      if (canSecure) {
        const endpoint = d.endpoint_url.trim() || null;
        const secret = d.secret_env || null;
        if (endpoint !== (connector?.endpoint_url || null)) patch.endpoint_url = endpoint;
        if (secret !== (connector?.secret_env || null)) patch.secret_env = secret;
        if (d.enabled !== !!connector?.enabled) patch.enabled = d.enabled;
      }
      if (Object.keys(patch).length) await rpc("ai_os_configure_connector", { p_connector: id, p_patch: patch });
      await onSaved();
    });
  }
  async function remove() {
    await run(async () => { await must(supabase.from("ai_os_connectors").delete().eq("id", connector.id)); await onSaved(); });
  }

  return (
    <Drawer open title={connector ? `Configure — ${connector.name}` : "Add connector"} onClose={onClose}
      footer={<>
        {connector && rights.delete && <Button variant="danger" disabled={busy} onClick={remove}>Delete</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !can} onClick={save}>Save</Button>
      </>}>
      <ErrorText>{error}</ErrorText>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type"><Select value={d.kind} disabled={!!connector || !rights.create} onChange={(e) => set({ kind: e.target.value })} options={Object.entries(CONNECTOR_KINDS).map(([k, v]) => [k, v.label])} /></Field>
        <Field label="Key" hint="Used in tool names, e.g. mcp__key__tool."><Input className="font-mono" value={d.key} disabled={!!connector || !rights.create} onChange={(e) => set({ key: e.target.value.toLowerCase() })} /></Field>
      </div>
      <Field label="Name"><Input value={d.name} maxLength={100} disabled={!canName} onChange={(e) => set({ name: e.target.value })} /></Field>
      {!canSecure && (
        <p className="rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">
          {connector ? "The endpoint, secret variable, settings and on/off switch" : "The endpoint, secret variable and on/off switch"} can only be changed by someone with the &quot;approve&quot; right.
          {!connector && " New connectors are created disabled; an approver adds the endpoint and secret and enables them."}
        </p>
      )}
      {isSwitch && <p className="rounded-md bg-sky-50 p-2 text-xs text-sky-900">{CONFIG_HELP.switch} Register an agent on your Switch server first, then enter its id here. The Switch API key is read from the secret variable on the execution server; it is never stored in the CRM.</p>}
      <Field label={isSwitch ? "Switch base URL (https)" : "Endpoint URL (https)"} hint={isSwitch ? "e.g. https://switch.example.com — the execution server connects to its agent WebSocket and REST API." : undefined}>
        <Input value={d.endpoint_url} disabled={!canSecure} onChange={(e) => set({ endpoint_url: e.target.value })} placeholder="https://" />
      </Field>
      <Field label={isSwitch ? "Switch API key variable" : "Secret variable name"} hint={isSwitch ? "Name of the variable on the execution server that holds the Switch agent API key, e.g. AI_OS_SECRET_SWITCH_SALES." : "Set this variable on the execution server. The value never enters the CRM database."}>
        <Input className="font-mono" value={d.secret_env} disabled={!canSecure} onChange={(e) => set({ secret_env: e.target.value.toUpperCase() })} placeholder={isSwitch ? "AI_OS_SECRET_SWITCH" : "AI_OS_SECRET_SLACK_BOT"} />
      </Field>
      {isSwitch ? <>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Switch agent id" hint="The id Switch returned when the agent was registered."><Input className="font-mono" value={d.config.agent_id || ""} disabled={!canConfig} onChange={(e) => setConfig({ agent_id: e.target.value.trim() })} /></Field>
          <Field label="Registration name" hint="The agent name on Switch, e.g. tw-sales-auditor."><Input className="font-mono" value={d.config.registration_name || ""} disabled={!canConfig} onChange={(e) => setConfig({ registration_name: e.target.value.trim() })} /></Field>
        </div>
        <Field label="Answering AI Employee" hint="The CRM agent that receives messages addressed to this Switch agent and replies through it. It must run on the long-running execution server (not the built-in edge runner), which holds the Switch connection.">
          <Select value={d.config.crm_agent_id || ""} disabled={!canConfig} placeholder="Choose an AI Employee…"
            onChange={(e) => setConfig({ crm_agent_id: e.target.value || undefined })}
            options={(agents || []).filter((a) => !a.archived).map((a) => [a.id, a.name])} />
        </Field>
        <Field label="Rooms" hint="Comma-separated Switch room ids to bridge into CRM conversations. Messages from these rooms become channel conversations; replies are external sends and follow the approval and guardrail rules.">
          <ListInput className="font-mono" value={d.config.room_ids || []} disabled={!canConfig} onChange={(room_ids) => setConfig({ room_ids })} />
        </Field>
        <p className="text-xs text-slate-500">Mode A: this server runs the model with its own tools and approvals; Switch only delivers messages.</p>
      </> : (
        <Field label="Settings (JSON)" hint={CONFIG_HELP[d.kind]}><JsonField value={d.config} disabled={!canConfig} onChange={(config) => set({ config })} rows={6} /></Field>
      )}
      <Toggle checked={d.enabled} disabled={!canSecure} onChange={(enabled) => set({ enabled })} label="Enabled" />
      {isChannel && (d.key || connector) && (
        <Card className="space-y-2 bg-slate-50 text-sm">
          <h4 className="font-semibold">Inbound messages</h4>
          <p>Point the {CONNECTOR_KINDS[d.kind].label} webhook / event subscription at:</p>
          <div className="flex items-center gap-2">
            <code className="block flex-1 break-all rounded bg-white p-2 text-xs ring-1 ring-slate-200">{inboundUrl(d.key)}</code>
            <Button variant="ghost" aria-label="Copy URL" onClick={() => { void navigator.clipboard?.writeText(inboundUrl(d.key)); setCopied(true); }}><Copy size={14} /></Button>
          </div>
          {copied && <p className="text-xs text-emerald-700">Copied.</p>}
          <p className="text-xs text-slate-600">
            Verification secret: set the Supabase Edge Function secret <code>{(d.secret_env || "AI_OS_SECRET_…") + "_INBOUND"}</code> to
            {d.kind === "slack" && " the Slack app signing secret."}
            {d.kind === "telegram" && " the secret_token you pass to setWebhook."}
            {d.kind === "teams" && " the outgoing-webhook security token (base64)."}
            {d.kind === "whatsapp" && " the HMAC secret your WhatsApp gateway signs with (x-techwheels-signature: sha256=…)."}
            {" "}Unsigned or wrongly signed requests are rejected and logged.
          </p>
        </Card>
      )}
    </Drawer>
  );
}
