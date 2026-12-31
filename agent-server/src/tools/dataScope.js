// Scoped data queues: an agent reads (and, with approval, writes back to) a
// narrow, pre-defined slice of one table. Configured per agent in
// access.data_scopes:
//   [{ name: "ev_booking_queue", table: "booking_temp",
//      description: "EV bookings waiting for a Tata DMS sales order",
//      columns: ["id", "crm_opty_id", ...],
//      filters: [{ column: "ev_pv", op: "eq", value: "EV" }, { column: "crm_so_no", op: "empty" }],
//      exclude_ids: [5254], order_by: "id", limit: 50,
//      write: { key: "id", columns: ["crm_so_no", "crm_booking_date"], guard_empty: "crm_so_no" } }]
// (The example is from the sales CRM.) No table is scoped by default here.
// Only tables on the server allow-list can be scoped (AI_OS_DATA_SCOPE_TABLES
// adds to the default), so editing an agent in the CRM cannot expose others.
// READONLY_SCOPE_TABLES may be scoped only without a write block (lookups such
// as "find the booking for this opportunity"); a lookup scope may name
// match_columns (exact match) and search_columns (case-insensitive contains).
// Every write needs a person's approval and only lands if the guard column is
// still empty (no double booking).
import { textLimit } from "../selfHostedPolicy.js";
import { clip } from "../adapters/transcript.js";
import { liveAuthorization } from "./liveAuth.js";
import { writeBackBlocked } from "./bookingProgress.js";

export const DEFAULT_SCOPE_TABLES = [];
export const READONLY_SCOPE_TABLES = [];
// Tables a scope may carry a "correct" block for: fixes to existing values, each
// row compare-and-set against the value the agent saw, always approved by a
// person (AI_OS_CORRECTION_TABLES replaces this list on a server).
export const CORRECTION_TABLES = [];
export function correctionTables(env = {}) {
  const v = String(env.AI_OS_CORRECTION_TABLES ?? "").trim();
  return new Set(v ? v.split(",").map((x) => x.trim()).filter((x) => IDENT.test(x)) : CORRECTION_TABLES);
}
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const OPS = new Set(["eq", "neq", "empty", "not_empty", "in"]);

export function scopeTables(env = {}) {
  const extra = String(env.AI_OS_DATA_SCOPE_TABLES || "").split(",").map((s) => s.trim()).filter((s) => IDENT.test(s));
  return new Set([...DEFAULT_SCOPE_TABLES, ...extra]);
}

// Returns { scope } or { error } for one configured scope.
export function normaliseScope(raw, allowedTables) {
  const s = raw || {};
  if (!IDENT.test(s.name || "")) return { error: "scope name must be lower_snake_case" };
  const readonlyTable = !allowedTables.has(s.table) && READONLY_SCOPE_TABLES.includes(s.table);
  if (!allowedTables.has(s.table) && !readonlyTable) return { error: `table ${s.table} is not allowed for data scopes on this server` };
  if (readonlyTable && s.write) return { error: `table ${s.table} can only be scoped read-only` };
  const columns = (s.columns || []).filter((c) => IDENT.test(c));
  if (!columns.length) return { error: "scope needs columns" };
  const filters = [];
  for (const f of s.filters || []) {
    if (!IDENT.test(f.column || "") || !OPS.has(f.op)) return { error: `bad filter ${JSON.stringify(f)}` };
    filters.push({ column: f.column, op: f.op, value: f.value });
  }
  if (!filters.length) return { error: "a scope must have at least one filter" };
  let write = null;
  if (s.write) {
    const key = s.write.key || "id";
    const wcols = (s.write.columns || []).filter((c) => IDENT.test(c) && c !== key);
    if (!IDENT.test(key) || !wcols.length || !IDENT.test(s.write.guard_empty || "")) return { error: "write needs key, columns and guard_empty" };
    write = { key, columns: wcols, guardEmpty: s.write.guard_empty };
  }
  let correct = null;
  if (s.correct) {
    const ccols = (s.correct.columns || []).filter((c) => IDENT.test(c));
    if (!ccols.length) return { error: "correct needs columns" };
    correct = { columns: ccols, maxRows: Math.max(1, Math.min(20, Number(s.correct.max_rows) || 20)), disclosure: String(s.correct.disclosure || "").slice(0, 1500) };
  }
  const matchColumns = (s.match_columns || []).filter((c) => IDENT.test(c) && columns.includes(c));
  const searchColumns = (s.search_columns || []).filter((c) => IDENT.test(c) && columns.includes(c));
  return {
    scope: {
      matchColumns, searchColumns, key: IDENT.test(s.key || "") ? s.key : (s.write?.key && IDENT.test(s.write.key) ? s.write.key : "id"),
      name: s.name, table: s.table, description: String(s.description || "").slice(0, 300), columns, filters,
      excludeIds: (s.exclude_ids || []).map(Number).filter(Number.isFinite),
      orderBy: IDENT.test(s.order_by || "") ? s.order_by : columns[0],
      limit: Math.max(1, Math.min(200, Number(s.limit) || 50)),
      write, correct,
    },
  };
}

