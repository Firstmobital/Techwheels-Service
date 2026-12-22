// Techwheels AI OS — serverless execution server.
//
// pg_cron calls this every minute, and the database calls it right away when
// work is queued (see ai_os_kick_runner). Each call runs one bounded pass of the
// same agent runtime as agent-server/ (bundled into runtime.bundle.js): schedules,
// events, workflows, then queued tasks until the time budget is used. Long tasks
// save progress and continue on the next call.
//
// Auth: the caller must send x-ai-os-runner-key, which is checked inside the
// database against a Vault secret (never stored in code or env).
// @ts-ignore: generated JS bundle
import { createServer, createSupabaseStore, loadConfig, VERSION } from "./runtime.bundle.js";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const BUDGET_MS = Number(Deno.env.get("AI_OS_EDGE_BUDGET_MS") ?? 110_000);

function env(): Record<string, string> {
  return Deno.env.toObject();
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const e = env();
  const admin = createClient(e.SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const key = req.headers.get("x-ai-os-runner-key") ?? "";
  const { data: ok, error } = await admin.rpc("ai_os_runner_key_matches", { p_key: key });
  if (error || ok !== true) return new Response("Forbidden", { status: 403 });

  const cfg = loadConfig({
    ...e,
    AI_OS_RUNNER_ID: e.AI_OS_RUNNER_ID ?? "supabase-edge",
    AI_OS_RUNNER_KIND: "techwheels_runner",
    AI_OS_RUNNER_MODE: "edge",
    AI_OS_ENVIRONMENTS: e.AI_OS_ENVIRONMENTS ?? "techwheels_runner,crm_native", // "switch" needs the long-lived bridge
    AI_OS_CONCURRENCY: e.AI_OS_CONCURRENCY ?? "3",
    AI_OS_MAX_TASK_SECONDS: String(Math.ceil(BUDGET_MS / 1000) + 30),
    AI_OS_MIN_TURN_MS: e.AI_OS_MIN_TURN_MS ?? "40000",
    HOSTNAME: "supabase-edge",
  });
  const server = createServer(cfg, createSupabaseStore(cfg));
  const body = await req.json().catch(() => ({}));
  const work = server.runOnce({ budgetMs: BUDGET_MS }).then((report: unknown) => {
    console.log(JSON.stringify({ ai_os_runner: VERSION, reason: body?.reason ?? null, report }));
    return report;
  });

  // Respond immediately to background callers (pg_net); wait when asked to.
  if (body?.wait === true) {
    return Response.json({ version: VERSION, report: await work });
  }
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  return Response.json({ version: VERSION, accepted: true }, { status: 202 });
});
