// AI System Health: live connectivity, workers, providers, integrations,
// queue and execution failures, from one server-side snapshot
// (ai_os_system_health) refreshed every 15 seconds.
import React from "react";
import { CheckCircle2, CircleSlash, RefreshCw, TriangleAlert, XCircle } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, fmtTime, fmtUsd, rpc, useQuery } from "../../../lib/aiOs/api";
import {
  dispatchVerdict, failureVerdict, integrationsVerdict, overallVerdict, providerStatus, queueVerdict, workerVerdict,
} from "../../../lib/aiOs/health";
import { RUNTIMES } from "../../../lib/aiOs/providerCatalog";
import { useAiOs } from "./context";
import { Badge, Button, Card, Empty, ErrorText, Kpi, Loading, SectionHeader, StatusBadge, useAction } from "./ui";

const STATE = {
  ok: { tone: "green", label: "Healthy", Icon: CheckCircle2, color: "text-emerald-600" },
  warn: { tone: "amber", label: "Attention", Icon: TriangleAlert, color: "text-amber-600" },
  down: { tone: "red", label: "Failing", Icon: XCircle, color: "text-red-600" },
  off: { tone: "gray", label: "Off", Icon: CircleSlash, color: "text-slate-400" },
};

function StateBadge({ state }) {
  const s = STATE[state] || STATE.off;
  return <Badge tone={s.tone}><s.Icon size={12} aria-hidden="true" />{s.label}</Badge>;
}

function Check({ title, verdict, children }) {
  const s = STATE[verdict.state] || STATE.off;
  return (
    <Card className="space-y-1 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold"><s.Icon size={16} className={s.color} aria-hidden="true" />{title}</h3>
        <StateBadge state={verdict.state} />
      </div>
      <p className="text-xs text-slate-600">{verdict.reason}</p>
      {children}
    </Card>
  );
}

function Table({ head, rows, empty }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <thead className="text-xs uppercase text-slate-500"><tr>{head.map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{rows}</tbody>
      </table>
    </div>
  );
}

const Td = ({ children, className = "" }) => <td className={`px-2 py-1.5 align-top ${className}`}>{children}</td>;

