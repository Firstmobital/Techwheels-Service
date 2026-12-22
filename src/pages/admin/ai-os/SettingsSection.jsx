// Settings: kill switch, organisation budget, delegation limits, approval
// expiry, default models, data policy, security policy and the execution servers.
import React, { useEffect, useRef, useState } from "react";
import { Lock, Play, Power } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import {
  DEFAULT_APPROVAL_REQUIRED, DEFAULT_GUARDRAILS, MANDATORY_APPROVAL_OPTIONS, PROVIDERS, parseHostList, validateGuardrails,
} from "../../../lib/aiOs/constants";
import { fmtAgo, fmtTime, must, rpc, useQuery } from "../../../lib/aiOs/api";
import { runnerHealth } from "../../../lib/aiOs/policy";
import { useAiOs } from "./context";
import { Badge, Button, Card, CheckList, ErrorText, Field, Input, SectionHeader, StatusBadge, Textarea, Toggle, useAction } from "./ui";

const MODEL_PROVIDERS = ["Claude Code", "Codex", "Gemini"];

function limitsDraft(settings) {
  return {
    org_monthly_budget_usd: settings.org_monthly_budget_usd,
    max_delegation_depth: settings.max_delegation_depth,
    approval_expiry_hours: settings.approval_expiry_hours,
    max_agent_turns_without_human: settings.max_agent_turns_without_human ?? 6,
    default_model: { ...(settings.default_model || {}) },
    data_policy: settings.data_policy || "",
  };
}

function securityDraft(settings) {
  return {
    mandatory_approvals: [...(settings.mandatory_approvals || DEFAULT_APPROVAL_REQUIRED)],
    hostsText: (settings.allowed_engine_hosts || []).join("\n"),
    guardrails: { ...DEFAULT_GUARDRAILS, ...(settings.guardrails || {}) },
  };
}

// Keeps a form draft in step with polled settings, but never overwrites
// unsaved edits: the draft is re-seeded only while it is not dirty.
function useDraft(source, seed) {
  const [draft, setDraft] = useState(null);
  const dirty = useRef(false);
  const seedRef = useRef(seed);
  seedRef.current = seed;
  useEffect(() => { if (source && !dirty.current) setDraft(seedRef.current(source)); }, [source]);
  const set = (patch) => { dirty.current = true; setDraft((x) => ({ ...x, ...patch })); };
  const reset = () => { dirty.current = false; if (source) setDraft(seedRef.current(source)); };
  return { draft, set, reset, markClean: () => { dirty.current = false; }, isDirty: () => dirty.current };
}

