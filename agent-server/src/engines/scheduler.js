// Schedules (cron) and continuous agents → tasks / workflow runs.
import { nextRun, parseCron } from "../../../src/lib/aiOs/cron.js";

export async function tickSchedules({ store, now = new Date() }) {
  const fired = [];
  let pausedAgents = null; // loaded once, only when an agent schedule is due
  for (const s of await store.enabledSchedules()) {
    let next;
    try { next = nextRun(parseCron(s.cron), now, s.timezone || "Asia/Kolkata"); }
    catch (err) {
      await store.advanceSchedule(s.id, s.next_run_at, { enabled: false, last_status: `Disabled: ${err.message}`.slice(0, 300) });
      continue;
    }
    if (!s.next_run_at) {
      // First sighting (new or edited): plan the next run, do not fire now.
      await store.advanceSchedule(s.id, null, { next_run_at: next?.toISOString() ?? null });
      continue;
    }
    if (new Date(s.next_run_at) > now) continue;
    const dueAt = s.next_run_at; // the occurrence being claimed, read before any await
    if (s.target_type === "agent" && pausedAgents === null) pausedAgents = new Set((await store.listAgents()).filter((a) => a.status === "paused").map((a) => a.id));
    if (s.target_type === "agent" && pausedAgents.has(s.agent_id)) {
      // A paused agent's occurrence is skipped, not queued up for the resume.
      await store.advanceSchedule(s.id, dueAt, { next_run_at: next?.toISOString() ?? null, last_run_at: now.toISOString(), last_status: "skipped: agent paused" });
      continue;
    }
    // Claim this occurrence; another server may have won it.
    const won = await store.advanceSchedule(s.id, dueAt, { next_run_at: next?.toISOString() ?? null, last_run_at: now.toISOString(), last_status: "fired" });
    if (!won) continue;
    try {
      if (s.target_type === "agent") {
        await store.insertTask({ title: s.name, instruction: s.instruction, kind: "schedule", agent_id: s.agent_id, schedule_id: s.id, priority: 4, input: { scheduled_for: dueAt }, created_by: s.created_by });
      } else {
        const wf = await store.getWorkflow(s.workflow_id);
        if (!wf || wf.archived || !wf.enabled) throw new Error("Workflow missing or disabled");
        await store.insertRun({ workflow_id: wf.id, workflow_version: wf.version, steps_snapshot: wf.steps, input: { scheduled_for: dueAt, note: s.instruction || "" }, triggered_by: "schedule", trigger_ref: s.id });
      }
      await store.log({ actor_type: "runner", action: "schedule.fired", entity_type: "schedule", entity_id: s.id, summary: s.name });
      fired.push(s.id);
    } catch (err) {
      await store.advanceSchedule(s.id, next?.toISOString() ?? null, { last_status: `Error: ${err.message}`.slice(0, 300) });
    }
  }
  return fired;
}

// Continuous agents get a standing-duty task every interval (never two open at once).
export async function tickContinuous({ store, now = new Date() }) {
  const created = [];
  for (const a of await store.listAgents()) {
    if (a.execution_mode !== "continuous" || a.status === "paused") continue;
    const every = Math.max(5, Number(a.trigger_config?.interval_minutes) || 60);
    if (await store.openTaskExists(a.id, "continuous")) continue;
    const last = await store.lastTaskAt(a.id, "continuous");
    if (last && now - last < every * 60_000) continue;
    const t = await store.insertTask({ title: `${a.name}: standing duty`, instruction: a.trigger_config?.instruction || "Review your area and report anything needing attention.", kind: "continuous", agent_id: a.id, priority: 3 }, { ignoreConflict: true });
    if (t) created.push(t.id);
  }
  return created;
}
