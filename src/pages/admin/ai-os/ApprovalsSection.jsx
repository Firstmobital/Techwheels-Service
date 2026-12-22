// Approval Centre: human sign-off for sensitive agent actions (external sends,
// CRM writes, code changes, gated workflow steps).
import React, { useState } from "react";
import { Check, Play, X } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, fmtTime, rpc, useQuery } from "../../../lib/aiOs/api";
import { approveAndRunCrmAction, isCrmActionApproval } from "../../../lib/aiOs/crmActions";
import { useAiOs } from "./context";
import { Badge, Button, Card, Empty, ErrorText, SectionHeader, Select, StatusBadge, Textarea, useAction } from "./ui";

export default function ApprovalsSection() {
  const { agentsById, rights, go } = useAiOs();
  const [status, setStatus] = useState("pending");
  const apQ = useQuery(() => {
    let q = supabase.from("ai_os_approvals").select("*, ai_os_tasks(title,instruction,conversation_id)").order("requested_at", { ascending: status === "pending" }).limit(200);
    if (status !== "all") q = q.eq("status", status);
    return q;
  }, [status], { pollMs: 15000, realtimeTable: "ai_os_approvals" });
  // Allow-list of CRM actions agents may propose (public.ai_os_crm_actions).
  const actionsQ = useQuery(() => supabase.from("ai_os_crm_actions").select("rpc,module,description,args_schema,enabled"), []);
  const actionsByRpc = new Map((actionsQ.data || []).map((x) => [x.rpc, x]));

  return (
    <div>
      <SectionHeader title="Approvals" subtitle="Agents pause here before doing anything you marked as needing approval. Rejected tool calls are returned to the agent as denied." />
      <div className="mb-3 flex gap-2">
        <Select aria-label="Status" className="w-48" value={status} onChange={(e) => setStatus(e.target.value)}
          options={[["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["expired", "Expired"], ["cancelled", "Cancelled"], ["all", "All"]]} />
      </div>
      {!rights.approve && <p className="mb-3 rounded-md bg-amber-50 p-2 text-sm text-amber-800">You can see approvals but need the &quot;approve&quot; right to decide them.</p>}
      <ErrorText>{apQ.error}</ErrorText>
      <ErrorText>{actionsQ.error}</ErrorText>
      {(apQ.data || []).length === 0 ? <Empty>{status === "pending" ? "Nothing is waiting for approval." : "No approvals."}</Empty> : (
        <div className="space-y-3">
          {apQ.data.map((a) => <ApprovalCard key={a.id} a={a} agent={agentsById.get(a.agent_id)} canDecide={rights.approve} onDone={apQ.reload} go={go} actionsByRpc={actionsByRpc} />)}
        </div>
      )}
    </div>
  );
}

function ApprovalCard({ a, agent, canDecide, onDone, go, actionsByRpc }) {
  const [note, setNote] = useState("");
  const [showPayload, setShowPayload] = useState(false);
  const [ran, setRan] = useState("");
  const { busy, error, run } = useAction();
  const decide = (approve) => run(async () => { await rpc("ai_os_decide_approval", { p_approval: a.id, p_approve: approve, p_note: note || null }); await onDone(); });
  const expired = a.expires_at && new Date(a.expires_at) < new Date();
  const crm = isCrmActionApproval(a);
  const action = crm ? actionsByRpc.get(a.payload.rpc) : null;
  const runnable = crm && action && action.enabled !== false;
  const approveAndRun = () => run(async () => {
    // Re-read the allow-list row so a just-disabled action cannot run.
    const { data: fresh, error: err } = await supabase.from("ai_os_crm_actions").select("rpc,module,description,args_schema,enabled").eq("rpc", a.payload.rpc).eq("enabled", true).maybeSingle();
    if (err) throw new Error(err.message);
    // Re-read the approval too: run exactly what is stored now, and only while it is still pending.
    const loadApproval = async () => {
      const { data, error: e } = await supabase.from("ai_os_approvals").select("*").eq("id", a.id).maybeSingle();
      if (e) throw new Error(e.message);
      return data;
    };
    const current = await loadApproval();
    if (!current) throw new Error("This approval no longer exists.");
    const out = await approveAndRunCrmAction({
      approval: current, action: fresh, note, reload: loadApproval,
      callRpc: (name, args) => rpc(name, args), // runs as the signed-in approver (RLS + RPC checks apply)
      decide: (decisionNote) => rpc("ai_os_decide_approval", { p_approval: a.id, p_approve: true, p_note: decisionNote }),
      recordResult: (result) => rpc("ai_os_record_action_result", { p_approval: a.id, p_result: result }),
    });
    setRan(`Ran ${a.payload.rpc}: ${out.summary}${out.recorded ? "" : " (result summary kept in the decision note only)"}`);
    await onDone();
  });
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="whitespace-pre-line font-medium">{a.summary}</p>
          <p className="text-xs text-slate-500">{agent?.name || "Agent"} · {a.kind === "workflow_step" ? "workflow step" : a.action} · requested {fmtAgo(a.requested_at)}{a.expires_at ? ` · expires ${fmtTime(a.expires_at)}` : ""}</p>
          {a.ai_os_tasks && <p className="mt-0.5 text-xs text-slate-500">Task: <button type="button" className="underline" onClick={() => go("tasks", { task: a.task_id })}>{a.ai_os_tasks.title}</button></p>}
        </div>
        <div className="flex items-center gap-1">{expired && a.status === "pending" && <Badge tone="red">Expired</Badge>}<StatusBadge status={a.status} /></div>
      </div>
      {crm && <CrmActionDetails a={a} action={action} />}
      <PreviewTable preview={a.payload?.preview} />
      {crm && a.payload?.result !== undefined && <p className="mt-2 text-sm text-slate-600">Recorded result: <code className="text-xs">{JSON.stringify(a.payload.result)}</code></p>}
      {ran && <p className="mt-2 rounded-md bg-emerald-50 p-2 text-sm text-emerald-800">{ran}</p>}
      <button type="button" className="mt-2 text-xs text-slate-600 underline" onClick={() => setShowPayload(!showPayload)} aria-expanded={showPayload}>{showPayload ? "Hide details" : "Show exact action"}</button>
      {showPayload && <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-slate-50 p-2 text-xs">{JSON.stringify(a.payload, null, 2)}</pre>}
      {a.decision_note && <p className="mt-2 text-sm text-slate-600">Note: {a.decision_note} {a.decided_at && <span className="text-xs text-slate-500">({fmtTime(a.decided_at)})</span>}</p>}
      {a.status === "pending" && canDecide && (
        <div className="mt-3 space-y-2">
          <ErrorText>{error}</ErrorText>
          {!expired && <Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note to the agent (e.g. why you rejected it)" aria-label="Decision note" />}
          {expired ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-slate-600">This request expired and can no longer be approved or rejected.</p>
              {/* ai_os_decide_approval records the expiry (and fails the waiting task) for an expired request. */}
              <Button disabled={busy} onClick={() => decide(false)}>Mark as expired</Button>
            </div>
          ) : crm ? (
            <div className="space-y-2">
              {!runnable && <p className="text-sm text-amber-800">{a.payload.rpc} is not an enabled action in the CRM action allow-list, so it cannot be run. Reject it.</p>}
              <div className="flex gap-2">
                <Button variant="success" disabled={busy || !runnable} onClick={approveAndRun} title="Runs the action under your own login, then approves"><Play size={14} /> Approve &amp; run</Button>
                <Button variant="danger" disabled={busy} onClick={() => decide(false)}><X size={14} /> Reject</Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="success" disabled={busy} onClick={() => decide(true)}><Check size={14} /> Approve</Button>
              <Button variant="danger" disabled={busy} onClick={() => decide(false)}><X size={14} /> Reject</Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// The exact CRM action an agent proposed: the RPC, what it does, and the literal
// arguments that "Approve & run" will pass.
function CrmActionDetails({ a, action }) {
  return (
    <div className="mt-2 rounded-md border border-slate-200 p-2 text-sm">
      <p><span className="text-slate-500">CRM action:</span> <code className="font-semibold">{a.payload.rpc}</code>{action?.module && <span className="ml-2"><Badge>{action.module}</Badge></span>}</p>
      <p className="text-slate-600">{action ? action.description : "Not in the CRM action allow-list."}</p>
      {a.payload.reason && <p className="mt-1 text-slate-600"><span className="text-slate-500">Agent&apos;s reason:</span> {a.payload.reason}</p>}
      <p className="mt-1 text-xs text-slate-500">Arguments (passed exactly as shown):</p>
      <pre className="max-h-48 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(a.payload.args ?? {}, null, 2)}</pre>
    </div>
  );
}

// Readable before/after tables for field edits and row corrections.
function PreviewTable({ preview }) {
  if (!preview) return null;
  const cell = "border-t px-2 py-1 align-top";
  if (preview.kind === "field_edit" && Array.isArray(preview.fields)) {
    return (
      <table className="mt-2 w-full text-left text-xs">
        <thead><tr className="text-slate-500"><th className="px-2">Field</th><th className="px-2">New value</th></tr></thead>
        <tbody>{preview.fields.map((f, i) => <tr key={i}><td className={cell}>{f.field}</td><td className={`${cell} font-mono`}>{f.value}</td></tr>)}</tbody>
      </table>
    );
  }
  if (preview.kind === "row_corrections" && Array.isArray(preview.rows)) {
    return (
      <div className="mt-2">
        {preview.disclosure && <p className="mb-1 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Side effects: {preview.disclosure}</p>}
        <table className="w-full text-left text-xs">
          <thead><tr className="text-slate-500"><th className="px-2">Row</th><th className="px-2">Change</th><th className="px-2">Evidence</th></tr></thead>
          <tbody>{preview.rows.map((r) => (
            <tr key={String(r.key)}>
              <td className={cell}>{r.before?.customer_name || r.key}{r.before?.crm_opty_id ? <div className="text-slate-500">{r.before.crm_opty_id}</div> : null}</td>
              <td className={`${cell} font-mono`}>{Object.entries(r.set || {}).map(([k, v]) => <div key={k}>{k}: {String(r.expect?.[k] ?? "—")} → {v}</div>)}</td>
              <td className={cell}>{r.evidence}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }
  if (preview.transaction) {
    return <p className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Transactional step: {preview.transaction.kind.replace(/_/g, " ")} for {preview.transaction.subject}. Recorded in the ledger; it can run only once.</p>;
  }
  return null;
}
