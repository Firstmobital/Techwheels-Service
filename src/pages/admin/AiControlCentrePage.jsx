// Techwheels AI OS — one integrated multi-agent platform inside the CRM.
// Route: /admin/ai-control-centre  (module "ai_control_centre")
import React, { Suspense, lazy, useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Activity, BarChart3, BookOpen, Bot, CalendarClock, DoorOpen, LayoutDashboard, ListChecks,
  FileUp, Globe, HeartPulse, KeyRound, MessagesSquare, Plug, Settings, ShieldCheck, Workflow,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAgents, useQuery, useSettings } from "../../lib/aiOs/api";
import { runnerHealth } from "../../lib/aiOs/policy";
import { useAiOsRight } from "../../lib/aiOs/rights";
import { AiOsContext } from "./ai-os/context";
import { Loading } from "./ai-os/ui";

const SECTIONS = [
  ["overview", "Overview", LayoutDashboard, lazy(() => import("./ai-os/OverviewSection"))],
  ["employees", "AI Employees", Bot, lazy(() => import("./ai-os/EmployeesSection"))],
  ["migrations", "Agent Migrations", FileUp, lazy(() => import("./ai-os/MigrationsSection"))],
  ["conversations", "Conversations", MessagesSquare, lazy(() => import("./ai-os/ConversationsSection"))],
  ["rooms", "Rooms", DoorOpen, lazy(() => import("./ai-os/RoomsSection"))],
  ["tasks", "Tasks", ListChecks, lazy(() => import("./ai-os/TasksSection"))],
  ["workflows", "Workflows", Workflow, lazy(() => import("./ai-os/WorkflowsSection"))],
  ["schedules", "Schedules", CalendarClock, lazy(() => import("./ai-os/SchedulesSection"))],
  ["providers", "AI Providers", KeyRound, lazy(() => import("./ai-os/ProvidersSection"))],
  ["connectors", "Connectors", Plug, lazy(() => import("./ai-os/ConnectorsSection"))],
  ["browser", "Browser & Credentials", Globe, lazy(() => import("./ai-os/BrowserSection"))],
  ["knowledge", "Knowledge", BookOpen, lazy(() => import("./ai-os/KnowledgeSection"))],
  ["approvals", "Approvals", ShieldCheck, lazy(() => import("./ai-os/ApprovalsSection"))],
  ["activity", "Activity", Activity, lazy(() => import("./ai-os/ActivitySection"))],
  ["usage", "Usage & Cost", BarChart3, lazy(() => import("./ai-os/UsageSection"))],
  ["health", "System Health", HeartPulse, lazy(() => import("./ai-os/SystemHealthSection"))],
  ["settings", "Settings", Settings, lazy(() => import("./ai-os/SettingsSection"))],
];

export default function AiControlCentrePage() {
  const view = useAiOsRight("view");
  const create = useAiOsRight("create");
  const edit = useAiOsRight("edit");
  const del = useAiOsRight("delete");
  const approve = useAiOsRight("approve");
  const [params, setParams] = useSearchParams();
  const tab = SECTIONS.some((s) => s[0] === params.get("tab")) ? params.get("tab") : "overview";

  const enabled = view.allowed && !view.checking;
  const agentsQ = useAgents();
  const settingsQ = useSettings();
  const approvalsQ = useQuery(() => supabase.from("ai_os_approvals").select("id").eq("status", "pending").limit(100), [], { pollMs: 15000, enabled });
  const runnersQ = useQuery(() => supabase.from("ai_os_runners").select("id,status,last_heartbeat_at,environments"), [], { pollMs: 30000, enabled });

  const go = useCallback((nextTab, extra = {}) => {
    const p = new URLSearchParams({ tab: nextTab });
    for (const [k, v] of Object.entries(extra)) if (v != null && v !== "") p.set(k, v);
    setParams(p);
  }, [setParams]);

  const ctx = useMemo(() => {
    const agents = agentsQ.data || [];
    return {
      rights: { view: view.allowed, create: create.allowed, edit: edit.allowed, delete: del.allowed, approve: approve.allowed },
      agents,
      agentsById: new Map(agents.map((a) => [a.id, a])),
      reloadAgents: agentsQ.reload,
      settings: settingsQ.data,
      reloadSettings: settingsQ.reload,
      params,
      go,
    };
  }, [agentsQ.data, agentsQ.reload, settingsQ.data, settingsQ.reload, view.allowed, create.allowed, edit.allowed, del.allowed, approve.allowed, params, go]);

  if (view.checking) return <p className="p-6">Checking access…</p>;
  if (!view.allowed) return <p className="p-6" role="alert">Access denied. Ask an administrator for the "AI Control Centre" module.</p>;

  const pendingApprovals = (approvalsQ.data || []).length;
  const onlineRunners = (runnersQ.data || []).filter((r) => runnerHealth(r) === "online").length;
  const Active = SECTIONS.find((s) => s[0] === tab)[3];

  return (
    <AiOsContext.Provider value={ctx}>
      <div className="min-h-full bg-slate-50">
        <header className="border-b border-slate-200 bg-white px-4 py-3 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-2xl font-semibold text-slate-900">Techwheels AI OS</h1>
              <p className="text-sm text-slate-600">AI employees, conversations, workflows and controls — inside the CRM.</p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className={`rounded-full px-2.5 py-1 font-medium ${settingsQ.data?.execution_enabled ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                Execution {settingsQ.data?.execution_enabled ? "ON" : "OFF"}
              </span>
              <span className={`rounded-full px-2.5 py-1 font-medium ${onlineRunners ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                {onlineRunners} execution server{onlineRunners === 1 ? "" : "s"} online
              </span>
            </div>
          </div>
          {settingsQ.data && !settingsQ.data.execution_enabled && (
            <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Execution is switched off. Messages and tasks are recorded, but no agent runs and no data is sent to an AI provider until an administrator turns execution on in Settings.
            </p>
          )}
        </header>
        <div className="flex flex-col md:flex-row">
          <nav aria-label="AI OS sections" className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white p-2 md:w-56 md:shrink-0 md:flex-col md:overflow-visible md:border-b-0 md:border-r md:p-3">
            {SECTIONS.map((section) => { const [key, label, Icon] = section; return (
              <button key={key} type="button" onClick={() => go(key)} aria-current={tab === key ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium ${tab === key ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
                <Icon size={16} aria-hidden="true" />
                <span className="flex-1">{label}</span>
                {key === "approvals" && pendingApprovals > 0 && <span className={`rounded-full px-1.5 text-xs ${tab === key ? "bg-white text-slate-900" : "bg-amber-500 text-white"}`}>{pendingApprovals}</span>}
              </button>
            ); })}
          </nav>
          <main className="min-w-0 flex-1 p-4 md:p-6">
            <Suspense fallback={<Loading />}>
              <Active />
            </Suspense>
          </main>
        </div>
      </div>
    </AiOsContext.Provider>
  );
}
