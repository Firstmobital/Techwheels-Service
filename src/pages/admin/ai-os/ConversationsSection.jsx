// Conversations: direct AI chat, group chat with @mentions, room threads and
// external channel threads (Slack / Teams / Telegram / WhatsApp).
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Hash, Lock, MessageSquare, Plus, Send, Users } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { fmtAgo, fmtTime, must, rpc, useQuery } from "../../../lib/aiOs/api";
import { useAiOs } from "./context";
import { Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, Select, SectionHeader, StatusBadge, Textarea, useAction } from "./ui";

const KIND_ICON = { direct: MessageSquare, group: Users, room: Hash, channel: Hash };

export default function ConversationsSection() {
  const { agents, agentsById, params, go, rights } = useAiOs();
  const [kind, setKind] = useState("all");
  const [creating, setCreating] = useState(false);
  const convQ = useQuery(() => {
    let q = supabase.from("ai_os_conversations").select("*, ai_os_conversation_agents(agent_id)").eq("archived", false)
      .order("last_message_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(200);
    if (kind !== "all") q = q.eq("kind", kind);
    return q;
  }, [kind], { pollMs: 20000, realtimeTable: "ai_os_conversations" });
  const selectedId = params.get("c");
  const { error, run } = useAction();

  // ?agent=<id> opens (or starts) the direct chat with that agent.
  const agentParam = params.get("agent");
  const startedFor = useRef(null);
  useEffect(() => {
    if (!agentParam || !convQ.data || startedFor.current === agentParam) return;
    startedFor.current = agentParam;
    const existing = convQ.data.find((c) => c.kind === "direct" && c.ai_os_conversation_agents.some((x) => x.agent_id === agentParam));
    if (existing) { go("conversations", { c: existing.id }); return; }
    const agent = agentsById.get(agentParam);
    if (!agent || !rights.create) return;
    void run(async () => {
      const id = await rpc("ai_os_start_conversation", { p_kind: "direct", p_title: `Chat with ${agent.name}`, p_agents: [agentParam], p_room: null });
      await convQ.reload();
      go("conversations", { c: id });
    });
  }, [agentParam, convQ, agentsById, go, rights.create, run]);

  const list = convQ.data || [];
  const selected = list.find((c) => c.id === selectedId);

  return (
    <div>
      <SectionHeader title="Conversations" subtitle="Chat with one agent, a group of agents, a department room, or follow external channel threads."
        actions={<Button variant="primary" disabled={!rights.create || agents.length === 0} onClick={() => setCreating(true)}><Plus size={16} /> New conversation</Button>} />
      <ErrorText>{error || convQ.error}</ErrorText>
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="p-2">
          <Select aria-label="Conversation type" value={kind} onChange={(e) => setKind(e.target.value)} className="mb-2"
            options={[["all", "All conversations"], ["direct", "Direct chats"], ["group", "Group chats"], ["room", "Rooms"], ["channel", "External channels"]]} />
          {list.length === 0 ? <p className="p-3 text-sm text-slate-500">No conversations.</p> : (
            <ul className="max-h-[65vh] space-y-0.5 overflow-y-auto">
              {list.map((c) => {
                const Icon = KIND_ICON[c.kind] || MessageSquare;
                return (
                  <li key={c.id}>
                    <button type="button" onClick={() => go("conversations", { c: c.id })}
                      className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm ${c.id === selectedId ? "bg-slate-900 text-white" : "hover:bg-slate-100"}`}>
                      <Icon size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0"><span className="flex items-center gap-1 truncate font-medium">{c.frozen_at && <Lock size={12} className="shrink-0" aria-label="Frozen" />}<span className="truncate">{c.title}</span></span>
                        <span className={`block truncate text-xs ${c.id === selectedId ? "text-slate-300" : "text-slate-500"}`}>{c.ai_os_conversation_agents.map((x) => agentsById.get(x.agent_id)?.name).filter(Boolean).join(", ") || c.kind} · {fmtAgo(c.last_message_at || c.created_at)}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        {selected ? <Thread key={selected.id} conversation={selected} onChanged={convQ.reload} /> : <Empty>Select a conversation, or start a new one.</Empty>}
      </div>
      {creating && <NewConversation onClose={() => setCreating(false)} onCreated={async (id) => { setCreating(false); await convQ.reload(); go("conversations", { c: id }); }} />}
    </div>
  );
}

function Thread({ conversation, onChanged }) {
  const { agentsById, rights } = useAiOs();
  const participants = conversation.ai_os_conversation_agents.map((x) => agentsById.get(x.agent_id)).filter(Boolean);
  const msgQ = useQuery(() => supabase.from("ai_os_messages").select("*").eq("conversation_id", conversation.id).order("created_at", { ascending: false }).limit(200),
    [conversation.id], { realtimeTable: "ai_os_messages", pollMs: 30000 });
  const pendingQ = useQuery(() => supabase.from("ai_os_tasks").select("id,agent_id,status").eq("conversation_id", conversation.id).in("status", ["queued", "running", "awaiting_approval", "waiting"]),
    [conversation.id], { realtimeTable: "ai_os_tasks", pollMs: 15000 });
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState([]);
  const { busy, error, run } = useAction();
  const bottom = useRef(null);
  const messages = useMemo(() => [...(msgQ.data || [])].reverse(), [msgQ.data]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "end" }); }, [messages.length]);

  const isChannel = conversation.kind === "channel";
  const frozen = !!conversation.frozen_at;
  const canPost = rights.create && !isChannel && !frozen;
  // Rename / archive / freeze: edit right, or the creator with the create right (RLS decides the latter).
  const canManage = rights.edit || rights.create;
  async function send() {
    if (!body.trim() || !canPost) return;
    // Only address agents that are in this conversation.
    const participantIds = new Set(participants.map((p) => p.id));
    const addressed = mentions.filter((id) => participantIds.has(id));
    await run(async () => {
      await rpc("ai_os_post_message", { p_conversation: conversation.id, p_body: body.trim(), p_mentions: addressed });
      setBody(""); setMentions([]);
      await Promise.all([msgQ.reload(), pendingQ.reload(), onChanged()]);
    });
  }
  async function setFrozen(on) {
    await run(async () => { await must(supabase.from("ai_os_conversations").update({ frozen_at: on ? new Date().toISOString() : null }).eq("id", conversation.id).select("id").single()); await onChanged(); });
  }
  async function archive() {
    await run(async () => { await must(supabase.from("ai_os_conversations").update({ archived: true }).eq("id", conversation.id).select("id").single()); await onChanged(); });
  }

  return (
    <Card className="flex min-h-[60vh] flex-col p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <div>
          <h3 className="font-semibold">{conversation.title}</h3>
          <p className="text-xs text-slate-500">{isChannel ? "external channel" : conversation.kind} · {participants.map((p) => p.name).join(", ") || "no agents"}</p>
        </div>
        <div className="flex items-center gap-1">
          {frozen && <Badge tone="violet" title={`Frozen ${fmtTime(conversation.frozen_at)}`}><Lock size={11} aria-hidden="true" /> Read only</Badge>}
          {canManage && <Button variant="ghost" onClick={() => setFrozen(!frozen)} disabled={busy} title={frozen ? "Allow messages again" : "Stop all messages (people and agents)"}>{frozen ? "Unfreeze" : "Freeze"}</Button>}
          {canManage && <Button variant="ghost" onClick={archive} disabled={busy}>Archive</Button>}
        </div>
      </div>
      {frozen && (
        <p className="border-b bg-violet-50 px-4 py-2 text-xs text-violet-900">
          This conversation is frozen{conversation.agent_turns_without_human > 0 ? ` after ${conversation.agent_turns_without_human} agent messages without a person` : ""}. Nobody — people or agents — can post until it is unfrozen.
        </p>
      )}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" style={{ maxHeight: "55vh" }} aria-live="polite">
        {messages.length === 0 && <p className="text-sm text-slate-500">No messages yet. Say hello.</p>}
        {messages.map((m) => {
          const mine = m.sender_type === "human";
          const agent = m.sender_agent_id ? agentsById.get(m.sender_agent_id) : null;
          if (m.sender_type === "system") return <p key={m.id} className="text-center text-xs text-slate-500">{m.body}</p>;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${mine ? "bg-slate-900 text-white" : m.sender_type === "external" ? "bg-sky-50 ring-1 ring-sky-200" : "bg-slate-100"}`}>
                <p className={`mb-0.5 text-xs ${mine ? "text-slate-300" : "text-slate-500"}`}>{agent?.name || m.sender_label || m.sender_type} · {fmtTime(m.created_at)}</p>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      {(pendingQ.data || []).length > 0 && (
        <div className="flex flex-wrap gap-2 border-t bg-slate-50 px-4 py-1.5 text-xs text-slate-600">
          {pendingQ.data.map((t) => <span key={t.id} className="inline-flex items-center gap-1">{agentsById.get(t.agent_id)?.name || "Agent"} <StatusBadge status={t.status} label={t.status === "running" ? "typing…" : undefined} /></span>)}
        </div>
      )}
      <div className="border-t px-4 py-3">
        <ErrorText>{error}</ErrorText>
        {isChannel ? <p className="text-sm text-slate-500">External channel thread (read only here). Agents reply in the channel; replies go through approvals and outbound guardrails.</p>
          : frozen ? <p className="text-sm text-slate-500">Read only while frozen.</p> : (
          <>
            {participants.length > 1 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-500">Address:</span>
                {participants.map((p) => {
                  const on = mentions.includes(p.id);
                  return <button key={p.id} type="button" aria-pressed={on} onClick={() => setMentions(on ? mentions.filter((x) => x !== p.id) : [...mentions, p.id])}
                    className={`rounded-full px-2 py-0.5 ring-1 ${on ? "bg-slate-900 text-white ring-slate-900" : "ring-slate-300"}`}>@{p.name}</button>;
                })}
                <span className="text-slate-500">{mentions.length ? "" : "(everyone)"}</span>
              </div>
            )}
            <div className="flex gap-2">
              <Textarea rows={2} value={body} disabled={!canPost} placeholder={canPost ? "Message… (Ctrl+Enter to send)" : "You do not have the right to post"} aria-label="Message"
                onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
              <Button variant="primary" disabled={!canPost || busy || !body.trim()} onClick={send} aria-label="Send"><Send size={16} /></Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function NewConversation({ onClose, onCreated }) {
  const { agents } = useAiOs();
  const [kind, setKind] = useState("direct");
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState([]);
  const { busy, error, setError, run } = useAction();
  async function create() {
    if (kind === "direct" && picked.length !== 1) { setError("Pick exactly one agent for a direct chat."); return; }
    if (kind === "group" && picked.length < 2) { setError("Pick at least two agents for a group chat."); return; }
    const t = title.trim() || (kind === "direct" ? `Chat with ${agents.find((a) => a.id === picked[0])?.name}` : "Group chat");
    await run(async () => onCreated(await rpc("ai_os_start_conversation", { p_kind: kind, p_title: t, p_agents: picked, p_room: null })));
  }
  return (
    <Drawer open title="New conversation" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={create}>Start</Button></>}>
      <ErrorText>{error}</ErrorText>
      <Field label="Type"><Select value={kind} onChange={(e) => { setKind(e.target.value); setPicked([]); }} options={[["direct", "Direct chat (one agent)"], ["group", "Group chat (several agents)"]]} /></Field>
      <Field label="Title (optional)"><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="Agents">
        <CheckList value={picked} onChange={(v) => setPicked(kind === "direct" ? v.slice(-1) : v)} options={agents.map((a) => [a.id, a.name, `${a.provider} · ${a.department}`])} />
      </Field>
      <p className="text-xs text-slate-500">Room conversations are opened from the Rooms section. <Badge>Tip</Badge> In group chats, address specific agents with the @ buttons; otherwise every agent replies.</p>
    </Drawer>
  );
}
