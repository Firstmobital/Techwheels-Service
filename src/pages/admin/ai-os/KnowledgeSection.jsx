// Knowledge & memory: SOPs and reference material shared globally, per
// department or per agent, plus memories the agents saved themselves.
import React, { useState } from "react";
import { Pin, Plus, Search } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { DEPARTMENTS } from "../../../lib/aiOs/constants";
import { fmtAgo, must, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, Drawer, Empty, ErrorText, Field, Input, SectionHeader, Select, Textarea, Toggle, useAction } from "./ui";

export default function KnowledgeSection() {
  const { agents, agentsById, rights } = useAiOs();
  const [kind, setKind] = useState("all");
  const [agentFilter, setAgentFilter] = useState("");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const kQ = useQuery(() => {
    let q = supabase.from("ai_os_knowledge").select("id,scope,department,agent_id,kind,title,content,tags,pinned,source,created_by_agent,updated_at")
      .eq("archived", false).order("pinned", { ascending: false }).order("updated_at", { ascending: false }).limit(200);
    if (kind !== "all") q = q.eq("kind", kind);
    if (agentFilter) q = q.eq("agent_id", agentFilter);
    if (query) q = q.textSearch("search", query, { type: "websearch", config: "simple" });
    return q;
  }, [kind, agentFilter, query], { pollMs: 60000 });

  return (
    <div>
      <SectionHeader title="Knowledge & memory" subtitle="What your agents know. Pinned items are always in context; the rest is found with the search_knowledge tool."
        actions={<Button variant="primary" disabled={!rights.create} onClick={() => setEditing("new")}><Plus size={16} /> Add knowledge</Button>} />
      <form className="mb-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setQuery(term.trim()); }}>
        <Input aria-label="Search knowledge" className="w-64" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search…" />
        <Button type="submit"><Search size={14} /> Search</Button>
        <Select aria-label="Kind" className="w-40" value={kind} onChange={(e) => setKind(e.target.value)} options={[["all", "All kinds"], ["knowledge", "Knowledge"], ["sop", "SOPs"], ["memory", "Agent memory"]]} />
        <Select aria-label="Agent" className="w-52" value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} options={[["", "All scopes"], ...agents.map((a) => [a.id, `${a.name} only`])]} />
      </form>
      <ErrorText>{kQ.error}</ErrorText>
      {(kQ.data || []).length === 0 ? <Empty>{query ? "Nothing matches." : "No knowledge yet. Add your SOPs, pricing rules, escalation matrix and FAQs."}</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {kQ.data.map((k) => (
            <Card key={k.id} className="cursor-pointer hover:ring-1 hover:ring-slate-300" onClick={() => setEditing(k)}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold">{k.pinned && <Pin size={13} className="mr-1 inline" aria-label="Pinned" />}{k.title}</h3>
                <Badge tone={k.kind === "memory" ? "violet" : k.kind === "sop" ? "blue" : "gray"}>{k.kind}</Badge>
              </div>
              <p className="mt-1 line-clamp-3 text-sm text-slate-600">{k.content}</p>
              <p className="mt-2 text-xs text-slate-500">
                {k.scope === "global" ? "Everyone" : k.scope === "department" ? `${k.department} department` : agentsById.get(k.agent_id)?.name || "Agent"}
                {" · "}{k.source === "agent" ? `saved by ${agentsById.get(k.created_by_agent)?.name || "an agent"}` : "added by staff"} · {fmtAgo(k.updated_at)}
                {(k.tags || []).map((t) => <span key={t} className="ml-1">#{t}</span>)}
              </p>
            </Card>
          ))}
        </div>
      )}
      {editing && <KnowledgeEditor item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await kQ.reload(); }} />}
    </div>
  );
}

function KnowledgeEditor({ item, onClose, onSaved }) {
  const { agents, rights } = useAiOs();
  const [d, setD] = useState(() => item ? { ...item, tags: (item.tags || []).join(", "), department: item.department || "Service", agent_id: item.agent_id || agents[0]?.id || "" }
    : { scope: "global", department: "Service", agent_id: agents[0]?.id || "", kind: "sop", title: "", content: "", tags: "", pinned: false });
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const { busy, error, setError, run } = useAction();
  const can = item ? rights.edit : rights.create;

  async function save() {
    if (!d.title.trim() || !d.content.trim()) { setError("Title and content are required."); return; }
    const fields = {
      scope: d.scope, kind: d.kind, title: d.title.trim(), content: d.content, pinned: d.pinned,
      department: d.scope === "department" ? d.department : null, agent_id: d.scope === "agent" ? d.agent_id : null,
      tags: d.tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20),
    };
    await run(async () => {
      if (item) await must(supabase.from("ai_os_knowledge").update(fields).eq("id", item.id).select("id").single());
      else await must(supabase.from("ai_os_knowledge").insert(fields).select("id").single());
      await onSaved();
    });
  }
  async function archive() {
    await run(async () => { await must(supabase.from("ai_os_knowledge").update({ archived: true }).eq("id", item.id).select("id").single()); await onSaved(); });
  }

  return (
    <Drawer open wide title={item ? `Edit — ${item.title}` : "Add knowledge"} onClose={onClose}
      footer={<>
        {item && rights.edit && <Button variant="danger" disabled={busy} onClick={archive}>Archive</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !can} onClick={save}>Save</Button>
      </>}>
      <ErrorText>{error}</ErrorText>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Kind"><Select value={d.kind} disabled={!can} onChange={(e) => set({ kind: e.target.value })} options={[["sop", "SOP"], ["knowledge", "Knowledge"], ["memory", "Memory"]]} /></Field>
        <Field label="Visible to"><Select value={d.scope} disabled={!can} onChange={(e) => set({ scope: e.target.value })} options={[["global", "All agents"], ["department", "A department"], ["agent", "One agent"]]} /></Field>
        {d.scope === "department" && <Field label="Department"><Select value={d.department} disabled={!can} onChange={(e) => set({ department: e.target.value })} options={DEPARTMENTS} /></Field>}
        {d.scope === "agent" && <Field label="Agent"><Select value={d.agent_id} disabled={!can} onChange={(e) => set({ agent_id: e.target.value })} options={agents.map((a) => [a.id, a.name])} /></Field>}
      </div>
      <Field label="Title"><Input value={d.title} maxLength={200} disabled={!can} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label="Content" hint="Plain text or Markdown. Do not store passwords, API keys or customer personal data here."><Textarea rows={14} maxLength={50000} value={d.content} disabled={!can} onChange={(e) => set({ content: e.target.value })} /></Field>
      <Field label="Tags (comma-separated)"><Input value={d.tags} disabled={!can} onChange={(e) => set({ tags: e.target.value })} /></Field>
      <Toggle checked={d.pinned} disabled={!can} onChange={(pinned) => set({ pinned })} label="Pin — always include in this scope's agent context" />
    </Drawer>
  );
}
