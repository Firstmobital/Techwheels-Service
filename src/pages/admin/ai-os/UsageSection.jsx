// Usage & cost: token and spend dashboard per day, agent and model.
import React, { useMemo, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { fetchAllPages, fmtUsd, useMonthSpend, useQuery } from "../../../lib/aiOs/api";
import { budgetState, monthSpend } from "../../../lib/aiOs/policy";
import { useAiOs } from "./context";
import { Card, Empty, ErrorText, Kpi, SectionHeader, Select, Tabs } from "./ui";

// Single-series magnitude charts: one hue (categorical slot 1), recessive grid.
const SERIES = "#257de0";
const GRID = "#e2e8f0";
const TEXT2 = "#64748b";

function istDay(d) {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export default function UsageSection() {
  const { agentsById, settings } = useAiOs();
  const [days, setDays] = useState(30);
  const [view, setView] = useState("chart");
  const since = useMemo(() => istDay(new Date(Date.now() - (days - 1) * 86_400_000)), [days]);
  // One row per day x agent x provider x model: page through it in a stable order
  // (a single response is capped at 1000 rows).
  const q = useQuery(() => fetchAllPages((from, to) => supabase.from("ai_os_usage_daily").select("*").gte("day", since)
    .order("day").order("agent_id", { nullsFirst: true }).order("provider").order("model").range(from, to)), [since], { pollMs: 60000 });
  // Month-to-date spend is aggregated on the server (IST month).
  const monthQ = useMonthSpend();
  const rows = useMemo(() => q.data || [], [q.data]);

  const totals = rows.reduce((t, r) => ({
    cost: t.cost + Number(r.cost_usd), inp: t.inp + Number(r.input_tokens), out: t.out + Number(r.output_tokens),
    cache: t.cache + Number(r.cache_read_tokens), calls: t.calls + r.calls,
  }), { cost: 0, inp: 0, out: 0, cache: 0, calls: 0 });

  const daily = useMemo(() => {
    const m = new Map();
    for (let i = days - 1; i >= 0; i--) m.set(istDay(new Date(Date.now() - i * 86_400_000)), 0);
    for (const r of rows) if (m.has(r.day)) m.set(r.day, m.get(r.day) + Number(r.cost_usd));
    return [...m.entries()].map(([day, cost]) => ({ day, cost }));
  }, [rows, days]);

  const byAgent = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const k = r.agent_id || "none";
      const e = m.get(k) || { id: k, cost: 0, inp: 0, out: 0, calls: 0 };
      e.cost += Number(r.cost_usd); e.inp += Number(r.input_tokens); e.out += Number(r.output_tokens); e.calls += r.calls;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.cost - a.cost);
  }, [rows]);

  const byModel = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const k = `${r.provider} · ${r.model}`;
      const e = m.get(k) || { key: k, cost: 0, inp: 0, out: 0, calls: 0 };
      e.cost += Number(r.cost_usd); e.inp += Number(r.input_tokens); e.out += Number(r.output_tokens); e.calls += r.calls;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.cost - a.cost);
  }, [rows]);

  const month = useMemo(() => monthSpend(monthQ.data), [monthQ.data]);
  const monthByAgent = month.agents;
  const monthTotal = month.org;
  const orgB = budgetState(monthTotal, Number(settings?.org_monthly_budget_usd || 0));
  const nameOf = (id) => (id === "none" ? "Unattributed" : agentsById.get(id)?.name || "Archived agent");
  const cacheShare = totals.inp + totals.cache > 0 ? Math.round((100 * totals.cache) / (totals.inp + totals.cache)) : 0;

  return (
    <div className="space-y-5">
      <SectionHeader title="Usage & cost" subtitle="Tokens and estimated spend by day, agent and model (IST). Prices are list prices configured in the platform." />
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Date range" className="w-40" value={days} onChange={(e) => setDays(Number(e.target.value))} options={[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"]]} />
        <Tabs tabs={[["chart", "Charts"], ["table", "Table"]]} value={view} onChange={setView} />
      </div>
      <ErrorText>{q.error || monthQ.error}</ErrorText>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Spend this month" value={fmtUsd(monthTotal)} hint={`${orgB.pct}% of ${fmtUsd(settings?.org_monthly_budget_usd || 0, 0)} budget`} tone={orgB.state === "exceeded" ? "red" : orgB.state === "warning" ? "amber" : undefined} />
        <Kpi label={`Spend, ${days} days`} value={fmtUsd(totals.cost)} />
        <Kpi label="Model calls" value={totals.calls.toLocaleString("en-IN")} />
        <Kpi label="Tokens in / out" value={`${compact(totals.inp)} / ${compact(totals.out)}`} />
        <Kpi label="Prompt cache share" value={`${cacheShare}%`} hint="Share of input served from cache" />
      </div>

      {rows.length === 0 && !q.loading ? <Empty>No model usage recorded in this period.</Empty> : view === "chart" ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card><h3 className="mb-2 font-semibold">Daily spend (USD)</h3><DailyColumns data={daily} /></Card>
          <Card>
            <h3 className="mb-2 font-semibold">Spend by agent, {days} days</h3>
            <HBars data={byAgent.slice(0, 12).map((a) => ({ key: a.id, label: nameOf(a.id), value: a.cost, note: budgetNote(monthByAgent.get(a.id), agentsById.get(a.id)?.monthly_budget_usd) }))} />
            {byAgent.length > 12 && <p className="mt-1 text-xs text-slate-500">{byAgent.length - 12} more agents in the table view.</p>}
          </Card>
          <Card className="xl:col-span-2"><h3 className="mb-2 font-semibold">Spend by model</h3><HBars data={byModel.map((m) => ({ key: m.key, label: m.key, value: m.cost }))} /></Card>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <UsageTable title="By agent" rows={byAgent.map((a) => ({ k: a.id, label: nameOf(a.id), ...a, month: monthByAgent.get(a.id) || 0, budget: agentsById.get(a.id)?.monthly_budget_usd }))} showBudget />
          <UsageTable title="By model" rows={byModel.map((m) => ({ k: m.key, label: m.key, ...m }))} />
          <UsageTable title="By day" rows={[...daily].reverse().map((d) => ({ k: d.day, label: d.day, cost: d.cost }))} costOnly />
        </div>
      )}
    </div>
  );
}

