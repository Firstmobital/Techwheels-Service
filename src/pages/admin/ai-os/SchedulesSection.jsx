// Automation Centre: cron schedules that run an agent instruction or a workflow.
import React, { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { CRON_PRESETS, expandCronMacro, isValidCron, nextRuns } from "../../../lib/aiOs/cron";
import { fmtTime, must, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, Drawer, Empty, ErrorText, Field, Input, SectionHeader, Select, Textarea, Toggle, useAction } from "./ui";

const TIMEZONES = ["Asia/Kolkata", "UTC", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York"];

export default function SchedulesSection() {
  const { agentsById, rights } = useAiOs();
  const [editing, setEditing] = useState(null);
  const schedQ = useQuery(() => supabase.from("ai_os_schedules").select("*").order("name"), [], { pollMs: 30000 });
  const wfQ = useQuery(() => supabase.from("ai_os_workflows").select("id,name,enabled").eq("archived", false).order("name"), []);
  const wfById = useMemo(() => new Map((wfQ.data || []).map((w) => [w.id, w])), [wfQ.data]);
  const { busy, error, run } = useAction();

  return (
    <div>
      <SectionHeader title="Schedules" subtitle="Run agents or workflows automatically. Times are evaluated in each schedule's time zone (default India Standard Time)."
        actions={<Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> New schedule</Button>} />
      <ErrorText>{error || schedQ.error}</ErrorText>
      {(schedQ.data || []).length === 0 ? <Empty>No schedules yet. Example: every Mon–Sat at 9:30 am, the Job Card Auditor reviews yesterday&apos;s open job cards.</Empty> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Schedule</th><th className="px-3">Runs</th><th className="px-3">When</th><th className="px-3">Next run</th><th className="px-3">Last run</th><th className="px-3" /></tr></thead>
            <tbody>
              {schedQ.data.map((s) => (
                <tr key={s.id} className="border-t">
                  <td className="px-3 py-2 font-medium">{s.name} {!s.enabled && <Badge tone="amber">Off</Badge>}</td>
                  <td className="px-3">{s.target_type === "agent" ? agentsById.get(s.agent_id)?.name || "Archived agent" : `Workflow: ${wfById.get(s.workflow_id)?.name || "—"}`}</td>
                  <td className="px-3 font-mono text-xs">{s.cron} <span className="font-sans text-slate-500">({s.timezone})</span></td>
                  <td className="px-3 text-xs">{s.enabled ? fmtTime(s.next_run_at) : "—"}</td>
                  <td className="px-3 text-xs">{fmtTime(s.last_run_at)}{s.last_status && <span className="block text-slate-500">{s.last_status}</span>}</td>
                  <td className="px-3 text-right">
                    <div className="flex justify-end gap-1">
                      {rights.edit && <Button variant="ghost" disabled={busy} onClick={() => run(async () => { await must(supabase.from("ai_os_schedules").update({ enabled: !s.enabled }).eq("id", s.id).select("id").single()); await schedQ.reload(); })}>{s.enabled ? "Pause" : "Resume"}</Button>}
                      <Button variant="ghost" onClick={() => setEditing(s)}>Edit</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {editing && <ScheduleEditor schedule={editing === "new" ? null : editing} workflows={wfQ.data || []} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await schedQ.reload(); }} />}
    </div>
  );
}

function ScheduleEditor({ schedule, workflows, onClose, onSaved }) {
  const { agents, rights } = useAiOs();
  const [d, setD] = useState(() => schedule ? { ...schedule } : {
    name: "", cron: "30 9 * * 1-6", timezone: "Asia/Kolkata", target_type: "agent", agent_id: agents[0]?.id || "", workflow_id: workflows[0]?.id || "", instruction: "", enabled: true,
  });
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const { busy, error, setError, run } = useAction();
  const can = schedule ? rights.edit : rights.create;
  const valid = isValidCron(d.cron);
  const preview = useMemo(() => {
    if (!valid) return [];
    try { return nextRuns(d.cron, 3, new Date(), d.timezone); } catch { return []; }
  }, [d.cron, d.timezone, valid]);

  async function save() {
    if (!d.name.trim()) { setError("Name is required."); return; }
    if (!valid) { setError("The cron expression is not valid."); return; }
    if (d.target_type === "agent" && (!d.agent_id || !d.instruction.trim())) { setError("Choose an agent and write the instruction it should run."); return; }
    if (d.target_type === "workflow" && !d.workflow_id) { setError("Choose a workflow."); return; }
    const fields = {
      // The database stores 5-field expressions ("@daily" is too short for its check), so expand macros.
      name: d.name.trim(), cron: expandCronMacro(d.cron), timezone: d.timezone, target_type: d.target_type, enabled: d.enabled,
      agent_id: d.target_type === "agent" ? d.agent_id : null, workflow_id: d.target_type === "workflow" ? d.workflow_id : null,
      instruction: d.target_type === "agent" ? d.instruction.trim() : "",
    };
    await run(async () => {
      if (schedule) await must(supabase.from("ai_os_schedules").update(fields).eq("id", schedule.id).select("id").single());
      else await must(supabase.from("ai_os_schedules").insert(fields).select("id").single());
      await onSaved();
    });
  }
  async function remove() {
    await run(async () => { await must(supabase.from("ai_os_schedules").delete().eq("id", schedule.id)); await onSaved(); });
  }

  return (
    <Drawer open title={schedule ? `Edit schedule — ${schedule.name}` : "New schedule"} onClose={onClose}
      footer={<>
        {schedule && rights.delete && <Button variant="danger" disabled={busy} onClick={remove}>Delete</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !can} onClick={save}>Save</Button>
      </>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Name"><Input value={d.name} maxLength={120} disabled={!can} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="Runs">
        <Select value={d.target_type} disabled={!can} onChange={(e) => {
          const target_type = e.target.value;
          // Default the newly shown picker to its first option, so what is displayed is what is saved.
          set({ target_type, agent_id: d.agent_id || agents[0]?.id || "", workflow_id: d.workflow_id || workflows[0]?.id || "" });
        }} options={[["agent", "An agent instruction"], ["workflow", "A workflow"]]} />
      </Field>
      {d.target_type === "agent" ? <>
        <Field label="Agent"><Select placeholder="Choose an agent…" value={d.agent_id} disabled={!can} onChange={(e) => set({ agent_id: e.target.value })} options={agents.map((a) => [a.id, a.name])} /></Field>
        <Field label="Instruction"><Textarea rows={4} maxLength={8000} value={d.instruction} disabled={!can} onChange={(e) => set({ instruction: e.target.value })} /></Field>
      </> : (
        <Field label="Workflow"><Select placeholder={workflows.length ? "Choose a workflow…" : "No workflows yet"} value={d.workflow_id} disabled={!can} onChange={(e) => set({ workflow_id: e.target.value })} options={workflows.map((w) => [w.id, w.name])} /></Field>
      )}
      <Field label="Preset"><div className="flex flex-wrap gap-1.5">{CRON_PRESETS.map(([label, cron]) => <Button key={cron} variant={d.cron === cron ? "primary" : "secondary"} disabled={!can} onClick={() => set({ cron })}>{label}</Button>)}</div></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cron expression" hint="minute hour day-of-month month day-of-week"><Input className="font-mono" value={d.cron} disabled={!can} onChange={(e) => set({ cron: e.target.value })} aria-invalid={!valid} /></Field>
        <Field label="Time zone"><Select value={d.timezone} disabled={!can} onChange={(e) => set({ timezone: e.target.value })} options={TIMEZONES} /></Field>
      </div>
      <div className="rounded-md bg-slate-50 p-3 text-sm">
        {valid ? <>Next runs: {preview.length ? preview.map((p) => p.toLocaleString("en-IN", { timeZone: d.timezone, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })).join(" · ") : "none in the next 5 years"}</> : <span className="text-red-700">Invalid cron expression.</span>}
      </div>
      <Toggle checked={d.enabled} disabled={!can} onChange={(enabled) => set({ enabled })} label="Enabled" />
    </Drawer>
  );
}
