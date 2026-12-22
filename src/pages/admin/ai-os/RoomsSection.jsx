// Rooms: department-wise shared workspaces where people and agents collaborate.
import React, { useState } from "react";
import { DoorOpen, Plus } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { DEPARTMENTS } from "../../../lib/aiOs/constants";
import { fmtAgo, must, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, Select, SectionHeader, Textarea, Toggle, useAction } from "./ui";

export default function RoomsSection() {
  const { agentsById, rights, go } = useAiOs();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState(null);
  const roomsQ = useQuery(() => {
    let q = supabase.from("ai_os_rooms").select("*, ai_os_room_agents(agent_id), ai_os_conversations(id,last_message_at)").order("department").order("name");
    if (!showArchived) q = q.eq("archived", false);
    return q;
  }, [showArchived], { pollMs: 30000 });
  const { busy, error, run } = useAction();

  async function open(room) {
    await run(async () => {
      const id = await rpc("ai_os_start_conversation", { p_kind: "room", p_title: `#${room.name}`, p_agents: [], p_room: room.id });
      go("conversations", { c: id });
    });
  }

  return (
    <div>
      <SectionHeader title="Rooms" subtitle="Department workspaces. Everyone in a room sees its thread; room agents answer when addressed (or all, if nobody is)."
        actions={<Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> New room</Button>} />
      <Toggle checked={showArchived} onChange={setShowArchived} label="Show archived" />
      <ErrorText>{error || roomsQ.error}</ErrorText>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {(roomsQ.data || []).length === 0 && <Empty>No rooms yet.</Empty>}
        {(roomsQ.data || []).map((r) => {
          const last = (r.ai_os_conversations || [])[0]?.last_message_at;
          return (
            <Card key={r.id} className={r.archived ? "opacity-60" : ""}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2"><DoorOpen size={18} className="mt-0.5" aria-hidden="true" />
                  <div><h3 className="font-semibold">#{r.name}</h3><p className="text-xs text-slate-500">{r.department} · last message {fmtAgo(last)}</p></div></div>
                {r.archived && <Badge>Archived</Badge>}
              </div>
              {r.description && <p className="mt-2 text-sm text-slate-600">{r.description}</p>}
              {r.instructions && <p className="mt-1 text-xs text-slate-500">Has room instructions</p>}
              <div className="mt-2 flex flex-wrap gap-1">
                {r.ai_os_room_agents.length === 0 ? <span className="text-xs text-slate-500">No agents in this room</span> :
                  r.ai_os_room_agents.map((x) => <Badge key={x.agent_id} tone="blue">{agentsById.get(x.agent_id)?.name || "Archived agent"}</Badge>)}
              </div>
              <div className="mt-3 flex gap-2">
                <Button variant="primary" disabled={r.archived || busy || !rights.create} onClick={() => open(r)}>Open room</Button>
                <Button onClick={() => setEditing(r)}>Settings</Button>
              </div>
            </Card>
          );
        })}
      </div>
      {editing && <RoomEditor room={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await roomsQ.reload(); }} />}
    </div>
  );
}

function RoomEditor({ room, onClose, onSaved }) {
  const { agents, rights } = useAiOs();
  const [name, setName] = useState(room?.name || "");
  const [department, setDepartment] = useState(room?.department || "Service");
  const [description, setDescription] = useState(room?.description || "");
  const [instructions, setInstructions] = useState(room?.instructions || "");
  const [members, setMembers] = useState(room ? room.ai_os_room_agents.map((x) => x.agent_id) : []);
  const { busy, error, setError, run } = useAction();
  const can = room ? rights.edit : rights.create;

  async function save() {
    if (!name.trim()) { setError("Name is required."); return; }
    if (instructions.length > 8000) { setError("Room instructions must be 8000 characters or fewer."); return; }
    await run(async () => {
      const fields = { name: name.trim(), department, description, instructions: instructions.trim() };
      const saved = room
        ? await must(supabase.from("ai_os_rooms").update(fields).eq("id", room.id).select("id").single())
        : await must(supabase.from("ai_os_rooms").insert(fields).select("id").single());
      const before = new Set(room ? room.ai_os_room_agents.map((x) => x.agent_id) : []);
      const after = new Set(members);
      const add = [...after].filter((x) => !before.has(x)).map((agent_id) => ({ room_id: saved.id, agent_id }));
      const remove = [...before].filter((x) => !after.has(x));
      if (add.length) await must(supabase.from("ai_os_room_agents").insert(add));
      if (remove.length) await must(supabase.from("ai_os_room_agents").delete().eq("room_id", saved.id).in("agent_id", remove));
      await onSaved();
    });
  }
  async function toggleArchive() {
    await run(async () => { await must(supabase.from("ai_os_rooms").update({ archived: !room.archived }).eq("id", room.id).select("id").single()); await onSaved(); });
  }

  return (
    <Drawer open title={room ? `Room settings — #${room.name}` : "New room"} onClose={onClose}
      footer={<>
        {room && rights.edit && <Button variant="danger" disabled={busy} onClick={toggleArchive}>{room.archived ? "Restore" : "Archive"}</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !can} onClick={save}>Save</Button>
      </>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Name"><Input value={name} maxLength={100} disabled={!can} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Department"><Select value={department} disabled={!can} onChange={(e) => setDepartment(e.target.value)} options={DEPARTMENTS} /></Field>
      <Field label="Purpose"><Textarea rows={3} maxLength={2000} value={description} disabled={!can} onChange={(e) => setDescription(e.target.value)} /></Field>
      <Field label="Room instructions" hint="Standing instructions added to every agent's instructions when it answers in this room (goals, tone, what to escalate). Never put passwords or API keys here.">
        <Textarea rows={6} maxLength={8000} value={instructions} disabled={!can} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. Answer in short bullet points. Escalate refund requests to the Accounts room." />
      </Field>
      <Field label="Agents in this room" hint="Adding or removing agents needs the edit right.">
        <CheckList disabled={!rights.edit} value={members} onChange={setMembers} options={agents.map((a) => [a.id, a.name, `${a.department} · ${a.provider}`])} />
      </Field>
    </Drawer>
  );
}
