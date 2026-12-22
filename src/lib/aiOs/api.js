// Data access for the Techwheels AI OS screens. All reads/writes go through
// RLS-protected tables and RBAC-checked RPCs (ai_os_allowed).
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../supabase";

export const AGENT_TABLE = "ai_control_agent_registry";

export async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

export async function must(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}

// Loads data with a query builder function; optional polling and realtime refresh.
export function useQuery(build, deps = [], { pollMs = 0, realtimeTable = null, enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const buildRef = useRef(build);
  buildRef.current = build;
  // Only the latest request may update state: a slower, earlier response (for
  // example for the previous conversation or filter) is dropped.
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!enabled) return;
    const seq = ++seqRef.current;
    try {
      const { data: rows, error: err } = await buildRef.current();
      if (seq !== seqRef.current) return;
      if (err) throw err;
      setData(rows);
      setError("");
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err.message || "Failed to load");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [enabled, ...deps]);

  useEffect(() => {
    setLoading(true); void load();
    // Superseded on dependency change or unmount.
    return () => { seqRef.current += 1; };
  }, [load]);

  useEffect(() => {
    if (!pollMs || !enabled) return undefined;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, pollMs);
    return () => clearInterval(t);
  }, [pollMs, load, enabled]);

  useEffect(() => {
    if (!realtimeTable || !enabled) return undefined;
    const channel = supabase
      .channel(`ai-os-${realtimeTable}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: realtimeTable }, () => { void load(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [realtimeTable, load, enabled]);

  return { data, error, loading, reload: load, setData };
}

export function useAgents({ includeArchived = false } = {}) {
  return useQuery(() => {
    let q = supabase.from(AGENT_TABLE).select("*").order("department").order("name");
    if (!includeArchived) q = q.eq("archived", false);
    return q;
  }, [includeArchived], { pollMs: 15000 });
}

// Reads every row of a query page by page (PostgREST caps a response at
// max_rows, 1000 by default). page(from, to) must apply a stable order and .range(from, to).
export async function fetchAllPages(page, { pageSize = 1000, maxRows = 50000 } = {}) {
  const rows = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

// Spend this month (IST), aggregated on the server: { month_start, org_usd, agents: { id: usd } }.
export function useMonthSpend({ enabled = true } = {}) {
  return useQuery(() => supabase.rpc("ai_os_month_spend"), [], { pollMs: 60000, enabled });
}

export function useSettings() {
  return useQuery(() => supabase.from("ai_os_settings").select("*").eq("id", 1).maybeSingle(), [], { pollMs: 30000 });
}

export function fmtTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function fmtAgo(ts, now = Date.now()) {
  if (!ts) return "never";
  const s = Math.round((now - new Date(ts).getTime()) / 1000);
  if (s < 60) return `${Math.max(0, s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function fmtUsd(n, digits = 2) {
  return `$${Number(n || 0).toFixed(digits)}`;
}

export function monthStartIso(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000).toISOString();
}