export default function SettingsSection() {
  const { settings, reloadSettings, rights } = useAiOs();
  const limits = useDraft(settings, limitsDraft);
  const sec = useDraft(settings, securityDraft);
  const runnersQ = useQuery(() => supabase.from("ai_os_runners").select("*").order("last_heartbeat_at", { ascending: false }), [], { pollMs: 20000 });
  const { busy, error, setError, run } = useAction();
  const can = rights.edit;
  const d = limits.draft;

  async function update(fields) {
    await run(async () => { await must(supabase.from("ai_os_settings").update(fields).eq("id", 1).select("id").single()); await reloadSettings(); });
  }
  async function save() {
    const budget = Number(d.org_monthly_budget_usd);
    const depth = Number(d.max_delegation_depth);
    const expiry = Number(d.approval_expiry_hours);
    const turns = Number(d.max_agent_turns_without_human);
    if (!(budget >= 0)) { setError("Budget must be zero or more."); return; }
    if (!Number.isInteger(depth) || depth < 0 || depth > 10) { setError("Delegation depth must be 0–10."); return; }
    if (!Number.isInteger(expiry) || expiry < 1 || expiry > 720) { setError("Approval expiry must be 1–720 hours."); return; }
    if (!Number.isInteger(turns) || turns < 1 || turns > 100) { setError("Agent turns without a human must be 1–100."); return; }
    await run(async () => {
      await must(supabase.from("ai_os_settings").update({ org_monthly_budget_usd: budget, max_delegation_depth: depth, approval_expiry_hours: expiry, max_agent_turns_without_human: turns, default_model: d.default_model, data_policy: d.data_policy }).eq("id", 1).select("id").single());
      limits.markClean(); // the reload below re-seeds the form from the saved row
      await reloadSettings();
    });
  }

  if (!d || !sec.draft) return <p className="text-sm text-slate-500">Loading settings… (if this does not finish, the AI OS migration has not been applied).</p>;
  return (
    <div className="space-y-5">
      <SectionHeader title="Settings" subtitle={`Last changed ${fmtTime(settings.updated_at)}.`} />
      <ErrorText>{error}</ErrorText>
      <Card className={settings.execution_enabled ? "ring-1 ring-emerald-200" : "ring-1 ring-amber-200"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-semibold"><Power size={16} aria-hidden="true" /> Agent execution is {settings.execution_enabled ? "ON" : "OFF"}</h3>
            <p className="text-sm text-slate-600">The master switch. When off, execution servers stop picking up work immediately; queued tasks wait. Running tasks finish their current step.</p>
          </div>
          <Button variant={settings.execution_enabled ? "danger" : "success"} disabled={!can || busy} onClick={() => update({ execution_enabled: !settings.execution_enabled })}>
            {settings.execution_enabled ? "Stop all agents" : "Start agents"}
          </Button>
        </div>
      </Card>

      <Card className="space-y-3">
        <h3 className="font-semibold">Limits & policy</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Organisation budget (USD / month)" hint="All agents together. Agents also have their own budgets."><Input type="number" min={0} disabled={!can} value={d.org_monthly_budget_usd} onChange={(e) => limits.set({ org_monthly_budget_usd: e.target.value })} /></Field>
          <Field label="Max delegation depth" hint="How many agent-to-agent hand-offs a chain may have."><Input type="number" min={0} max={10} disabled={!can} value={d.max_delegation_depth} onChange={(e) => limits.set({ max_delegation_depth: Number(e.target.value) })} /></Field>
          <Field label="Approvals expire after (hours)"><Input type="number" min={1} max={720} disabled={!can} value={d.approval_expiry_hours} onChange={(e) => limits.set({ approval_expiry_hours: Number(e.target.value) })} /></Field>
          <Field label="Max agent turns without a human" hint="Loop guard: after this many agent messages in a row, the conversation is frozen until a person unfreezes it."><Input type="number" min={1} max={100} disabled={!can} value={d.max_agent_turns_without_human} onChange={(e) => limits.set({ max_agent_turns_without_human: Number(e.target.value) })} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {MODEL_PROVIDERS.map((p) => (
            <Field key={p} label={`Default ${p} model`}>
              <Input list={`models-${p}`} disabled={!can} value={d.default_model[p] || ""} onChange={(e) => limits.set({ default_model: { ...d.default_model, [p]: e.target.value } })} />
              <datalist id={`models-${p}`}>{PROVIDERS[p].models.map((m) => <option key={m} value={m} />)}</datalist>
            </Field>
          ))}
        </div>
        <Field label="Data policy" hint="Included in every agent's instructions."><Textarea rows={4} disabled={!can} value={d.data_policy} onChange={(e) => limits.set({ data_policy: e.target.value })} /></Field>
        <div className="flex gap-2">
          <Button variant="primary" disabled={!can || busy} onClick={save}>Save settings</Button>
          <Button disabled={busy} onClick={limits.reset}>Discard changes</Button>
        </div>
      </Card>

      <SecurityCard sec={sec} settings={settings} canApprove={rights.approve} reloadSettings={reloadSettings} />

      <DispatchCard canRun={rights.edit} executionEnabled={settings.execution_enabled} />

      <Card>
        <h3 className="mb-2 font-semibold">Execution servers</h3>
        <p className="mb-3 text-sm text-slate-600">
          Agents run on your own execution servers (the <code>agent-server</code> package, or the built-in Supabase runner), on a private self-hosted runner, or on a Switch deployment used as a replaceable engine.
          The CRM never depends on any one of them. AI provider accounts and API keys are managed in AI Providers: they are sealed to the server that uses them, and are separate from the CRM's own AI keys.
        </p>
        <ErrorText>{runnersQ.error}</ErrorText>
        {(runnersQ.data || []).length === 0 ? <p className="text-sm text-slate-500">No runner has registered.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500"><tr><th className="py-1">Runner</th><th>Kind</th><th>Environments</th><th>Version</th><th>Active</th><th>Heartbeat</th><th>Health</th></tr></thead>
              <tbody>
                {runnersQ.data.map((r) => (
                  <tr key={r.id} className="border-t">
                    <td className="py-1.5 font-mono text-xs">{r.id}{r.host && <span className="block font-sans text-slate-500">{r.host}</span>}</td>
                    <td>{r.kind}</td><td className="text-xs">{(r.environments || []).join(", ")}</td><td>{r.version || "—"}</td>
                    <td>{r.active_tasks}</td><td className="text-xs">{fmtAgo(r.last_heartbeat_at)}</td><td><StatusBadge status={runnerHealth(r)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function SecurityCard({ sec, settings, canApprove, reloadSettings }) {
  const { busy, error, setError, run } = useAction();
  const [saved, setSaved] = useState(false);
  const s = sec.draft;
  const g = s.guardrails;
  const setG = (patch) => { setSaved(false); sec.set({ guardrails: { ...g, ...patch } }); };
  const dis = !canApprove || busy;

  async function save() {
    const { hosts, errors: hostErrors } = parseHostList(s.hostsText);
    const guardrails = { enabled: !!g.enabled, block_contact_details: !!g.block_contact_details, block_price_commitments: !!g.block_price_commitments, max_chars: Number(g.max_chars) };
    const problems = [...hostErrors, ...validateGuardrails(guardrails)];
    if (problems.length) { setError(problems.join(" ")); return; }
    const patch = {};
    const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
    if (!same(s.mandatory_approvals, settings.mandatory_approvals)) patch.mandatory_approvals = [...s.mandatory_approvals].sort();
    if (!same(hosts, settings.allowed_engine_hosts)) patch.allowed_engine_hosts = hosts;
    if (JSON.stringify(guardrails) !== JSON.stringify({ ...DEFAULT_GUARDRAILS, ...(settings.guardrails || {}) })) patch.guardrails = guardrails;
    await run(async () => {
      if (Object.keys(patch).length) await rpc("ai_os_update_security_settings", { p_patch: patch });
      sec.markClean(); // the reload below re-seeds the form from the saved row
      await reloadSettings();
      setSaved(true);
    });
  }

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 font-semibold"><Lock size={16} aria-hidden="true" /> Security</h3>
          <p className="text-sm text-slate-600">Rules every agent must follow, whatever its own settings say. Changes are recorded in Activity.</p>
        </div>
        {!canApprove && <Badge tone="amber">Needs the &quot;approve&quot; right to change</Badge>}
      </div>
      <ErrorText>{error}</ErrorText>
      <Field label="Mandatory approvals" hint="Always added to every agent's approval list. Removing one here does not remove it from agents that already have it.">
        <CheckList disabled={dis} value={s.mandatory_approvals} onChange={(mandatory_approvals) => { setSaved(false); sec.set({ mandatory_approvals }); }} options={Object.entries(MANDATORY_APPROVAL_OPTIONS)} />
      </Field>
      <Field label="Allowed engine hosts" hint="Host names (one per line) that Cursor / Custom engine endpoints may use, e.g. agents.example.com. No https://, paths or ports. Empty = no external engine endpoints.">
        <Textarea rows={3} className="font-mono" disabled={dis} value={s.hostsText} onChange={(e) => { setSaved(false); sec.set({ hostsText: e.target.value }); }} placeholder="agents.example.com" />
      </Field>
      <div>
        <h4 className="mb-1 text-sm font-medium text-slate-700">Outbound guardrails</h4>
        <p className="mb-2 text-xs text-slate-500">Checked before any agent message leaves the CRM (Slack, Teams, Telegram, WhatsApp, Switch rooms, email). A blocked message is returned to the agent instead.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Toggle disabled={dis} checked={g.enabled} onChange={(enabled) => setG({ enabled })} label="Guardrails on" />
          <Toggle disabled={dis || !g.enabled} checked={g.block_contact_details} onChange={(block_contact_details) => setG({ block_contact_details })} label="Block customer phone numbers and email addresses" />
          <Toggle disabled={dis || !g.enabled} checked={g.block_price_commitments} onChange={(block_price_commitments) => setG({ block_price_commitments })} label="Block price / discount commitments" />
          <Field label="Maximum message length (characters)"><Input type="number" min={100} max={20000} className="w-40" disabled={dis || !g.enabled} value={g.max_chars} onChange={(e) => setG({ max_chars: e.target.value === "" ? "" : Number(e.target.value) })} /></Field>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={dis} onClick={save}>Save security settings</Button>
        <Button disabled={busy} onClick={() => { setSaved(false); sec.reset(); }}>Discard changes</Button>
        {saved && <span className="text-xs text-emerald-700">Saved.</span>}
      </div>
    </Card>
  );
}

function DispatchCard({ canRun, executionEnabled }) {
  const statusQ = useQuery(() => supabase.rpc("ai_os_dispatch_status"), [], { pollMs: 30000 });
  const { busy, error, run } = useAction();
  const [result, setResult] = useState("");
  const st = statusQ.data;
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">Execution server (built-in)</h3>
          <p className="text-sm text-slate-600">The database wakes the Supabase runner when work is queued, and a one-minute timer runs schedules and recovers stuck tasks.</p>
        </div>
        <Button disabled={!canRun || busy} title={canRun ? "Start the execution server now" : "Needs the edit right"}
          onClick={() => run(async () => {
            const ok = await rpc("ai_os_run_now");
            setResult(ok ? "Execution server started." : "Not started: dispatch is not configured.");
            await statusQ.reload();
          })}>
          <Play size={14} aria-hidden="true" /> {busy ? "Starting…" : "Run now"}
        </Button>
      </div>
      <ErrorText>{error || statusQ.error}</ErrorText>
      {result && <p className="text-xs text-slate-600" role="status">{result}</p>}
      {!st ? <p className="text-sm text-slate-500">{statusQ.loading ? "Checking…" : "Status unavailable."}</p> : (
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-slate-500">Dispatch</dt><dd>{st.configured ? <Badge tone="green">Configured</Badge> : <Badge tone="amber">Not configured</Badge>}</dd></div>
          <div><dt className="text-xs text-slate-500">Minute timer (pg_cron)</dt><dd>{st.cron ? <Badge tone="green">Active</Badge> : <Badge tone="amber">Off</Badge>}</dd></div>
          <div><dt className="text-xs text-slate-500">Last start</dt><dd>{st.last_kick_at ? `${fmtAgo(st.last_kick_at)}${st.last_kick_reason ? ` (${st.last_kick_reason})` : ""}` : "never"}{st.kicks != null && <span className="block text-xs text-slate-500">{Number(st.kicks).toLocaleString("en-IN")} starts in total</span>}</dd></div>
        </dl>
      )}
      {st && !st.configured && <p className="text-xs text-slate-500">To configure: deploy the ai-os-runner Edge Function, store its URL and the runner key as described in docs/ai-os-platform/DEPLOYMENT.md.</p>}
      {!executionEnabled && <p className="text-xs text-amber-800">Execution is switched off, so a started server will not pick up tasks.</p>}
    </Card>
  );
}
