// Activity: the audit trail of every human, agent, runner and system action,
// plus the CRM event stream that triggers agents and workflows.
import React, { useState } from "react";
import { supabase } from "../../../lib/supabase";
import { fmtTime, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, JsonField, SectionHeader, Select, Tabs, useAction } from "./ui";

const ACTOR_TONE = { human: "blue", agent: "violet", runner: "gray", system: "gray" };

export default function ActivitySection() {
  const [tab, setTab] = useState("audit");
  return (
    <div>
      <SectionHeader title="Activity" subtitle="Who did what, when — and the events that set agents in motion." />
      <Tabs tabs={[["audit", "Audit trail"], ["events", "Event stream"]]} value={tab} onChange={setTab} />
      <div className="mt-4">{tab === "audit" ? <AuditTrail /> : <Events />}</div>
    </div>
  );
}

function AuditTrail() {
  const { agentsById } = useAiOs();
  const [actor, setActor] = useState("all");
  const [entity, setEntity] = useState("");
  const [limit, setLimit] = useState(100);
  const q = useQuery(() => {
    let b = supabase.from("ai_os_activity").select("*").order("created_at", { ascending: false }).limit(limit);
    if (actor !== "all") b = b.eq("actor_type", actor);
    if (entity) b = b.ilike("entity_type", `%${entity}%`);
    return b;
  }, [actor, entity, limit], { pollMs: 20000 });
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select aria-label="Actor" className="w-40" value={actor} onChange={(e) => setActor(e.target.value)} options={[["all", "All actors"], ["human", "People"], ["agent", "Agents"], ["runner", "Runners"], ["system", "System"]]} />
        <Input aria-label="Entity filter" className="w-56" value={entity} onChange={(e) => setEntity(e.target.value.replace(/[%_]/g, ""))} placeholder="Filter by entity (task, approval…)" />
      </div>
      <ErrorText>{q.error}</ErrorText>
      {(q.data || []).length === 0 ? <Empty>No activity.</Empty> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">When</th><th className="px-3">Actor</th><th className="px-3">Action</th><th className="px-3">Entity</th><th className="px-3">Summary</th></tr></thead>
            <tbody>
              {q.data.map((a) => (
                <tr key={a.id} className="border-t align-top">
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">{fmtTime(a.created_at)}</td>
                  <td className="px-3"><Badge tone={ACTOR_TONE[a.actor_type]}>{a.actor_type === "agent" ? agentsById.get(a.actor_agent)?.name || "agent" : a.actor_type}</Badge></td>
                  <td className="px-3 font-mono text-xs">{a.action}</td>
                  <td className="px-3 text-xs">{a.entity_type}</td>
                  <td className="px-3">{a.summary}{a.detail?.changed && <span className="block text-xs text-slate-500">changed: {a.detail.changed.join(", ")}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {(q.data || []).length >= limit && <Button className="mt-3" onClick={() => setLimit(limit + 200)}>Load more</Button>}
    </>
  );
}

function Events() {
  const { rights } = useAiOs();
  const q = useQuery(() => supabase.from("ai_os_events").select("*").order("created_at", { ascending: false }).limit(100), [], { pollMs: 15000 });
  const [type, setType] = useState("");
  const [payload, setPayload] = useState({});
  const { busy, error, setError, run } = useAction();
  async function emit() {
    if (!/^[a-z][a-z0-9_.:-]{1,79}$/.test(type)) { setError("Event type must be lowercase, e.g. job_card.created"); return; }
    await run(async () => { await rpc("ai_os_emit_event", { p_type: type, p_payload: payload }); await q.reload(); });
  }
  return (
    <div className="space-y-4">
      {rights.create && (
        <Card className="space-y-2">
          <h3 className="font-semibold">Emit a test event</h3>
          <p className="text-xs text-slate-500">CRM tables can emit events with <code>public.ai_os_emit_event_internal(&apos;job_card.created&apos;, to_jsonb(new))</code> in a trigger. Event-triggered agents and workflows pick them up.</p>
          <ErrorText>{error}</ErrorText>
          <div className="grid gap-2 sm:grid-cols-[16rem_1fr]">
            <Field label="Event type"><Input value={type} onChange={(e) => setType(e.target.value.trim())} placeholder="lead.created" /></Field>
            <Field label="Payload (JSON)"><JsonField value={payload} onChange={setPayload} rows={3} /></Field>
          </div>
          <Button variant="primary" disabled={busy} onClick={emit}>Emit event</Button>
        </Card>
      )}
      <ErrorText>{q.error}</ErrorText>
      {(q.data || []).length === 0 ? <Empty>No events yet.</Empty> : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">When</th><th className="px-3">Type</th><th className="px-3">Source</th><th className="px-3">Processed</th><th className="px-3">Payload</th></tr></thead>
            <tbody>
              {q.data.map((e) => (
                <tr key={e.id} className="border-t align-top">
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">{fmtTime(e.created_at)}</td>
                  <td className="px-3 font-mono text-xs">{e.event_type}</td>
                  <td className="px-3 text-xs">{e.source}</td>
                  <td className="px-3 text-xs">{e.processed_at ? fmtTime(e.processed_at) : <Badge tone="amber">waiting</Badge>}</td>
                  <td className="max-w-md truncate px-3 font-mono text-xs" title={JSON.stringify(e.payload)}>{JSON.stringify(e.payload)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
