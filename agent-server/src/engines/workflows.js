// Workflow engine: turns ready steps into tasks and closes finished runs.
// Step creation is idempotent (unique run+step index), so several servers can
// advance the same run safely.
import { readySteps, renderTemplate, runOutcome } from "../../../src/lib/aiOs/workflow.js";

async function ensureGateApproval(step, task, run, store) {
  const existing = await store.approvalsForTask(task.id);
  if (existing.some((a) => a.kind === "workflow_step")) return;
  await store.createApprovals([{ task_id: task.id, agent_id: step.agent_id, kind: "workflow_step", action: "workflow_step", summary: `Start workflow step "${step.name || step.key}": ${String(task.instruction || "").slice(0, 500)}`, payload: { run_id: run.id, step: step.key } }]);
}

export async function advanceRun(run, { store }) {
  const steps = run.steps_snapshot || [];
  const tasks = await store.tasksForRun(run.id);
  const stepState = {};
  for (const t of tasks) stepState[t.workflow_step_key] = { status: t.status, output: t.output, task_id: t.id, error: t.error };

  const outcome = runOutcome(steps, stepState);
  if (outcome !== "running") {
    const failed = steps.find((s) => ["failed", "cancelled"].includes(stepState[s.key]?.status));
    const closed = await store.updateRun(run.id, { status: outcome, step_state: stepState, finished_at: new Date().toISOString(), error: failed ? `${failed.name || failed.key}: ${stepState[failed.key].error || stepState[failed.key].status}` : null }, { onlyIfStatus: "running" });
    if (closed) {
      // Stop sibling work still queued for a failed run.
      if (outcome === "failed") for (const t of tasks) if (["queued", "awaiting_approval", "waiting"].includes(t.status)) await store.updateTask(t.id, { status: "cancelled", finished_at: new Date().toISOString(), error: "Workflow failed" }, { onlyIfStatus: ["queued", "awaiting_approval", "waiting"] });
      await store.log({ actor_type: "runner", action: `workflow.${outcome}`, entity_type: "workflow_run", entity_id: run.id, summary: run.error || "" });
    }
    return outcome;
  }

  const context = { input: run.input || {}, steps: Object.fromEntries(Object.entries(stepState).map(([k, v]) => [k, { output: v.output || "" }])) };
  const byKey = new Map(tasks.map((t) => [t.workflow_step_key, t]));
  // Gated steps whose approval was never created (crash between the two
  // inserts) get it now, so the run cannot hang on a gate nobody can open.
  for (const step of steps) {
    const t = byKey.get(step.key);
    if (step.requires_approval && t?.status === "awaiting_approval") await ensureGateApproval(step, t, run, store);
  }
  for (const step of readySteps(steps, stepState)) {
    const gated = !!step.requires_approval;
    const task = await store.insertTask({
      title: `${step.name || step.key}`.slice(0, 200),
      instruction: renderTemplate(step.instruction, context).slice(0, 20000) || step.key,
      kind: "workflow_step", agent_id: step.agent_id, workflow_run_id: run.id, workflow_step_key: step.key,
      status: gated ? "awaiting_approval" : "queued", priority: 5, created_by: run.created_by || null, input: { workflow_id: run.workflow_id },
    }, { ignoreConflict: true });
    if (task && gated) await ensureGateApproval(step, task, run, store);
    stepState[step.key] = { status: task?.status || "queued" };
  }
  await store.updateRun(run.id, { step_state: stepState }, { onlyIfStatus: "running" });
  return "running";
}

export async function tickWorkflows({ store }) {
  for (const run of await store.runningRuns()) {
    try { await advanceRun(run, { store }); }
    catch (err) { console.warn("[workflow]", run.id, err.message); }
  }
}
