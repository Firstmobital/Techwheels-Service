// Workflow Builder: multi-agent pipelines with dependencies, approval gates,
// templated hand-offs ({{steps.key.output}}) and manual / schedule / event triggers.
import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Play, Plus, Trash2 } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { DEPARTMENTS } from "../../../lib/aiOs/constants";
import { validateSteps } from "../../../lib/aiOs/workflow";
import { fmtAgo, fmtTime, must, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import {
  Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, JsonField, ListInput, SectionHeader, Select, StatusBadge, Tabs, Textarea, Toggle, useAction,
} from "./ui";

export default function WorkflowsSection() {
  const { rights, params, go } = useAiOs();
  const [editing, setEditing] = useState(null);
  const [starting, setStarting] = useState(null);
  const wfQ = useQuery(() => supabase.from("ai_os_workflows").select("*").eq("archived", false).order("name"), [], { pollMs: 30000 });
  const runsQ = useQuery(() => supabase.from("ai_os_workflow_runs").select("id,workflow_id,status,triggered_by,started_at,finished_at,error").order("started_at", { ascending: false }).limit(50),
    [], { pollMs: 15000 });
  const wfById = useMemo(() => new Map((wfQ.data || []).map((w) => [w.id, w])), [wfQ.data]);
  const runId = params.get("run");

  return (
    <div className="space-y-5">
      <SectionHeader title="Workflows" subtitle="Chain agents into repeatable processes. Each step runs when the steps it depends on are complete."
        actions={<Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> New workflow</Button>} />
      <ErrorText>{wfQ.error}</ErrorText>
      {(wfQ.data || []).length === 0 ? <Empty>No workflows yet. Example: Job Card Auditor finds overdue job cards → AI COO writes a summary → (approval) → Accounts Agent emails branch heads.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {wfQ.data.map((w) => (
            <Card key={w.id}>
              <div className="flex items-start justify-between gap-2">
                <div><h3 className="font-semibold">{w.name}</h3><p className="text-xs text-slate-500">{w.department || "Any department"} · v{w.version} · {(w.steps || []).length} steps · trigger: {w.trigger_type}</p></div>
                {!w.enabled && <Badge tone="amber">Disabled</Badge>}
              </div>
              {w.description && <p className="mt-1 text-sm text-slate-600">{w.description}</p>}
              <div className="mt-3 flex gap-2">
                <Button variant="primary" disabled={!rights.create || !w.enabled} onClick={() => setStarting(w)}><Play size={14} /> Run</Button>
                <Button onClick={() => setEditing(w)}>Edit</Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card className="p-0">
        <h3 className="border-b px-4 py-2 font-semibold">Recent runs</h3>
        {(runsQ.data || []).length === 0 ? <p className="p-4 text-sm text-slate-500">No runs yet.</p> : (
          <ul className="divide-y text-sm">
            {runsQ.data.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => go("workflows", { run: r.id })} className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-slate-50">
                  <span><span className="font-medium">{wfById.get(r.workflow_id)?.name || "Workflow"}</span> <span className="text-slate-500">· {r.triggered_by} · {fmtAgo(r.started_at)}</span>
                    {r.error && <span className="block text-xs text-red-600">{r.error}</span>}</span>
                  <StatusBadge status={r.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {editing && <WorkflowEditor workflow={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await wfQ.reload(); }} />}
      {starting && <StartRun workflow={starting} onClose={() => setStarting(null)} onStarted={async (id) => { setStarting(null); await runsQ.reload(); go("workflows", { run: id }); }} />}
      {runId && <RunDetail id={runId} wfById={wfById} onClose={() => go("workflows")} onChanged={runsQ.reload} />}
    </div>
  );
}

function newStep(index, agents) {
  return { key: `step_${index + 1}`, name: `Step ${index + 1}`, agent_id: agents[0]?.id || "", instruction: "", depends_on: [], requires_approval: false };
}

function WorkflowEditor({ workflow, onClose, onSaved }) {
  const { agents, agentsById, rights } = useAiOs();
  const [tab, setTab] = useState("steps");
  const [draft, setDraft] = useState(() => workflow ? {
    name: workflow.name, description: workflow.description, department: workflow.department || "", trigger_type: workflow.trigger_type,
    trigger_config: workflow.trigger_config || {}, steps: workflow.steps || [], enabled: workflow.enabled,
  } : { name: "", description: "", department: "", trigger_type: "manual", trigger_config: {}, steps: [newStep(0, agents)], enabled: true });
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const setStep = (i, patch) => set({ steps: draft.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i, dir) => { const s = [...draft.steps]; const [x] = s.splice(i, 1); s.splice(i + dir, 0, x); set({ steps: s }); };
  const remove = (i) => {
    const key = draft.steps[i].key;
    set({ steps: draft.steps.filter((_, j) => j !== i).map((s) => ({ ...s, depends_on: (s.depends_on || []).filter((d) => d !== key) })) });
  };
  const { busy, error, setError, run } = useAction();
  const can = workflow ? rights.edit : rights.create;
  const problems = useMemo(() => validateSteps(draft.steps, new Set(agentsById.keys())), [draft.steps, agentsById]);

  async function save() {
    if (!draft.name.trim()) { setError("Name is required."); return; }
    if (problems.length) { setError(problems.join(" ")); return; }
    if (draft.trigger_type === "event" && !(draft.trigger_config.events || []).length) { setError("Event-triggered workflows need at least one event type."); return; }
    const fields = { ...draft, name: draft.name.trim(), department: draft.department || null };
    await run(async () => {
      if (workflow) await must(supabase.from("ai_os_workflows").update(fields).eq("id", workflow.id).select("id").single());
      else await must(supabase.from("ai_os_workflows").insert(fields).select("id").single());
      await onSaved();
    });
  }
  async function archive() {
    await run(async () => { await must(supabase.from("ai_os_workflows").update({ archived: true }).eq("id", workflow.id).select("id").single()); await onSaved(); });
  }

  return (
    <Drawer open wide title={workflow ? `Edit workflow — ${workflow.name}` : "New workflow"} onClose={onClose}
      footer={<>
        {workflow && rights.edit && <Button variant="danger" disabled={busy} onClick={archive}>Archive</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !can} onClick={save}>Save workflow</Button>
      </>}>
      <Tabs tabs={[["steps", "Steps"], ["details", "Details & trigger"]]} value={tab} onChange={setTab} />
      <ErrorText>{error}</ErrorText>
      {tab === "details" && <div className="space-y-3">
        <Field label="Name"><Input value={draft.name} maxLength={120} disabled={!can} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Description"><Textarea rows={3} value={draft.description} disabled={!can} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Field label="Department"><Select value={draft.department} disabled={!can} onChange={(e) => set({ department: e.target.value })} options={[["", "Any"], ...DEPARTMENTS]} /></Field>
        <Field label="Trigger" hint="Scheduled workflows are timed in the Schedules section.">
          <Select value={draft.trigger_type} disabled={!can} onChange={(e) => set({ trigger_type: e.target.value })} options={[["manual", "Manual"], ["schedule", "Schedule"], ["event", "CRM event"]]} />
        </Field>
        {draft.trigger_type === "event" && <>
          <Field label="Event types" hint="Comma-separated, e.g. job_card.created, complaint.*"><ListInput disabled={!can} value={draft.trigger_config.events || []}
            onChange={(events) => set({ trigger_config: { ...draft.trigger_config, events } })} /></Field>
          <Field label="Trigger config (JSON)" hint='Optional payload filter, e.g. {"filter": {"branch": "Sitapura"}}. The event payload is available as {{input.*}}.'>
            <JsonField disabled={!can} value={draft.trigger_config} onChange={(trigger_config) => set({ trigger_config })} rows={4} /></Field>
        </>}
        <Toggle checked={draft.enabled} disabled={!can} onChange={(enabled) => set({ enabled })} label="Enabled" />
      </div>}
      {tab === "steps" && <div className="space-y-3">
        <p className="text-xs text-slate-500">Reference run input with <code>{"{{input.name}}"}</code> and an earlier step&apos;s result with <code>{"{{steps.step_1.output}}"}</code> (the step must be a dependency).</p>
        {draft.steps.map((s, i) => (
          <Card key={i} className="space-y-2 bg-slate-50">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">Step {i + 1}</span>
              <div className="flex gap-1">
                <Button variant="ghost" aria-label="Move up" disabled={!can || i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></Button>
                <Button variant="ghost" aria-label="Move down" disabled={!can || i === draft.steps.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></Button>
                <Button variant="ghost" aria-label="Remove step" disabled={!can || draft.steps.length === 1} onClick={() => remove(i)}><Trash2 size={14} /></Button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <Field label="Name"><Input value={s.name} disabled={!can} onChange={(e) => setStep(i, { name: e.target.value })} /></Field>
              <Field label="Key"><Input value={s.key} disabled={!can} className="font-mono" onChange={(e) => setStep(i, { key: e.target.value.toLowerCase() })} /></Field>
              <Field label="Agent"><Select value={s.agent_id} disabled={!can} onChange={(e) => setStep(i, { agent_id: e.target.value })} options={[["", "Choose…"], ...agents.map((a) => [a.id, a.name])]} /></Field>
            </div>
            <Field label="Instruction"><Textarea rows={3} value={s.instruction} disabled={!can} onChange={(e) => setStep(i, { instruction: e.target.value })} /></Field>
            {draft.steps.length > 1 && <Field label="Runs after">
              <CheckList disabled={!can} value={s.depends_on || []} onChange={(depends_on) => setStep(i, { depends_on })} options={draft.steps.filter((o) => o.key !== s.key).map((o) => [o.key, o.name || o.key])} />
            </Field>}
            <Toggle disabled={!can} checked={!!s.requires_approval} onChange={(requires_approval) => setStep(i, { requires_approval })} label="Require human approval before this step starts" />
          </Card>
        ))}
        <Button disabled={!can || draft.steps.length >= 50} onClick={() => set({ steps: [...draft.steps, { ...newStep(draft.steps.length, agents), depends_on: draft.steps.length ? [draft.steps[draft.steps.length - 1].key] : [] }] })}><Plus size={14} /> Add step</Button>
        {problems.length > 0 && <ul className="list-disc pl-5 text-xs text-amber-800">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      </div>}
    </Drawer>
  );
}

function StartRun({ workflow, onClose, onStarted }) {
  const [input, setInput] = useState({});
  const { busy, error, run } = useAction();
  return (
    <Drawer open title={`Run — ${workflow.name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => run(async () => onStarted(await rpc("ai_os_start_workflow", { p_workflow: workflow.id, p_input: input })))}>Start run</Button></>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Run input (JSON)" hint="Available to step instructions as {{input.<field>}}."><JsonField value={input} onChange={setInput} rows={6} /></Field>
    </Drawer>
  );
}

function RunDetail({ id, wfById, onClose, onChanged }) {
  const { agentsById, rights, go } = useAiOs();
  const runQ = useQuery(() => supabase.from("ai_os_workflow_runs").select("*").eq("id", id).maybeSingle(), [id], { pollMs: 10000 });
  const tasksQ = useQuery(() => supabase.from("ai_os_tasks").select("id,workflow_step_key,status,output,error").eq("workflow_run_id", id), [id], { pollMs: 10000, realtimeTable: "ai_os_tasks" });
  const { busy, error, run } = useAction();
  const r = runQ.data;
  const byKey = new Map((tasksQ.data || []).map((t) => [t.workflow_step_key, t]));
  return (
    <Drawer open wide title={r ? `${wfById.get(r.workflow_id)?.name || "Workflow"} run` : "Workflow run"} onClose={onClose}
      footer={<>{r?.status === "running" && rights.edit && <Button variant="danger" disabled={busy} onClick={() => run(async () => { await rpc("ai_os_cancel_workflow_run", { p_run: id }); await Promise.all([runQ.reload(), onChanged()]); })}>Cancel run</Button>}<Button onClick={onClose}>Close</Button></>}>
      <ErrorText>{error || runQ.error}</ErrorText>
      {r && <>
        <div className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge status={r.status} /><span className="text-slate-500">v{r.workflow_version} · {r.triggered_by} · started {fmtTime(r.started_at)} · finished {fmtTime(r.finished_at)}</span></div>
        {r.error && <p className="text-sm text-red-700">{r.error}</p>}
        {Object.keys(r.input || {}).length > 0 && <pre className="rounded-md bg-slate-50 p-2 text-xs">{JSON.stringify(r.input, null, 2)}</pre>}
        <ol className="space-y-2">
          {(r.steps_snapshot || []).map((s) => {
            const t = byKey.get(s.key);
            return (
              <li key={s.key} className="rounded-md border p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span><span className="font-medium">{s.name || s.key}</span> <span className="text-slate-500">· {agentsById.get(s.agent_id)?.name || "agent"}{(s.depends_on || []).length ? ` · after ${s.depends_on.join(", ")}` : ""}{s.requires_approval ? " · approval gate" : ""}</span></span>
                  <StatusBadge status={t?.status || "pending"} label={t ? undefined : "not started"} />
                </div>
                {t?.output && <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-slate-700">{t.output}</p>}
                {t?.error && <p className="mt-1 text-red-700">{t.error}</p>}
                {t && <Button variant="ghost" className="mt-1" onClick={() => go("tasks", { task: t.id })}>Open task</Button>}
              </li>
            );
          })}
        </ol>
      </>}
    </Drawer>
  );
}
