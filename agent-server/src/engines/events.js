// Event triggers: CRM / inbound events start event-driven agents and workflows.
import { eventMatches } from "../../../src/lib/aiOs/workflow.js";
import { clip } from "../adapters/transcript.js";

export async function tickEvents({ store, runnerId }) {
  const events = await store.claimEvents(runnerId, 50);
  if (!events.length) return 0;
  const [agents, workflows] = await Promise.all([store.listAgents(), store.workflowsWithTrigger("event")]);
  // Each target is handled on its own: one failure (e.g. an agent deleted
  // since listAgents) is logged and does not drop the rest of the batch.
  const attempt = async (ev, target, fn) => {
    try { await fn(); } catch (err) {
      await store.log({ actor_type: "runner", action: "event.failed", entity_type: "event", entity_id: String(ev.id), summary: clip(`${ev.event_type} → ${target}: ${err.message}`, 400) })
        .catch(() => console.warn("[event]", ev.id, target, err.message));
    }
  };
  for (const ev of events) {
    for (const a of agents) {
      if (a.execution_mode !== "event" || a.status === "paused" || !eventMatches(a.trigger_config, ev)) continue;
      const instruction = `${a.trigger_config?.instruction || "Handle this event."}\n\nEvent: ${ev.event_type}\nPayload:\n${clip(JSON.stringify(ev.payload, null, 2), 8000)}`;
      await attempt(ev, `agent ${a.id}`, () => store.insertTask({ title: `Event: ${ev.event_type}`, instruction, kind: "event", agent_id: a.id, priority: 6, input: { event_id: ev.id } }));
    }
    for (const wf of workflows) {
      if (!eventMatches(wf.trigger_config, ev)) continue;
      await attempt(ev, `workflow ${wf.id}`, () => store.insertRun({ workflow_id: wf.id, workflow_version: wf.version, steps_snapshot: wf.steps, input: { event: ev.event_type, ...ev.payload }, triggered_by: "event", trigger_ref: String(ev.id) }));
    }
  }
  return events.length;
}