export default function SystemHealthSection() {
  const { rights } = useAiOs();
  const q = useQuery(() => supabase.rpc("ai_os_system_health"), [], { pollMs: 15000 });
  const accountsQ = useQuery(() => supabase.from("ai_os_provider_accounts").select("id,runtime,status,last_test_ok,last_test_at,last_test_detail"), [], { pollMs: 30000 });
  const { busy, error, run } = useAction();
  const h = q.data;

  if (q.loading && !h) return <Loading label="Checking systems…" />;
  if (!h) return <ErrorText>{q.error || "Health snapshot unavailable."}</ErrorText>;

  const now = Date.now();
  const verdicts = {
    dispatch: dispatchVerdict(h, now), workers: workerVerdict(h, now), queue: queueVerdict(h, now),
    failures: failureVerdict(h), integrations: integrationsVerdict(h),
  };
  const providers = providerStatus(accountsQ.data || [], RUNTIMES).filter((p) => p.state !== "off");
  const providerVerdict = providers.some((p) => p.state === "ok")
    ? { state: providers.some((p) => p.state === "down") ? "warn" : "ok", reason: `${providers.filter((p) => p.state === "ok").length} provider(s) have a working account.` }
    : providers.length
      ? { state: providers.some((p) => p.state === "down") ? "down" : "warn", reason: "Provider accounts are set up, but none is signed in and passing yet." }
      : { state: h.execution_enabled ? "down" : "off", reason: "No AI provider account is set up. Add one in AI Providers (the CRM's own AI keys are not used)." };
  const overall = overallVerdict([...Object.values(verdicts), providerVerdict]);
  const d = h.dispatch || {};
  const byStatus = h.queue?.by_status || {};

  async function runCheck() {
    await run(async () => {
      await rpc("ai_os_run_now");
      // The execution server heartbeats and records provider checks as it runs.
      await new Promise((r) => setTimeout(r, 6000));
      await q.reload();
    });
  }

  return (
    <div className="space-y-4">
      <SectionHeader
        title="System health"
        subtitle={`Live status of the AI execution platform · updated ${fmtAgo(h.generated_at)}`}
        actions={<>
          <StateBadge state={overall} />
          <Button onClick={() => q.reload()} aria-label="Refresh"><RefreshCw size={14} />Refresh</Button>
          {rights.edit && <Button variant="primary" disabled={busy || !h.execution_enabled} onClick={runCheck}>{busy ? "Checking…" : "Run check now"}</Button>}
        </>}
      />
      <ErrorText>{error || q.error}</ErrorText>
      {!h.execution_enabled && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Execution is switched off, so no agent work runs. Turn it on in Settings when you are ready.</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Check title="Connectivity (execution server)" verdict={verdicts.dispatch}>
          <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
            <li>Runner URL {d.runner_url_set ? "set" : "missing"} · key {d.runner_key ? "in Vault" : "missing"} · pg_net {d.pg_net ? "available" : "missing"}</li>
            <li>Every-minute tick {d.cron_job ? "scheduled" : "missing"} · last start {fmtAgo(d.last_kick_at)} ({d.last_kick_reason || "—"})</li>
          </ul>
        </Check>
        <Check title="Workers" verdict={verdicts.workers} />
        <Check title="AI providers" verdict={providerVerdict}>
          <div className="mt-1 flex flex-wrap gap-1">
            {providers.map((p) => (
              <Badge key={p.key} tone={STATE[p.state].tone} title={p.lastTest ? `Tested ${fmtTime(p.lastTest.last_test_at)}${p.lastTest.last_test_detail ? ` — ${p.lastTest.last_test_detail}` : ""}` : "Not tested yet"}>
                {p.label}: {p.signedIn}/{p.accounts} signed in{p.lastTest ? (p.lastTest.last_test_ok ? ", test passed" : ", test failed") : ""}
              </Badge>
            ))}
          </div>
        </Check>
        <Check title="Integrations" verdict={verdicts.integrations} />
        <Check title="Queue" verdict={verdicts.queue} />
        <Check title="Execution failures" verdict={verdicts.failures} />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Kpi label="Queued" value={byStatus.queued || 0} hint={h.queue?.oldest_queued_at ? `oldest ${fmtAgo(h.queue.oldest_queued_at)}` : "none waiting"} />
        <Kpi label="Running" value={byStatus.running || 0} />
        <Kpi label="Awaiting approval" value={h.queue?.pending_approvals || 0} tone={h.queue?.pending_approvals ? "amber" : undefined} />
        <Kpi label="Completed (24h)" value={h.last_24h?.completed || 0} tone="green" />
        <Kpi label="Failed (24h)" value={h.last_24h?.failed || 0} tone={h.last_24h?.failed ? "red" : undefined} />
        <Kpi label="Model calls (24h)" value={h.last_24h?.model_calls || 0} hint={fmtUsd(h.last_24h?.cost_usd || 0)} />
      </div>

      <Card className="space-y-2 p-3">
        <h3 className="text-sm font-semibold">Workers</h3>
        <Table head={["Worker", "Status", "Version", "Heartbeat", "Active", "Providers", "Last pass"]} empty="No worker has reported yet."
          rows={(h.workers || []).map((w) => {
            const last = w.stats?.last_run;
            return (
              <tr key={w.id}>
                <Td className="font-mono text-xs">{w.id}<div className="font-sans text-slate-500">{w.kind} · {w.capabilities?.mode || "daemon"}</div></Td>
                <Td><StatusBadge status={w.healthy ? "online" : w.status === "online" ? "degraded" : w.status} label={w.healthy ? "online" : w.status === "online" ? "silent" : w.status} /></Td>
                <Td>{w.version || "—"}</Td>
                <Td>{fmtAgo(w.last_heartbeat_at)}</Td>
                <Td>{w.active_tasks}</Td>
                <Td className="text-xs">{w.capabilities?.agent_host
                  ? `Agent host: ${Object.keys(w.capabilities.cli_runtimes || {}).map((k) => RUNTIMES[k]?.label || k).join(", ") || "no CLIs"}`
                  : w.capabilities?.api_accounts ? `${w.capabilities.api_accounts} API account(s)` : "API accounts"}</Td>
                <Td className="text-xs">{last ? `${fmtAgo(last.at)} · ${last.claimed || 0} claimed, ${last.completed || 0} done, ${last.failed || 0} failed${last.errors?.length ? ` · ${last.errors.length} error(s)` : ""}` : "—"}</Td>
              </tr>
            );
          })} />
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Recent calls to the execution server</h3>
          <Table head={["When", "Result"]} empty="No calls recorded yet."
            rows={(d.recent_calls || []).map((c) => (
              <tr key={c.id}>
                <Td>{fmtTime(c.at)}</Td>
                <Td>{c.timed_out ? <Badge tone="red">timed out</Badge> : c.status_code ? <Badge tone={c.status_code < 300 ? "green" : "red"}>HTTP {c.status_code}</Badge> : <Badge tone="red">{c.error || "error"}</Badge>}</Td>
              </tr>
            ))} />
        </Card>
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Scheduler ticks (pg_cron)</h3>
          <Table head={["Started", "Status", "Message"]} empty="No ticks recorded yet."
            rows={(d.cron_runs || []).map((r, i) => (
              <tr key={`${r.start}-${i}`}>
                <Td>{fmtTime(r.start)}</Td>
                <Td><StatusBadge status={r.status === "succeeded" ? "ok" : r.status === "failed" ? "failed" : r.status} label={r.status} /></Td>
                <Td className="text-xs text-slate-600">{r.message || ""}</Td>
              </tr>
            ))} />
        </Card>
      </div>

      <Card className="space-y-2 p-3">
        <h3 className="text-sm font-semibold">Integrations</h3>
        <Table head={["Integration", "Type", "Enabled", "Status", "Checked"]} empty="No integrations configured."
          rows={(h.connectors || []).map((c) => (
            <tr key={c.key}>
              <Td>{c.name}<div className="font-mono text-xs text-slate-500">{c.key}</div></Td>
              <Td>{c.kind}</Td>
              <Td>{c.enabled ? "yes" : "no"}</Td>
              <Td><StatusBadge status={c.status} />{c.detail && <div className="text-xs text-slate-500">{c.detail}</div>}</Td>
              <Td>{fmtAgo(c.checked_at)}</Td>
            </tr>
          ))} />
        <p className="text-xs text-slate-500">
          Schedules: {h.schedules?.enabled || 0} enabled, {h.schedules?.overdue || 0} overdue{(h.schedules?.last_errors || []).length ? ` · last problems: ${h.schedules.last_errors.map((s) => `${s.name} (${s.status})`).join(", ")}` : ""}.
          {" "}Events waiting: {h.queue?.events_backlog || 0}. AI Employees: {h.agents?.active || 0} active, {h.agents?.paused || 0} paused.
        </p>
      </Card>

      <Card className="space-y-2 p-3">
        <h3 className="text-sm font-semibold">Execution failures</h3>
        <Table head={["Finished", "Task", "AI Employee", "Error"]} empty="No failed tasks."
          rows={(h.failures || []).map((f) => (
            <tr key={f.id}>
              <Td className="whitespace-nowrap">{fmtTime(f.finished_at)}</Td>
              <Td>{f.title}<div className="text-xs text-slate-500">{f.kind}</div></Td>
              <Td>{f.agent || "—"}</Td>
              <Td className="text-xs text-red-700">{f.error || "—"}</Td>
            </tr>
          ))} />
      </Card>
    </div>
  );
}