const quote = (v) => `"${String(v).replace(/"/g, '\\"')}"`;
export function applyFilters(q, scope) {
  for (const f of scope.filters) {
    if (f.op === "eq") q = q.eq(f.column, f.value);
    else if (f.op === "neq") q = q.neq(f.column, f.value);
    else if (f.op === "in") q = q.in(f.column, Array.isArray(f.value) ? f.value : [f.value]);
    else if (f.op === "empty") q = q.or(`${f.column}.is.null,${f.column}.eq.`);
    else if (f.op === "not_empty") q = q.not(f.column, "is", null).neq(f.column, "");
  }
  if (scope.excludeIds.length) q = q.not(scope.key, "in", `(${scope.excludeIds.join(",")})`);
  return q;
}

function describeFilters(scope) {
  return scope.filters.map((f) => (f.op === "empty" ? `${f.column} is empty` : f.op === "not_empty" ? `${f.column} is set` : f.op === "in" ? `${f.column} in ${JSON.stringify(f.value)}` : `${f.column} ${f.op === "eq" ? "=" : "≠"} ${quote(f.value)}`)).join(", ");
}

export function dataScopeTools({ agent, store, env, task = null }) {
  const authorised = liveAuthorization({ agent, store, task });
  const allowed = scopeTables(env);
  const correctable = correctionTables(env);
  const tools = [];
  for (const raw of agent.access?.data_scopes || []) {
    const { scope, error } = normaliseScope(raw, allowed);
    if (error) { console.warn(`[data scope] ${agent.name}: ${error}`); continue; }
    const db = store.client;
    const cols = [...new Set([...scope.columns, ...(scope.write ? [scope.write.key, scope.write.guardEmpty] : [])])].join(",");
    const where = describeFilters(scope);
    const props = { ids: { type: "array", items: { type: ["number", "string"] }, maxItems: 50 } };
    if (scope.matchColumns.length) props.match = { type: "object", additionalProperties: false, description: "Exact match on one or more columns.", properties: Object.fromEntries(scope.matchColumns.map((c) => [c, { type: "string" }])) };
    if (scope.searchColumns.length) props.search = { type: "object", additionalProperties: false, description: "Case-insensitive 'contains' search (at least 3 characters).", properties: Object.fromEntries(scope.searchColumns.map((c) => [c, { type: "string" }])) };
    const how = [scope.matchColumns.length && `match exactly on ${scope.matchColumns.join(", ")}`, scope.searchColumns.length && `search (contains) on ${scope.searchColumns.join(", ")}`].filter(Boolean).join("; ");
    tools.push({
      name: `${scope.name}_list`,
      description: clip(`${scope.description || `Rows of ${scope.table}`}. Read-only. Returns rows where ${where}${scope.excludeIds.length ? `, excluding ids ${scope.excludeIds.join(", ")}` : ""}. Pass ids to read specific rows (only rows in this scope)${how ? `; or ${how}` : ""}.`, 1000),
      input_schema: { type: "object", additionalProperties: false, properties: props },
      operation: "read",
      async execute({ ids, match, search } = {}) {
        let q = applyFilters(db.from(scope.table).select(cols), scope).order(scope.orderBy, { ascending: true }).limit(scope.limit);
        if (Array.isArray(ids) && ids.length) {
          const vals = ids.map((v) => (typeof v === "number" ? v : String(v).trim())).filter((v) => v !== "" && (typeof v !== "number" || Number.isFinite(v)));
          q = q.in(scope.key, vals);
        }
        for (const [c, v] of Object.entries(match || {})) {
          if (!scope.matchColumns.includes(c)) return { content: `Cannot match on ${c}. Allowed: ${scope.matchColumns.join(", ") || "none"}.`, is_error: true };
          q = q.eq(c, String(v));
        }
        for (const [c, v] of Object.entries(search || {})) {
          if (!scope.searchColumns.includes(c)) return { content: `Cannot search on ${c}. Allowed: ${scope.searchColumns.join(", ") || "none"}.`, is_error: true };
          const term = String(v).trim();
          if (term.length < 3) return { content: "Search terms need at least 3 characters.", is_error: true };
          q = q.ilike(c, `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
        }
        const { data, error: err } = await q;
        if (err) return { content: `Could not read ${scope.name}: ${err.message}`, is_error: true };
        return { content: textLimit(agent)(JSON.stringify({ scope: scope.name, count: data.length, rows: data }), 28000) };
      },
    });
    if (scope.correct && correctable.has(scope.table)) tools.push(correctTool({ agent, store, scope, cols }));
    else if (scope.correct) console.warn(`[data scope] ${agent.name}: corrections are not allowed on ${scope.table}`);
    if (!scope.write) continue;
    const w = scope.write;
    const pending = new Map(); // call fingerprint → row read during validation (for the approval preview)
    const fp = (i) => `${i.id}:${JSON.stringify(i.values || {})}`;
    tools.push({
      name: `${scope.name}_update`,
      description: clip(`Write back to ONE ${scope.table} row in your scope: set ${w.columns.join(", ")}. Always needs a person's approval. Lands only if ${w.guardEmpty} is still empty (never overwrites). Give the evidence (e.g. the DMS SO number and receipt you saw).`, 1000),
      input_schema: {
        type: "object", additionalProperties: false,
        properties: {
          id: { type: "number" },
          values: { type: "object", additionalProperties: false, properties: Object.fromEntries(w.columns.map((c) => [c, { type: "string" }])) },
          evidence: { type: "string" },
        },
        required: ["id", "values", "evidence"],
      },
      operation: "db_write",
      alwaysApprove: true,
      async validate(input) {
        const values = input.values || {};
        const keys = Object.keys(values);
        if (!keys.length) return "Give at least one value to write.";
        const bad = keys.filter((k) => !w.columns.includes(k));
        if (bad.length) return `Not writable in this scope: ${bad.join(", ")}. Allowed: ${w.columns.join(", ")}.`;
        if (keys.some((k) => typeof values[k] !== "string" || !values[k].trim() || values[k].length > 100)) return "Values must be non-empty text (max 100 characters).";
        if (!String(input.evidence || "").trim()) return "Give the evidence for this write.";
        // Booking recovery: the run's own write-back needs a passing final check
        // (DMS variant, Child VC and payment vs the CRM row and the authorisation).
        const auth = await authorised();
        if (auth?.policy?.recovery && auth.scope === scope.name && String(input.id) === auth.rowKey) {
          const why = await writeBackBlocked({ agent, store, auth, values }).catch((e) => `Could not read this booking's progress: ${e.message}. Stop and report.`);
          if (why) return why;
        }
        const { data, error: err } = await applyFilters(db.from(scope.table).select(cols), scope).eq(w.key, Number(input.id)).limit(1);
        if (err) return `Could not check the row: ${err.message}`;
        if (!data?.length) return `Row ${input.id} is not in your scope (it may already be done, held or excluded). Nothing was requested.`;
        pending.set(fp(input), data[0]);
        return null;
      },
      summarize(input) {
        const row = pending.get(fp(input)) || {};
        const who = ["customer_name", "crm_opty_id", "model", "variant_name"].filter((k) => row[k]).map((k) => `${k.replace(/_/g, " ")}: ${row[k]}`).join(", ");
        const sets = Object.entries(input.values || {}).map(([k, v]) => `${k} = ${quote(v)}`).join(", ");
        return `Update ${scope.table} row ${input.id}${who ? ` (${who})` : ""}: set ${sets}. Only if ${w.guardEmpty} is still empty. Evidence: ${clip(String(input.evidence || ""), 600)}`;
      },
      approvalPayload: (input) => ({ preview: { kind: "row_update", table: scope.table, id: input.id, before: pending.get(fp(input)) || null, set: input.values } }),
      // An authorised booking run may write its own result (e.g. crm_so_no)
      // to its own row only, in the expected format; anything else asks.
      async authorize(input) {
        const auth = await authorised();
        if (!auth || auth.scope !== scope.name || auth.rowKey === null || String(input.id) !== auth.rowKey) return null;
        const keys = Object.keys(input.values || {});
        if (!keys.length || keys.some((k) => !auth.policy.writeColumns.includes(k))) return null;
        if (auth.policy.resultPattern && keys.some((k) => !auth.policy.resultPattern.test(String(input.values[k]).trim()))) return null;
        return auth;
      },
      async execute(input, { approval, authorization } = {}) {
        if (!authorization && (!approval || approval.status !== "approved")) return { content: "Writes run only after a person approves them.", is_error: true };
        const { data, error: err } = await applyFilters(db.from(scope.table).update(input.values), scope)
          .eq(w.key, Number(input.id)).or(`${w.guardEmpty}.is.null,${w.guardEmpty}.eq.`).select(`${w.key},${w.columns.join(",")}`);
        if (err) return { content: `Write failed: ${err.message}`, is_error: true };
        if (!data?.length) return { content: `Not written: row ${input.id} is no longer in scope (${w.guardEmpty} was filled meanwhile, or it was removed). Check it; do not retry blindly.`, is_error: true };
        if (authorization?.policy?.recovery) {
          await store.bookingStep(agent.id, authorization.subject, task.id, "crm_writeback", { status: "done", values: input.values })
            .catch((e) => console.warn("[booking progress]", e.message));
        }
        await store.log({ actor_type: "agent", actor_agent: agent.id, action: "data_scope.updated", entity_type: scope.table, entity_id: String(input.id), summary: `${agent.name}: ${scope.table} ${input.id} ← ${JSON.stringify(input.values)}${authorization ? ` (booking authorisation for ${authorization.subject})` : ""}`.slice(0, 500) });
        return { content: `Written: ${JSON.stringify(data[0])}` };
      },
    });
  }
  return tools;
}

// <scope>_correct: propose fixes to existing values on up to 20 rows at once.
// One approval covers the batch, with a before/after table; every row lands
// only if each corrected column still holds exactly the value the agent saw
// (compare-and-set), so nothing changed meanwhile is overwritten.
function correctTool({ agent, store, scope, cols }) {
  const c = scope.correct;
  const db = store.client;
  const pending = new Map();
  const fp = (i) => JSON.stringify(i.rows || []);
  const allCols = [...new Set([...cols.split(","), ...c.columns])].join(",");
  return {
    name: `${scope.name}_correct`,
    description: clip(`Propose corrections to existing ${scope.table} rows in your scope (up to ${c.maxRows} at once): set ${c.columns.join(", ")}. For every row give its ${scope.key}, the new values (set) and the CURRENT values you saw (expect) for the same columns. Always needs a person's approval; a row is changed only if it still holds the expected values.${c.disclosure ? ` Note: ${c.disclosure}` : ""}`, 1200),
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        rows: {
          type: "array", minItems: 1, maxItems: c.maxRows,
          items: {
            type: "object", additionalProperties: false,
            properties: {
              key: { type: ["number", "string"] },
              set: { type: "object", additionalProperties: false, properties: Object.fromEntries(c.columns.map((k) => [k, { type: "string" }])) },
              expect: { type: "object", additionalProperties: false, properties: Object.fromEntries(c.columns.map((k) => [k, { type: ["string", "null"] }])) },
              evidence: { type: "string" },
            },
            required: ["key", "set", "expect", "evidence"],
          },
        },
        reason: { type: "string" },
      },
      required: ["rows", "reason"],
    },
    operation: "db_write",
    alwaysApprove: true,
    async validate(input) {
      const rows = input.rows || [];
      if (!rows.length || rows.length > c.maxRows) return `Give 1 to ${c.maxRows} rows.`;
      if (!String(input.reason || "").trim()) return "Say why these corrections are needed.";
      const keys = rows.map((r) => String(r.key));
      if (new Set(keys).size !== keys.length) return "Each row may appear only once.";
      for (const r of rows) {
        const setKeys = Object.keys(r.set || {});
        if (!setKeys.length) return `Row ${r.key}: nothing to set.`;
        const bad = setKeys.filter((k) => !c.columns.includes(k));
        if (bad.length) return `Row ${r.key}: not correctable: ${bad.join(", ")}. Allowed: ${c.columns.join(", ")}.`;
        if (setKeys.some((k) => !(k in (r.expect || {})))) return `Row ${r.key}: give the current value (expect) for every column you set.`;
        if (setKeys.some((k) => typeof r.set[k] !== "string" || !r.set[k].trim() || r.set[k].length > 100)) return `Row ${r.key}: new values must be non-empty text (max 100 characters).`;
        if (!String(r.evidence || "").trim()) return `Row ${r.key}: give the evidence.`;
      }
      const { data, error: err } = await applyFilters(db.from(scope.table).select(allCols), scope).in(scope.key, keys.map((k) => (/^\d+$/.test(k) ? Number(k) : k)));
      if (err) return `Could not check the rows: ${err.message}`;
      const byKey = new Map((data || []).map((d) => [String(d[scope.key]), d]));
      const before = {};
      for (const r of rows) {
        const cur = byKey.get(String(r.key));
        if (!cur) return `Row ${r.key} is not in your scope. Nothing was requested.`;
        for (const k of Object.keys(r.set)) {
          if (String(cur[k] ?? "") !== String(r.expect[k] ?? "")) return `Row ${r.key}: ${k} is now ${JSON.stringify(cur[k] ?? null)}, not ${JSON.stringify(r.expect[k])}. Re-read it before proposing.`;
        }
        before[String(r.key)] = cur;
      }
      pending.set(fp(input), before);
      return null;
    },
    summarize(input) {
      const before = pending.get(fp(input)) || {};
      const lines = (input.rows || []).map((r) => {
        const row = before[String(r.key)] || {};
        const who = ["customer_name", "crm_opty_id"].filter((k) => row[k]).map((k) => row[k]).join(", ");
        return `• ${scope.table} ${r.key}${who ? ` (${who})` : ""}: ${Object.entries(r.set).map(([k, v]) => `${k} ${quote(r.expect[k] ?? "")} → ${quote(v)}`).join(", ")}. Evidence: ${clip(String(r.evidence), 200)}`;
      });
      return clip(`Correct ${lines.length} ${scope.table} row(s): ${clip(String(input.reason || ""), 300)}\n${lines.join("\n")}${c.disclosure ? `\nSide effects: ${c.disclosure}` : ""}\nEach row changes only if it still holds the expected value.`, 3900);
    },
    approvalPayload: (input) => {
      const before = pending.get(fp(input)) || {};
      return { preview: { kind: "row_corrections", table: scope.table, key: scope.key, disclosure: c.disclosure || null, rows: (input.rows || []).map((r) => ({ key: r.key, before: before[String(r.key)] || null, set: r.set, expect: r.expect, evidence: r.evidence })) } };
    },
    async execute(input, { approval } = {}) {
      if (!approval || approval.status !== "approved") return { content: "Corrections run only after a person approves them.", is_error: true };
      const done = [], skipped = [];
      for (const r of input.rows) {
        let q = applyFilters(db.from(scope.table).update(r.set), scope).eq(scope.key, /^\d+$/.test(String(r.key)) ? Number(r.key) : r.key);
        for (const k of Object.keys(r.set)) q = r.expect[k] === null || r.expect[k] === "" ? q.or(`${k}.is.null,${k}.eq.`) : q.eq(k, r.expect[k]);
        const { data, error: err } = await q.select(`${scope.key},${Object.keys(r.set).join(",")}`);
        if (err) skipped.push(`${r.key} (error: ${err.message})`);
        else if (!data?.length) skipped.push(`${r.key} (changed meanwhile or no longer in scope)`);
        else done.push(data[0]);
      }
      await store.log({ actor_type: "agent", actor_agent: agent.id, action: "data_scope.corrected", entity_type: scope.table, entity_id: done.map((d) => d[scope.key]).join(",").slice(0, 200), summary: clip(`${agent.name}: corrected ${done.length} ${scope.table} row(s)${skipped.length ? `; not changed: ${skipped.join("; ")}` : ""}`, 500) });
      return { content: `Corrected ${done.length} row(s): ${JSON.stringify(done)}${skipped.length ? `\nNot changed (check them; do not retry blindly): ${skipped.join("; ")}` : ""}`, is_error: done.length === 0 };
    },
  };
}
