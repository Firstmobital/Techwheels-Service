// Overview: live status of agents, runners, tasks, approvals and spend.
import React, { useMemo } from "react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, fmtUsd, useMonthSpend, useQuery } from "../../../lib/aiOs/api";
import { budgetState, monthSpend, runnerHealth } from "../../../lib/aiOs/policy";
import { useAiOs } from "./context";
import { Button, Card, Empty, Kpi, SectionHeader, StatusBadge } from "./ui";

export default function OverviewSection() {
  const { agents, agentsById, settings, go } = useAiOs();
  const tasksQ = useQuery(() => supabase.from("ai_os_tasks").select("id,status,agent_id,title,created_at,finished_at").gte("created_at", new Date(Date.now() - 86400000).toISOString()).limit(2000), [], { pollMs: 15000, realtimeTable: "ai_os_tasks" });
  const openQ = useQuery(() => supabase.from("ai_os_tasks").select("id,status").in("status", ["queued", "running", "awaiting_approval", "waiting"]).limit(2000), [], { pollMs: 15000 });
  const approvalsQ = useQuery(() => supabase.from("ai_os_approvals").select("id,summary,agent_id,requested_at").eq("status", "pending").order("requested_at").limit(6), [], { pollMs: 15000, realtimeTable: "ai_os_approvals" });
  const runnersQ = useQuery(() => supabase.from("ai_os_runners").select("*").order("last_heartbeat_at", { ascending: false }), [], { pollMs: 20000 });
  const spendQ = useMonthSpend();
  const activityQ = useQuery(() => supabase.from("ai_os_activity").select("*").order("created_at", { ascending: false }).limit(12), [], { pollMs: 20000 });

  const day = tasksQ.data || [];
  const completed = day.filter((t) => t.status === "completed").length;
  const failed = day.filter((t) => t.status === "failed").length;
  const open = openQ.data || [];
  const spend = monthSpend(spendQ.data).org;
  const pending = approvalsQ.data || [];
  const orgBudget = Number(settings?.org_monthly_budget_usd || 0);
  const b = budgetState(spend, orgBudget);
  const counts = useMemo(() => {
    const m = {};
    for (const a of agents) m[a.status] = (m[a.status] || 0) + 1;
    return m;
  }, [agents]);

  return (
    <div className="space-y-5">
      <SectionHeader title="Overview" subtitle="Live state of your AI workforce." />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="AI employees" value={agents.length} hint={`${counts.working || 0} working · ${counts.error || 0} error · ${counts.paused || 0} paused`} />
        <Kpi label="Open tasks" value={open.length} hint={`${open.filter((t) => t.status === "queued").length} queued`} />
        <Kpi label="Done (24h)" value={completed} hint={`${failed} failed`} tone={failed ? "amber" : "green"} />
        <Kpi label="Pending approvals" value={pending.length > 5 ? "5+" : pending.length} tone={pending.length ? "amber" : undefined} />
        <Kpi label="Spend this month" value={spendQ.data ? fmtUsd(spend) : "—"} hint={`of ${fmtUsd(orgBudget, 0)} budget`} tone={b.state === "exceeded" ? "red" : b.state === "warning" ? "amber" : undefined} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Agent status</h3><Button variant="ghost" onClick={() => go("employees")}>Manage</Button></div>
          {agents.length === 0 ? <Empty>No agents yet.</Empty> : (
            <ul className="divide-y text-sm">
              {agents.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">{a.name}</span> <span className="text-slate-500">· {a.provider} · {a.department}</span>
                    {a.status_detail && <span className="block truncate text-xs text-slate-500">{a.status_detail}</span>}</span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-slate-500">{fmtAgo(a.last_active_at)}<StatusBadge status={a.status} /></span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h3 className="mb-2 font-semibold">Execution servers</h3>
          {!settings?.execution_enabled && <p className="mb-2 rounded-md bg-amber-50 p-2 text-xs text-amber-800">Execution is switched off in Settings. Runners will not pick up tasks.</p>}
          {(runnersQ.data || []).length === 0 ? <p className="text-sm text-slate-500">No runner has connected yet. See docs/ai-os-platform/DEPLOYMENT.md.</p> : (
            <ul className="space-y-2 text-sm">
              {runnersQ.data.map((r) => (
                <li key={r.id} className="rounded-md border p-2">
                  <div className="flex items-center justify-between"><span className="font-mono text-xs">{r.id}</span><StatusBadge status={runnerHealth(r)} /></div>
                  <p className="text-xs text-slate-500">{(r.environments || []).join(", ")} · v{r.version || "?"} · {r.active_tasks} active · beat {fmtAgo(r.last_heartbeat_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Waiting for approval</h3><Button variant="ghost" onClick={() => go("approvals")}>Open</Button></div>
          {(approvalsQ.data || []).length === 0 ? <p className="text-sm text-slate-500">Nothing waiting.</p> : (
            <ul className="divide-y text-sm">{pending.slice(0, 5).map((a) => <li key={a.id} className="py-2"><span className="font-medium">{agentsById.get(a.agent_id)?.name || "Agent"}</span>: {a.summary}<span className="block text-xs text-slate-500">{fmtAgo(a.requested_at)}</span></li>)}</ul>
          )}
        </Card>
        <Card>
          <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Recent activity</h3><Button variant="ghost" onClick={() => go("activity")}>All</Button></div>
          {(activityQ.data || []).length === 0 ? <p className="text-sm text-slate-500">No activity yet.</p> : (
            <ul className="divide-y text-sm">{activityQ.data.map((a) => <li key={a.id} className="flex justify-between gap-2 py-1.5"><span className="min-w-0 truncate"><span className="font-mono text-xs">{a.action}</span> {a.summary}</span><span className="shrink-0 text-xs text-slate-500">{fmtAgo(a.created_at)}</span></li>)}</ul>
          )}
        </Card>
      </div>
    </div>
  );
}