function budgetNote(spent = 0, budget) {
  if (budget == null) return "";
  const b = budgetState(spent, Number(budget));
  return `${fmtUsd(spent)} of ${fmtUsd(budget, 0)} monthly budget used (${b.pct}%)`;
}

function compact(n) {
  return Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

// Column chart: bars <= 24px, 4px rounded top, square at baseline, hover tooltip.
function DailyColumns({ data }) {
  const [hover, setHover] = useState(null);
  const W = 640, H = 220, L = 44, R = 8, T = 12, B = 26;
  const max = niceMax(Math.max(...data.map((d) => d.cost), 0));
  const band = (W - L - R) / data.length;
  const bw = Math.min(24, Math.max(2, band - 2));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(data.length / 8);
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Daily spend over ${data.length} days; total ${fmtUsd(data.reduce((s, d) => s + d.cost, 0))}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill={TEXT2}>{fmtUsd(t, t < 10 && t > 0 ? 2 : 0)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = L + i * band + (band - bw) / 2;
          const h = Math.max(0, y(0) - y(d.cost));
          const r = Math.min(4, h, bw / 2);
          const top = y(0) - h;
          const path = h > 0 ? `M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z` : "";
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + i * band} y={T} width={band} height={H - T - B} fill="transparent" />
              {path && <path d={path} fill={SERIES} opacity={hover == null || hover === i ? 1 : 0.55} />}
              {i % labelEvery === 0 && <text x={L + i * band + band / 2} y={H - 8} textAnchor="middle" fontSize="10" fill={TEXT2}>{d.day.slice(8)}/{d.day.slice(5, 7)}</text>}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div className="pointer-events-none absolute top-0 rounded-md bg-white px-2 py-1 text-xs shadow ring-1 ring-slate-200"
          style={{ left: `${Math.min(80, ((L + hover * band) / W) * 100)}%` }}>
          <span className="text-slate-500">{data[hover].day}</span><br /><span className="font-semibold text-slate-900">{fmtUsd(data[hover].cost, 4)}</span>
        </div>
      )}
    </div>
  );
}

// Horizontal bars ranked by value, value labelled at the bar end; tooltip via title.
function HBars({ data }) {
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  if (!data.length) return <p className="text-sm text-slate-500">No data.</p>;
  return (
    <ul className="space-y-2">
      {data.map((d) => (
        <li key={d.key ?? d.label} className="grid grid-cols-[minmax(6rem,12rem)_1fr] items-center gap-2 text-sm" title={`${d.label}: ${fmtUsd(d.value, 4)}${d.note ? ` — ${d.note}` : ""}`}>
          <span className="truncate text-slate-700">{d.label}</span>
          <span className="flex items-center gap-2">
            <span className="block h-4 rounded-r" style={{ width: `${Math.max(0.5, (100 * d.value) / max) * 0.8}%`, background: SERIES, maxHeight: 24 }} />
            <span className="whitespace-nowrap text-xs text-slate-700">{fmtUsd(d.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function UsageTable({ title, rows, showBudget, costOnly }) {
  return (
    <Card className="overflow-x-auto p-0">
      <h3 className="border-b px-3 py-2 font-semibold">{title}</h3>
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase text-slate-500">
          <tr><th className="px-3 py-1.5">Name</th>{!costOnly && <><th className="px-3 text-right">Calls</th><th className="px-3 text-right">Tokens in</th><th className="px-3 text-right">Tokens out</th></>}<th className="px-3 text-right">Cost</th>{showBudget && <th className="px-3 text-right">Month / budget</th>}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k} className="border-t">
              <td className="px-3 py-1.5">{r.label}</td>
              {!costOnly && <><td className="px-3 text-right tabular-nums">{r.calls.toLocaleString("en-IN")}</td><td className="px-3 text-right tabular-nums">{r.inp.toLocaleString("en-IN")}</td><td className="px-3 text-right tabular-nums">{r.out.toLocaleString("en-IN")}</td></>}
              <td className="px-3 text-right tabular-nums">{fmtUsd(r.cost, 4)}</td>
              {showBudget && <td className="px-3 text-right tabular-nums">{r.budget == null ? "—" : `${fmtUsd(r.month)} / ${fmtUsd(r.budget, 0)}`}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
