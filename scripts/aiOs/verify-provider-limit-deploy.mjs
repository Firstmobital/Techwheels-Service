#!/usr/bin/env node
/** Post-deploy checks for DBL-0347/0348 (service role). */
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function loadEnv() {
  const merged = { ...process.env };
  for (const rel of [".env.local", ".env"]) {
    try {
      const text = await fs.readFile(path.join(root, rel), "utf8");
      for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const i = t.indexOf("=");
        if (i <= 0) continue;
        merged[t.slice(0, i).trim()] ??= t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      }
    } catch { /* */ }
  }
  return merged;
}

const PV_AGENT = "e7a0c0de-0322-4000-a000-000000000001";

const env = await loadEnv();
const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(2);
}
const db = createClient(url, key);

const { data: fns, error: e0 } = await db.rpc("ai_os_error_is_provider_limit", { p_error: "weekly limit" });
if (e0) {
  console.error("ai_os_error_is_provider_limit missing?", e0.message);
  process.exit(1);
}
console.log("ai_os_error_is_provider_limit(weekly limit) =", fns);

const { data: hosts } = await db.from("ai_os_runners").select("id,status,last_seen_at").order("last_seen_at", { ascending: false });
const online = (hosts || []).filter((h) => h.status === "online");
console.log("runners online:", online.length, online.map((h) => h.id).join(", ") || "(none)");

const { data: agent } = await db.from("ai_control_agent_registry").select("provider,provider_account_id,status").eq("id", PV_AGENT).single();
console.log("PV agent:", agent);

const { count: failedLimit } = await db.from("ai_os_tasks").select("id", { count: "exact", head: true })
  .eq("agent_id", PV_AGENT).eq("status", "failed").ilike("error", "%weekly limit%");
const { count: queued } = await db.from("ai_os_tasks").select("id", { count: "exact", head: true })
  .eq("agent_id", PV_AGENT).eq("status", "queued");
console.log("PV failed (weekly limit):", failedLimit, "queued:", queued);

const { data: wake } = await db.rpc("ai_os_wake_tasks_after_provider_change", { p_agent: PV_AGENT });
console.log("wake (idempotent):", wake);

console.log("ok");