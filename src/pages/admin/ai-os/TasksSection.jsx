// Tasks: the work queue across all agents, including delegations between agents.
import React, { useMemo, useState } from "react";
import { GitBranch, Plus } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { OPEN_TASK_STATUSES, TASK_STATUSES } from "../../../lib/aiOs/constants";
import { fmtAgo, fmtTime, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, Drawer, Empty, ErrorText, Field, Input, Select, SectionHeader, StatusBadge, Textarea, useAction } from "./ui";

export default function TasksSection() {
  const { agents, agentsById, params, go, rights } = useAiOs();
  const agentFilter = params.get("agent") || "";
  const taskId = params.get("task");
  const [status, setStatus] = useState("open");
  const [creating, setCreating] = useState(false);
  const tasksQ = useQuery(() => {
    let q = supabase.from("ai_os_tasks").select("id,title,kind,status,agent_id,priority,parent_task_id,delegated_by_agent_id,depth,created_at,started_at,finished_at,error,attempts,not_before")
      .order("created_at", { ascending: false }).limit(300);
    if (agentFilter) q = q.eq("agent_id", agentFilter);
    if (status === "open") q = q.in("status", OPEN_TASK_STATUSES);
    else if (status !== "all") q = q.eq("status", status);
    return q;
  }, [agentFilter, status], { pollMs: 15000, realtimeTable: "ai_os_tasks" });
  const tasks = tasksQ.data || [];
  const setParam = (extra) => go("tasks", { agent: agentFilter, ...extra });

  return (
    <div>
      <SectionHeader title="Tasks" subtitle="Everything agents are doing, waiting on, or have finished — including work they delegated to each other."
        actions={<Button variant="primary" disabled={!rights.create || agents.length === 0} onClick={() => setCreating(true)}><Plus size={16} /> Assign task</Button>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select aria-label="Agent filter" className="w-56" value={agentFilter} onChange={(e) => setParam({ agent: e.target.value })} options={[["", "All agents"], ...agents.map((a) => [a.id, a.name])]} />
        <Select aria-label="Status filter" className="w-48" value={status} onChange={(e) => setStatus(e.target.value)} options={[["open", "Open"], ["all", "All"], ...TASK_STATUSES.map((s) => [s, s.replace(/_/g, " ")])]} />
        {rights.edit && (status === "failed" || status === "all") && (
          <div className="flex flex-col gap-2">
            <RetryFailedButton agentFilter={agentFilter} providerLimitOnly onDone={tasksQ.reload} label="Retry failed (provider limit)" emptyMsg="No failed provider-limit tasks to re-queue." />
            <RetryFailedButton agentFilter={agentFilter} providerLimitOnly={false} onDone={tasksQ.reload} label="Retry failed (infra / timeout)" emptyMsg="No failed infra or timeout tasks to re-queue." />
          </div>
        )}
      </div>
      <ErrorText>{tasksQ.error}</ErrorText>
      {tasks.length === 0 ? <Empty>No tasks match.</Empty> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-3 py-2">Task</th><th className="px-3">Agent</th><th className="px-3">Kind</th><th className="px-3">Status</th><th className="px-3">Created</th></tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id} className="cursor-pointer border-t hover:bg-slate-50" onClick={() => setParam({ task: t.id })}>
                  <td className="px-3 py-2">
                    <button type="button" className="text-left font-medium hover:underline" onClick={(e) => { e.stopPropagation(); setParam({ task: t.id }); }}>{t.title}</button>
                    {t.delegated_by_agent_id && <span className="ml-1 inline-flex items-center gap-0.5 text-xs text-slate-500"><GitBranch size={12} aria-hidden="true" />from {agentsById.get(t.delegated_by_agent_id)?.name || "agent"}</span>}
                    {t.error && <span className="block truncate text-xs text-red-600">{t.error}</span>}
                  </td>
                  <td className="px-3">{agentsById.get(t.agent_id)?.name || "—"}</td>
                  <td className="px-3"><Badge>{t.kind}</Badge></td>
                  <td className="px-3"><StatusBadge status={t.status} /></td>
                  <td className="px-3 text-xs text-slate-500">{fmtAgo(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {creating && <CreateTask defaultAgent={agentFilter} onClose={() => setCreating(false)} onCreated={async (id) => { setCreating(false); await tasksQ.reload(); setParam({ task: id }); }} />}
      {taskId && <TaskDetail id={taskId} onClose={() => setParam({})} onOpen={(id) => setParam({ task: id })} onChanged={tasksQ.reload} />}
    </div>
  );
}

function RetryFailedButton({ agentFilter, providerLimitOnly, label, emptyMsg, onDone }) {
  const { busy, error, run } = useAction();
  const [msg, setMsg] = useState("");
  async function retry() {
    setMsg("");
    const n = await run(async () => rpc("ai_os_retry_failed_tasks", { p_agent: agentFilter || null, p_provider_limit_only: providerLimitOnly, p_limit: 50 }));
    setMsg(n ? `Re-queued ${n} task(s). They will use each employee's current AI provider account.` : emptyMsg);
    await onDone();
  }
  return (
    <div className="flex flex-col gap-1">
      <Button disabled={busy} onClick={retry}>{label}</Button>
      {error && <span className="text-xs text-red-600">{error}</span>}
      {msg && <span className="text-xs text-slate-600">{msg}</span>}
    </div>
  );
}

function CreateTask({ defaultAgent, onClose, onCreated }) {
  const { agents } = useAiOs();
  const [agent, setAgent] = useState(defaultAgent || agents[0]?.id || "");
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [priority, setPriority] = useState(5);
  const { busy, error, setError, run } = useAction();
  async function create() {
    if (!title.trim() || !instruction.trim()) { setError("Title and instruction are required."); return; }
    await run(async () => onCreated(await rpc("ai_os_create_task", { p_agent: agent, p_title: title.trim(), p_instruction: instruction.trim(), p_priority: Number(priority), p_input: {} })));
  }
  return (
    <Drawer open title="Assign a task" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={create}>Queue task</Button></>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Agent"><Select value={agent} onChange={(e) => setAgent(e.target.value)} options={agents.map((a) => [a.id, `${a.name} (${a.department})`])} /></Field>
      <Field label="Title"><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Audit overdue follow-ups for Jaipur" /></Field>
      <Field label="Instruction"><Textarea rows={8} maxLength={20000} value={instruction} onChange={(e) => setInstruction(e.target.value)} /></Field>
      <Field label="Priority" hint="0 = lowest, 9 = highest. Chat replies run at 7."><Input type="number" min={0} max={9} value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
    </Drawer>
  );
}

function TaskDetail({ id, onClose, onOpen, onChanged }) {
  const { agentsById, rights, go } = useAiOs();
  const taskQ = useQuery(() => supabase.from("ai_os_tasks").select("*").eq("id", id).maybeSingle(), [id], { pollMs: 10000, realtimeTable: "ai_os_tasks" });
  const childrenQ = useQuery(() => supabase.from("ai_os_tasks").select("id,title,status,agent_id").eq("parent_task_id", id).order("created_at"), [id], { pollMs: 15000 });
  const approvalsQ = useQuery(() => supabase.from("ai_os_approvals").select("*").eq("task_id", id).order("requested_at"), [id], { pollMs: 15000 });
  const usageQ = useQuery(() => supabase.from("ai_os_usage").select("input_tokens,output_tokens,cost_usd").eq("task_id", id), [id]);
  const { busy, error, run } = useAction();
  const [approving, setApproving] = useState(false);
  const t = taskQ.data;
  const transcript = useMemo(() => (Array.isArray(t?.state?.transcript) ? t.state.transcript : Array.isArray(t?.result?.log) ? t.result.log : []), [t]);
  const usage = (usageQ.data || []).reduce((s, u) => ({ inp: s.inp + (Number(u.input_tokens) || 0), out: s.out + (Number(u.output_tokens) || 0), cost: s.cost + (Number(u.cost_usd) || 0) }), { inp: 0, out: 0, cost: 0 });

  return (
    <>
    <Drawer open wide title={t ? t.title : "Task"} onClose={onClose}
      footer={t && <>
        {OPEN_TASK_STATUSES.includes(t.status) && rights.edit && <Button variant="danger" disabled={busy} onClick={() => run(async () => { await rpc("ai_os_cancel_task", { p_task: id }); await Promise.all([taskQ.reload(), onChanged()]); })}>Cancel task</Button>}
        {t.status === "completed" && t.input?.read_only && t.input?.watch && rights.approve && <Button variant="primary" disabled={busy} onClick={() => setApproving(true)}>Approve live run</Button>}
        {t.input?.live && OPEN_TASK_STATUSES.includes(t.status) && <Button onClick={() => go("browser", { agent: t.agent_id })}>Watch live</Button>}
        {["failed", "cancelled"].includes(t.status) && rights.edit && (!t.input?.live || /weekly limit|rate limit/i.test(t.error || "")) && <Button disabled={busy} onClick={() => run(async () => { await rpc("ai_os_retry_task", { p_task: id }); await Promise.all([taskQ.reload(), onChanged()]); })}>Retry</Button>}
        <Button onClick={onClose}>Close</Button>
      </>}>
      <ErrorText>{error || taskQ.error}</ErrorText>
      {!t ? <p className="text-sm text-slate-500">Loading…</p> : <>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge status={t.status} /><Badge>{t.kind}</Badge><Badge tone="blue">{agentsById.get(t.agent_id)?.name || "Agent"}</Badge>
          <span className="text-slate-500">Priority {t.priority} · attempt {t.attempts}/{t.max_attempts} · depth {t.depth}</span>
        </div>
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
          <dt className="text-slate-500">Created</dt><dd>{fmtTime(t.created_at)}</dd>
          <dt className="text-slate-500">Started</dt><dd>{fmtTime(t.started_at)}</dd>
          <dt className="text-slate-500">Finished</dt><dd>{fmtTime(t.finished_at)}</dd>
          <dt className="text-slate-500">Runner</dt><dd className="font-mono text-xs">{t.runner_id || "—"}</dd>
          <dt className="text-slate-500">Usage</dt><dd>{usage.inp.toLocaleString()} in / {usage.out.toLocaleString()} out · ${usage.cost.toFixed(4)}</dd>
          {t.not_before && <><dt className="text-slate-500">Retry after</dt><dd>{fmtTime(t.not_before)}</dd></>}
        </dl>
        <div className="flex flex-wrap gap-2">
          {t.parent_task_id && <Button variant="ghost" onClick={() => onOpen(t.parent_task_id)}>Open parent task</Button>}
          {t.conversation_id && <Button variant="ghost" onClick={() => go("conversations", { c: t.conversation_id })}>Open conversation</Button>}
          {t.workflow_run_id && <Button variant="ghost" onClick={() => go("workflows", { run: t.workflow_run_id })}>Open workflow run</Button>}
        </div>
        <section><h4 className="mb-1 text-sm font-semibold">Instruction</h4><pre className="whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-sm">{t.instruction}</pre></section>
        {t.output && <section><h4 className="mb-1 text-sm font-semibold">Result</h4><pre className="whitespace-pre-wrap rounded-md bg-emerald-50 p-3 text-sm">{t.output}</pre></section>}
        {t.error && <section><h4 className="mb-1 text-sm font-semibold text-red-700">Error</h4><pre className="whitespace-pre-wrap rounded-md bg-red-50 p-3 text-sm text-red-800">{t.error}</pre></section>}
        {(childrenQ.data || []).length > 0 && <section><h4 className="mb-1 text-sm font-semibold">Delegated sub-tasks</h4>
          <ul className="divide-y rounded-md border text-sm">{childrenQ.data.map((c) => <li key={c.id}><button type="button" className="flex w-full justify-between px-3 py-1.5 text-left hover:bg-slate-50" onClick={() => onOpen(c.id)}><span>{c.title} <span className="text-slate-500">→ {agentsById.get(c.agent_id)?.name}</span></span><StatusBadge status={c.status} /></button></li>)}</ul></section>}
        {(approvalsQ.data || []).length > 0 && <section><h4 className="mb-1 text-sm font-semibold">Approvals</h4>
          <ul className="divide-y rounded-md border text-sm">{approvalsQ.data.map((a) => <li key={a.id} className="flex justify-between gap-2 px-3 py-1.5"><span>{a.summary}{a.decision_note && <span className="block text-xs text-slate-500">Note: {a.decision_note}</span>}</span><StatusBadge status={a.status} /></li>)}</ul></section>}
        {transcript.length > 0 && <section><h4 className="mb-1 text-sm font-semibold">Working log</h4>
          <ol className="space-y-1.5 text-xs">
            {transcript.map((e, i) => (
              <li key={i} className="rounded-md border p-2">
                <span className="font-semibold">{e.role}</span>
                {e.text && <p className="mt-0.5 line-clamp-6 whitespace-pre-wrap">{e.text}</p>}
                {(e.tool_calls || []).map((c) => <p key={c.id} className="mt-0.5 font-mono">→ {c.name}({JSON.stringify(c.input).slice(0, 300)})</p>)}
                {(e.results || []).map((r) => <p key={r.id} className={`mt-0.5 font-mono ${r.is_error ? "text-red-700" : "text-slate-600"}`}>← {String(r.content).slice(0, 300)}</p>)}
              </li>
            ))}
          </ol></section>}
      </>}
    </Drawer>
    {/* After the task drawer so the approval drawer is drawn on top of it. */}
    {approving && t && <ApproveLiveRun precheck={t} onClose={() => setApproving(false)} onStarted={async (liveId) => { setApproving(false); await onChanged(); onOpen(liveId); }} />}
    </>
  );
}

// One consolidated approval for one booking: what the pre-check verified, the
// CRM payment, and the payment the agent will record. After this, the steps of
// the predefined workflow for this booking run without further approvals.
function ApproveLiveRun({ precheck, onClose, onStarted }) {
  const previewQ = useQuery(() => supabase.rpc("ai_os_live_run_preview", { p_precheck: precheck.id }), [precheck.id]);
  const p = previewQ.data;
  const { busy, error, setError, run } = useAction();
  const [pay, setPay] = useState(null);
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const d = p?.default_payment || {};
  const crm = p?.crm_payment || null;
  const form = pay || { mode: d.mode || "", type: d.type || "", amount: d.amount ?? "", form60: !!d.form60 };
  const ready = String(p?.verdict || "").toUpperCase().startsWith("READY");
  const differs = crm && crm.amount != null && form.amount !== "" && Number(crm.amount) !== Number(form.amount);
  const row = p?.row || {};
  const show = (k) => (row[k] == null || row[k] === "" ? "—" : String(row[k]));
  async function start() {
    if (p?.requires_payment && (!form.mode || !form.type || !(Number(form.amount) > 0))) { setError("Enter the verified payment mode, type and amount."); return; }
    if (!checked) { setError("Confirm that you verified the booking and the payment."); return; }
    await run(async () => onStarted(await rpc("ai_os_approve_live_run", { p_precheck: precheck.id, p_note: note, p_payment: p?.requires_payment ? { mode: form.mode, type: form.type, amount: Number(form.amount), form60: !!form.form60 } : null })));
  }
  return (
    <Drawer open title={`Approve live booking — ${precheck.input?.subject || ""}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !p || p.open_live_run} onClick={start}>Approve and start</Button></>}>
      <ErrorText>{error || previewQ.error}</ErrorText>
      {!p ? <p className="text-sm text-slate-500">Loading…</p> : <>
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge tone={ready ? "green" : "amber"}>{p.verdict ? `Pre-check: ${p.verdict}` : "Pre-check gave no verdict"}</Badge>
          {p.open_live_run && <Badge tone="red">Another live booking is still running</Badge>}
          {(p.ledger || []).length > 0 && <Badge tone="amber">Ledger: {(p.ledger || []).map((l) => `${l.kind} ${l.status}`).join(", ")}</Badge>}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">Booking (row)</dt><dd>{p.table} {p.row_key}</dd>
          <dt className="text-slate-500">Customer</dt><dd>{show("customer_name")}</dd>
          <dt className="text-slate-500">Mobile</dt><dd>{show("customer_phone")}</dd>
          <dt className="text-slate-500">Opportunity</dt><dd>{show("crm_opty_id")}</dd>
          <dt className="text-slate-500">Model / variant</dt><dd>{show("model")} · {show("variant_name")}</dd>
          <dt className="text-slate-500">VC</dt><dd>{show("child_vc")}</dd>
          <dt className="text-slate-500">Branch (location)</dt><dd>{show("location_id")}</dd>
          <dt className="text-slate-500">Dealer account</dt><dd>{p.dealer_account || "—"}</dd>
          <dt className="text-slate-500">Workflow</dt><dd>{p.workflow || "The agent's procedures"}</dd>
          <dt className="text-slate-500">CRM payment</dt><dd>{crm ? `${crm.mode || "?"} · ${crm.amount ?? "?"}` : "—"}</dd>
        </dl>
        {p.requires_payment && <section className="space-y-2">
          <h4 className="text-sm font-semibold">Payment the agent will record (exactly this, one payment row)</h4>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Mode">{(p.payment_modes || []).length ? <Select value={form.mode} placeholder="Choose…" onChange={(e) => setPay({ ...form, mode: e.target.value })} options={p.payment_modes.map((m) => [m, m])} /> : <Input value={form.mode} onChange={(e) => setPay({ ...form, mode: e.target.value })} />}</Field>
            <Field label="Type">{(p.payment_types || []).length ? <Select value={form.type} placeholder="Choose…" onChange={(e) => setPay({ ...form, type: e.target.value })} options={p.payment_types.map((m) => [m, m])} /> : <Input value={form.type} onChange={(e) => setPay({ ...form, type: e.target.value })} />}</Field>
            <Field label="Amount (Rs)"><Input type="number" min={1} value={form.amount} onChange={(e) => setPay({ ...form, amount: e.target.value })} /></Field>
          </div>
          {differs && <p className="text-sm text-amber-700">This differs from the CRM booking amount ({crm.amount}). Approve only if this is the payment the customer actually made.</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!form.form60} onChange={(e) => setPay({ ...form, form60: e.target.checked })} /> The customer has no PAN and gave a Form 60 declaration</label>
        </section>}
        <Field label="Note for the agent (optional)"><Textarea rows={3} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} /></Field>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>I verified this booking and its payment. Run the booking workflow for this booking only: within it, nothing asks again. Anything outside it, a protected field (mobile, Source), another amount, or a changed customer or opty stops it. Each quote, Sales Order and payment can happen only once.</span></label>
      </>}
    </Drawer>
  );
}
