// Agent Migrations: import agents from other platforms (GrokBot first) and take
// each one through its pilot until it is safe to delete the original.
import React, { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, ClipboardCopy, Download, FileUp, MessageSquare, Upload, XCircle } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { AGENT_HOST_PROVIDERS, CRM_MODULES, DEPARTMENTS, PROVIDERS } from "../../../lib/aiOs/constants";
import { fmtAgo, fmtTime, rpc, useQuery } from "../../../lib/aiOs/api";
import { runtimeForProvider } from "../../../lib/aiOs/providerCatalog";
import {
  ITEM_STATUSES, MAX_FILE_BYTES, MIGRATION_CHECKS, MIGRATION_STATUSES, agentFilePath, isTextFile, migrationVerdict, parseExports, planImport,
} from "../../../lib/aiOs/agentImport";
import { EXPORT_PROMPT } from "../../../lib/aiOs/exportPrompt";
import { useAiOs } from "./context";
import { Badge, Button, Card, CheckList, Drawer, Empty, ErrorText, Field, Input, Loading, SectionHeader, Select, Textarea, Toggle, useAction } from "./ui";

const BUCKET = "ai-os-agent-files";
const STATUS_TONE = { exact: "green", approximated: "blue", needs_setup: "amber", not_supported: "red" };
const MIG_TONE = { imported: "gray", testing: "blue", ready: "blue", safe_to_delete: "green", failed: "red" };
const BRIDGE_CMD = 'node tools/grokbot-export/export-bot.mjs --list\nnode tools/grokbot-export/export-bot.mjs "<bot name>"';

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function MigrationsSection() {
  const { rights, params, go } = useAiOs();
  const [wizard, setWizard] = useState(params?.get?.("import") === "1");
  const [openId, setOpenId] = useState(params?.get?.("migration") || null);
  const migsQ = useQuery(() => supabase.from("ai_os_agent_migrations").select("*").order("created_at", { ascending: false }), [], { pollMs: 30000, realtimeTable: "ai_os_agent_migrations" });
  const open = (migsQ.data || []).find((m) => m.id === openId);

  return (
    <div>
      <SectionHeader
        title="Agent Migrations"
        subtitle="Bring agents from GrokBot (or another platform) into AI OS, test each one, and only then retire the original."
        actions={<Button variant="primary" disabled={!rights.approve} title={rights.approve ? "" : "Needs the approve right"} onClick={() => setWizard(true)}><FileUp size={16} /> Import Agent</Button>}
      />
      <ErrorText>{migsQ.error}</ErrorText>
      {migsQ.loading && !migsQ.data ? <Loading /> : (migsQ.data || []).length === 0 ? (
        <Empty>No migrations yet. Click Import Agent and follow the steps.</Empty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {migsQ.data.map((m) => {
            const passed = MIGRATION_CHECKS.filter((c) => m.checks?.[c.id]?.status === "passed").length;
            return (
              <Card key={m.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-slate-900">{m.agent_name}</h3>
                    <p className="text-sm text-slate-600">from {m.source_system}{m.source_bot_name ? ` · ${m.source_bot_name}` : ""}</p>
                  </div>
                  <Badge tone={MIG_TONE[m.status]}>{MIGRATION_STATUSES[m.status] || m.status}</Badge>
                </div>
                <div className="mt-2 h-1.5 rounded bg-slate-100" aria-label={`${passed} of ${MIGRATION_CHECKS.length} checks passed`}>
                  <div className="h-1.5 rounded bg-emerald-500" style={{ width: `${(passed / MIGRATION_CHECKS.length) * 100}%` }} />
                </div>
                <p className="mt-1 text-xs text-slate-500">{passed}/{MIGRATION_CHECKS.length} checks passed · imported {fmtAgo(m.created_at)}{m.original_deleted_at ? " · original deleted" : ""}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button onClick={() => setOpenId(m.id)}>Open</Button>
                  {m.agent_id && <Button onClick={() => go("conversations", { agent: m.agent_id })}><MessageSquare size={14} /> Chat</Button>}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {wizard && <ImportWizard onClose={() => setWizard(false)} onDone={async (id) => { setWizard(false); await migsQ.reload(); setOpenId(id); }} />}
      {open && <MigrationDrawer mig={open} onClose={() => setOpenId(null)} reload={migsQ.reload} />}
    </div>
  );
}

// ── Wizard ────────────────────────────────────────────────────────────────────
const STEPS = ["Export", "Review", "Import"];

function ImportWizard({ onClose, onDone }) {
  const { agents, go } = useAiOs();
  const [step, setStep] = useState(0);
  const [texts, setTexts] = useState([""]);
  const [uploads, setUploads] = useState([]); // File objects for the agent's file store
  const [opts, setOpts] = useState({ provider: "Claude Code", providerAccountId: "", model: "", department: "", modules: null, monthlyBudget: 25, readOnly: true });
  const [progress, setProgress] = useState([]);
  const [result, setResult] = useState(null);
  const { busy, error, setError, run } = useAction();
  const accountsQ = useQuery(() => supabase.from("ai_os_provider_accounts").select("id,runtime,label,status,host_id,is_default").order("label"), []);
  const hostsQ = useQuery(() => supabase.from("ai_os_agent_hosts").select("id,name,kind"), []);
  const connectorsQ = useQuery(() => supabase.from("ai_os_connectors").select("id,key,name,kind,enabled"), []);

  const parsed = useMemo(() => parseExports(texts), [texts]);
  const hostKind = (id) => (hostsQ.data || []).find((h) => h.id === id)?.kind;
  const accounts = (accountsQ.data || []).filter((a) => a.runtime === runtimeForProvider(opts.provider) && hostKind(a.host_id) !== "edge");
  const plan = useMemo(() => (parsed.bundle ? planImport(parsed.bundle, {
    agents, connectors: connectorsQ.data || [], browser: "fetch", provider: opts.provider, providerAccountId: opts.providerAccountId || null,
    model: opts.model || null, department: opts.department || undefined, modules: opts.modules ?? undefined, monthlyBudget: Number(opts.monthlyBudget), readOnly: opts.readOnly,
  }) : null), [parsed.bundle, agents, connectorsQ.data, opts]);
  const blocking = parsed.errors.filter((e) => !/^Export \d+:/.test(e) || !parsed.bundle);

  async function readFiles(fileList) {
    const jsons = [];
    const others = [];
    for (const f of fileList) {
      if (/\.json$/i.test(f.name) || f.type === "application/json") jsons.push(await f.text());
      else others.push(f);
    }
    if (jsons.length) setTexts((t) => [...t.filter((x) => x.trim()), ...jsons]);
    if (others.length) setUploads((u) => [...u, ...others]);
  }

  async function doImport() {
    if (!plan) return;
    if (!opts.providerAccountId) { setError("Choose the signed-in account this agent will use."); return; }
    const big = uploads.find((f) => f.size > MAX_FILE_BYTES);
    if (big) { setError(`${big.name} is larger than 20 MB.`); return; }
    await run(async () => {
      const log = (line) => setProgress((p) => [...p, line]);
      setProgress([]);
      // Text uploads go to knowledge; the rest to the private file store after the agent exists.
      const payload = structuredClone(plan.payload);
      const binaries = [];
      for (const f of uploads) {
        if (isTextFile(f.name, f.type) && f.size <= 200_000) {
          payload.knowledge.push({ kind: "knowledge", title: `File: ${f.name}`.slice(0, 200), content: (await f.text()) || "(empty)", tags: ["imported", "file"] });
        } else binaries.push(f);
      }
      payload.files = payload.files.filter((x) => !uploads.some((u) => u.name === x.name)).concat(uploads.map((u) => ({ name: u.name, mime: u.type || null, bytes: u.size })));
      log("Creating the agent, knowledge, schedules and history…");
      const r = await rpc("ai_os_import_agent", { p_payload: payload });
      log(`Agent created (paused). ${r.knowledge} knowledge items, ${r.schedules} schedules (off), ${r.messages} history messages.`);

      const backup = JSON.stringify({ exported: parsed.bundle, raw_exports: texts.filter((t) => t.trim()), plan: plan.payload, imported_at: new Date().toISOString() }, null, 2);
      const path = `migrations/${r.migration_id}/export.json`;
      log("Storing the backup of the original export…");
      const up = await supabase.storage.from(BUCKET).upload(path, new Blob([backup], { type: "application/json" }), { upsert: false, contentType: "application/json" });
      if (up.error) throw new Error(`Backup upload failed: ${up.error.message}`);
      await rpc("ai_os_migration_set_backup", { p_migration: r.migration_id, p_path: path, p_sha256: await sha256Hex(backup), p_bytes: new Blob([backup]).size });
      log("Backup stored and verified.");

      for (const f of binaries) {
        const res = await supabase.storage.from(BUCKET).upload(agentFilePath(r.agent_id, f.name), f, { upsert: true, contentType: f.type || "application/octet-stream" });
        log(res.error ? `File ${f.name}: upload failed (${res.error.message})` : `File ${f.name}: stored`);
      }
      setResult(r);
      setStep(2);
      downloadText(`${(plan.payload.agent.name || "agent").replace(/[^\w-]+/g, "_")}-export-backup.json`, backup);
      log("A copy of the backup was downloaded to this computer.");
    });
  }

  const footer = (
    <>
      {step > 0 && !result && <Button onClick={() => setStep(step - 1)}><ArrowLeft size={14} /> Back</Button>}
      {step === 0 && <Button variant="primary" disabled={!parsed.bundle || blocking.length > 0} onClick={() => setStep(1)}>Review <ArrowRight size={14} /></Button>}
      {step === 1 && <Button variant="primary" disabled={busy || !plan} onClick={doImport}><Upload size={14} /> {busy ? "Importing…" : "Import as paused agent"}</Button>}
      {result && <Button variant="primary" onClick={() => onDone(result.migration_id)}>Open pilot checklist</Button>}
      {result && <Button onClick={() => go("conversations", { agent: result.agent_id })}><MessageSquare size={14} /> Chat with it</Button>}
    </>
  );

  return (
    <Drawer open wide title={`Import Agent — ${STEPS[step]}`} onClose={onClose} footer={footer}>
      <ol className="flex gap-2 text-xs">{STEPS.map((s, i) => <li key={s}><Badge tone={i === step ? "blue" : i < step ? "green" : "gray"}>{i + 1}. {s}</Badge></li>)}</ol>
      <ErrorText>{error}</ErrorText>

      {step === 0 && (
        <div className="space-y-4">
          <Card>
            <h4 className="font-semibold">1. Ask the agent to export itself</h4>
            <p className="mt-1 text-sm text-slate-600">Open the agent in GrokBot, paste this prompt, and copy its whole reply (including the BEGIN/END lines). It only describes itself; nothing in GrokBot is changed. If it answers in parts, paste each part.</p>
            <div className="mt-2 flex gap-2">
              <Button onClick={() => navigator.clipboard?.writeText(EXPORT_PROMPT)}><ClipboardCopy size={14} /> Copy export prompt</Button>
              <Button onClick={() => downloadText("agent-export-prompt.txt", EXPORT_PROMPT)}><Download size={14} /> Download</Button>
            </div>
          </Card>
          <Card>
            <h4 className="font-semibold">2. Optional: read history, routines and files with the bridge</h4>
            <p className="mt-1 text-sm text-slate-600">On the Mac with GrokBot signed in (Node.js 22+), from a copy of this repository. Read-only; it closes GrokBot's debug port when done. Upload <code>bridge-export.json</code> and the files it saved.</p>
            <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-2 text-xs text-slate-100">{BRIDGE_CMD}</pre>
          </Card>
          <Card>
            <h4 className="font-semibold">3. Paste or upload the exports</h4>
            {texts.map((t, i) => (
              <Field key={i} label={`Export ${i + 1}`} className="mt-2">
                <Textarea rows={6} value={t} placeholder="Paste the agent's reply or bridge-export.json here" onChange={(e) => setTexts(texts.map((x, j) => (j === i ? e.target.value : x)))} />
              </Field>
            ))}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button onClick={() => setTexts([...texts, ""])}>Add another part</Button>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm">
                <FileUp size={14} /> Upload exports and files
                <input type="file" multiple className="sr-only" onChange={(e) => { readFiles([...e.target.files]); e.target.value = ""; }} />
              </label>
              {uploads.length > 0 && <span className="text-xs text-slate-600">{uploads.length} file(s) for the agent's file store</span>}
            </div>
            {parsed.bundle && <p className="mt-2 text-sm text-emerald-700">Read: {parsed.bundle.agent?.name || "unnamed"} — {["skills", "workflows", "routines", "memory", "knowledge", "conversations", "files"].map((k) => `${parsed.bundle[k].length} ${k}`).join(", ")}</p>}
            {texts.some((t) => t.trim()) && parsed.errors.map((e) => <p key={e} className="mt-1 text-sm text-amber-700">{e}</p>)}
          </Card>
        </div>
      )}

      {step === 1 && plan && (
        <div className="space-y-4">
          <Card>
            <h4 className="font-semibold">How it will run</h4>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <Field label="AI provider (runs on the AI OS agent host)">
                <Select value={opts.provider} options={AGENT_HOST_PROVIDERS} onChange={(e) => setOpts({ ...opts, provider: e.target.value, providerAccountId: "", model: "" })} />
              </Field>
              <Field label="Signed-in account" hint={accounts.length ? "" : "No account for this provider yet: sign in under AI Providers first."}>
                <Select value={opts.providerAccountId} placeholder="Choose…" options={accounts.map((a) => [a.id, `${a.label} (${a.status})`])} onChange={(e) => setOpts({ ...opts, providerAccountId: e.target.value })} />
              </Field>
              <Field label="Model (optional)">
                <Select value={opts.model} placeholder="Account default" options={PROVIDERS[opts.provider]?.models || []} onChange={(e) => setOpts({ ...opts, model: e.target.value })} />
              </Field>
              <Field label="Department">
                <Select value={opts.department || plan.payload.agent.department} options={DEPARTMENTS} onChange={(e) => setOpts({ ...opts, department: e.target.value })} />
              </Field>
              <Field label="Monthly budget (USD)">
                <Input type="number" min={0} value={opts.monthlyBudget} onChange={(e) => setOpts({ ...opts, monthlyBudget: e.target.value })} />
              </Field>
            </div>
            <div className="mt-3">
              <Toggle checked={opts.readOnly} onChange={(v) => setOpts({ ...opts, readOnly: v })} label="Read-only pilot: CRM reads and its own memory only (no CRM changes, messages, calls, browser or other external tools)" />
            </div>
            <Field label="CRM modules it may read (suggested from its instructions)" className="mt-3">
              <CheckList options={Object.entries(CRM_MODULES)} value={opts.modules ?? plan.payload.agent.access.modules} onChange={(v) => setOpts({ ...opts, modules: v })} />
            </Field>
            <p className="mt-2 text-xs text-slate-500">The agent is created <b>paused</b>, with its own workspace and memory, operations {plan.payload.agent.access.operations.join(", ")}, and the mandatory approvals. Schedules are created <b>off</b>. Contact details stay hidden.</p>
          </Card>

          <div className="flex flex-wrap gap-2">
            {Object.entries(ITEM_STATUSES).map(([k, label]) => <Badge key={k} tone={STATUS_TONE[k]}>{plan.counts[k]} {label}</Badge>)}
          </div>
          {plan.warnings.map((w) => <p key={w} className="text-sm text-amber-700">{w}</p>)}
          <div className="overflow-x-auto rounded border">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Area</th><th className="px-3 py-2">Item</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">How</th></tr></thead>
              <tbody>
                {plan.items.map((it, i) => (
                  <tr key={i} className="border-t align-top">
                    <td className="px-3 py-1.5 text-slate-500">{it.area}</td>
                    <td className="px-3 py-1.5">{it.name}</td>
                    <td className="px-3 py-1.5"><Badge tone={STATUS_TONE[it.status]}>{ITEM_STATUSES[it.status]}</Badge></td>
                    <td className="px-3 py-1.5 text-slate-600">{it.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {busy && <Loading label="Importing…" />}
        </div>
      )}

      {(step === 2 || progress.length > 0) && (
        <Card>
          <h4 className="font-semibold">Progress</h4>
          <ul className="mt-1 space-y-0.5 text-sm">{progress.map((p, i) => <li key={i}>• {p}</li>)}</ul>
          {result && <p className="mt-2 text-sm">Next: open the pilot checklist and test the agent. Do not delete the original until it says “Safe to delete original”.</p>}
        </Card>
      )}
    </Drawer>
  );
}

// ── Pilot checklist ───────────────────────────────────────────────────────────
function MigrationDrawer({ mig, onClose, reload }) {
  const { rights, agents, go } = useAiOs();
  const [notes, setNotes] = useState({});
  const { busy, error, run } = useAction();
  const agent = agents.find((a) => a.id === mig.agent_id);
  const verdict = migrationVerdict(mig.checks, { hasBackup: !!mig.backup_path });
  const report = mig.report || {};
  const filesQ = useQuery(() => (mig.agent_id ? supabase.storage.from(BUCKET).list(mig.agent_id, { limit: 200 }) : Promise.resolve({ data: [] })), [mig.agent_id]);

  const record = (check, status) => run(async () => {
    await rpc("ai_os_migration_record_check", { p_migration: mig.id, p_check: check, p_status: status, p_detail: notes[check] || null, p_evidence: {} });
    await reload();
  });
  const downloadBackup = () => run(async () => {
    const { data, error: e } = await supabase.storage.from(BUCKET).download(mig.backup_path);
    if (e) throw new Error(e.message);
    downloadText(`${mig.agent_name.replace(/[^\w-]+/g, "_")}-export-backup.json`, await data.text());
  });
  const markDeleted = () => {
    if (!window.confirm(`Record that you deleted "${mig.source_bot_name || mig.agent_name}" in ${mig.source_system}? AI OS never deletes it for you.`)) return;
    run(async () => { await rpc("ai_os_migration_mark_original_deleted", { p_migration: mig.id }); await reload(); });
  };

  return (
    <Drawer open wide title={`Migration — ${mig.agent_name}`} onClose={onClose}
      footer={<>
        {mig.backup_path && <Button onClick={downloadBackup} disabled={busy}><Download size={14} /> Download backup</Button>}
        {agent && <Button onClick={() => go("conversations", { agent: agent.id })}><MessageSquare size={14} /> Test in chat</Button>}
        {agent && <Button onClick={() => go("employees")}>Agent settings</Button>}
      </>}>
      <ErrorText>{error}</ErrorText>
      <Card className={verdict.safeToDelete ? "border-emerald-300 bg-emerald-50" : ""}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="font-semibold">{verdict.safeToDelete ? "Safe to delete original" : MIGRATION_STATUSES[verdict.status]}</p>
            <p className="text-sm text-slate-600">{verdict.reason}</p>
          </div>
          {mig.original_deleted_at ? <Badge tone="green">Original deleted {fmtTime(mig.original_deleted_at)}</Badge>
            : <Button variant="danger" disabled={!verdict.safeToDelete || !rights.approve || busy} onClick={markDeleted}>I deleted the original</Button>}
        </div>
        <p className="mt-2 text-xs text-slate-500">Agent: {agent ? `${agent.name} (${agent.status})` : "archived or removed"} · Source: {mig.source_system}{mig.source_bot_id ? ` ${mig.source_bot_id}` : ""} · Backup: {mig.backup_path ? `${mig.backup_bytes} bytes, sha256 ${mig.backup_sha256?.slice(0, 12)}…` : "none"}</p>
      </Card>

      <Card>
        <h4 className="font-semibold">Pilot checks</h4>
        <p className="text-sm text-slate-600">Resume the agent (AI Employees → resume) while testing. Record each result with what you saw.</p>
        <ul className="mt-2 divide-y">
          {MIGRATION_CHECKS.map((c) => {
            const st = mig.checks?.[c.id];
            return (
              <li key={c.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm">
                    {st?.status === "passed" ? <CheckCircle2 size={16} className="text-emerald-600" aria-label="passed" /> : st?.status === "failed" ? <XCircle size={16} className="text-red-600" aria-label="failed" /> : <span className="inline-block h-4 w-4 rounded-full border border-slate-300" aria-label="not tested" />}
                    {c.label}
                  </span>
                  {c.id !== "backup" && rights.approve && !mig.original_deleted_at && (
                    <span className="flex gap-1">
                      <Input className="w-56" placeholder="What you saw (task id, note)" value={notes[c.id] || ""} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
                      <Button variant="success" disabled={busy} onClick={() => record(c.id, "passed")}>Pass</Button>
                      <Button variant="danger" disabled={busy} onClick={() => record(c.id, "failed")}>Fail</Button>
                      {st && <Button variant="ghost" disabled={busy} onClick={() => record(c.id, "pending")}>Reset</Button>}
                    </span>
                  )}
                </div>
                {st?.detail && <p className="ml-6 text-xs text-slate-500">{st.detail} · {fmtTime(st.at)}</p>}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <h4 className="font-semibold">What was imported</h4>
        <p className="text-sm text-slate-600">{Object.entries(report.imported || {}).map(([k, v]) => `${v} ${k}`).join(" · ")}</p>
        <div className="mt-2 flex flex-wrap gap-2">{Object.entries(ITEM_STATUSES).map(([k, label]) => <Badge key={k} tone={STATUS_TONE[k]}>{report.counts?.[k] ?? 0} {label}</Badge>)}</div>
        {(report.credentials_needed || []).length > 0 && (
          <div className="mt-2 text-sm">
            <p className="font-medium text-amber-800">Sign in again (AI OS → Connectors):</p>
            <ul className="ml-4 list-disc">{report.credentials_needed.map((c, i) => <li key={i}>{c.app}{c.permissions?.length ? ` — ${c.permissions.join(", ")}` : ""}</li>)}</ul>
          </div>
        )}
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer">Item-by-item mapping ({(report.items || []).length})</summary>
          <ul className="mt-1 space-y-0.5">{(report.items || []).map((it, i) => <li key={i}><Badge tone={STATUS_TONE[it.status]}>{ITEM_STATUSES[it.status]}</Badge> <span className="text-slate-500">{it.area}:</span> {it.name} — <span className="text-slate-600">{it.note}</span></li>)}</ul>
        </details>
        <p className="mt-2 text-sm">Files in its private store: {(filesQ.data || []).map((f) => f.name).join(", ") || "none"}</p>
      </Card>
    </Drawer>
  );
}
