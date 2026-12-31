// Read-only CRM access for agents. The execution server uses the service role,
// so this module IS the access boundary: module grants, column allow-lists,
// forced branch scoping and row limits are all enforced here.
import { branchScope, moduleAllowed } from "../../../src/lib/aiOs/policy.js";
import { clip } from "../adapters/transcript.js";
import { AUDIT_MODULES, isRealDate } from "../../../src/lib/aiOs/crmActions.js";
import { CRM_CATALOG } from "./crmCatalog.js";
import { BRANCH_ALIASES } from "../../../src/lib/aiOs/constants.js";

export { CRM_CATALOG };

const MAX_ROWS = 100;
const MAX_GROUP_SCAN = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

// The agent's modules that exist in the catalog, in the agent's order.
function agentModules(agent) {
  return [...new Set((agent.access?.modules || []).filter((m) => CRM_CATALOG[m]))];
}

export function crmToolSchema(agent) {
  const modules = agentModules(agent);
  const tables = [...new Set(modules.flatMap((m) => Object.keys(CRM_CATALOG[m])))];
  const describe = modules.map((m) => `[${m}]\n${Object.entries(CRM_CATALOG[m]).map(([t, spec]) => `${t}: ${spec.columns.join(", ")}${spec.branchless ? " (not branch-specific)" : ""}`).join("\n")}`).join("\n");
  return {
    name: "crm_query",
    description: `Read-only query against the Techwheels CRM, limited to this agent's modules and branches. Returns up to ${MAX_ROWS} rows, a count, or counts grouped by one column. A table listed under several modules is read through the first one unless "module" is given.\nTables and columns by module:\n${describe}`,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        table: { type: "string", enum: tables },
        module: { type: "string", enum: modules, description: "Module whose view of the table to use (optional)." },
        columns: { type: "array", items: { type: "string" }, description: "Columns to return (default: all allowed)." },
        filters: { type: "object", description: "Equality filters: {column: value} or {column: [values]}." },
        date_from: { type: "string", description: "ISO date; inclusive lower bound on the table's main date column." },
        date_to: { type: "string", description: "ISO date; exclusive upper bound." },
        order_by: { type: "string" },
        descending: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: MAX_ROWS },
        mode: { type: "string", enum: ["rows", "count", "group_count"], description: "rows (default), count, or group_count (needs group_by)." },
        group_by: { type: "string" },
      },
      required: ["table"],
    },
  };
}

// Resolves the module through which the agent reads a table: the requested
// module, else the first of the agent's modules that lists it, else (for the
// error message) any module that lists it.
export function findTable(table, agent = null, requested = null) {
  if (requested) {
    const spec = CRM_CATALOG[requested]?.[table];
    if (!spec) throw new Error(`Table "${table}" is not part of the ${requested} module.`);
    return [requested, spec];
  }
  for (const m of agent ? agentModules(agent) : []) if (CRM_CATALOG[m][table]) return [m, CRM_CATALOG[m][table]];
  for (const [module, tables] of Object.entries(CRM_CATALOG)) if (tables[table]) return [module, tables[table]];
  return [null, null];
}

// The PostgREST embed used to force branch scope through a parent table.
export function branchEmbed(via) {
  return `${via.relation}${via.fk ? `!${via.fk}` : ""}!inner(${via.column})`;
}

// Turns model input into a validated query plan, or throws with a reason the model can act on.
export function planCrmQuery(agent, input = {}) {
  const [module, spec] = findTable(input.table, agent, input.module || null);
  if (!spec) throw new Error(`Unknown table "${input.table}".`);
  if (!moduleAllowed(agent, module)) throw new Error(`This agent has no read access to the ${module} module.`);
  const branches = branchScope(agent)?.flatMap((b) => [b, ...(Object.hasOwn(BRANCH_ALIASES, b) ? BRANCH_ALIASES[b] : [])]) ?? null;
  if (spec.branchless && branches) throw new Error(`${input.table} is not branch-specific; only agents with access to all branches can read it.`);
  const allowed = new Set([...spec.columns, ...(agent.access?.include_contact_details ? spec.contact : [])]);
  const assertCol = (c, what) => { if (!allowed.has(c)) throw new Error(`Column "${c}" is not available for ${what} on ${input.table}.`); };
  const columns = input.columns?.length ? input.columns : [...allowed];
  columns.forEach((c) => assertCol(c, "reading"));
  const filters = [];
  for (const [col, val] of Object.entries(input.filters || {})) {
    assertCol(col, "filtering");
    if (Array.isArray(val)) {
      if (!val.length || val.length > 100 || val.some((v) => v !== null && typeof v === "object")) throw new Error(`Filter on ${col} needs 1–100 plain values.`);
      filters.push({ op: "in", col, val });
    } else if (val === null) filters.push({ op: "is", col, val: null });
    else if (typeof val === "object") throw new Error(`Filter on ${col} must be a plain value or a list.`);
    else filters.push({ op: "eq", col, val });
  }
  for (const [key, op] of [["date_from", "gte"], ["date_to", "lt"]]) {
    if (input[key] == null) continue;
    if (!spec.dateColumn) throw new Error(`${input.table} has no date column to filter on.`);
    if (!DATE_RE.test(String(input[key]))) throw new Error(`${key} must be an ISO date.`);
    filters.push({ op, col: spec.dateColumn, val: input[key] });
  }
  const mode = input.mode || "rows";
  if (mode === "group_count") {
    if (!input.group_by) throw new Error("group_count needs group_by.");
    assertCol(input.group_by, "grouping");
  }
  if (input.order_by) assertCol(input.order_by, "ordering");
  return {
    table: input.table, module, mode, columns, filters, key: spec.key || "id",
    branch: branches ? (spec.branchColumn ? { col: spec.branchColumn, val: branches } : { col: `${spec.branchVia.relation}.${spec.branchVia.column}`, val: branches, embed: spec.branchVia }) : null,
    orderBy: input.order_by || (mode === "rows" ? spec.dateColumn : null),
    descending: input.descending !== false,
    limit: Math.min(Math.max(1, Number(input.limit) || 25), MAX_ROWS),
    groupBy: input.group_by,
  };
}

export async function runCrmQuery(client, plan, fit = clip) {
  const embed = plan.branch?.embed ? `,${branchEmbed(plan.branch.embed)}` : "";
  let select;
  let opts;
  if (plan.mode === "count") { select = `${plan.key || "id"}${embed}`; opts = { count: "exact", head: true }; }
  else if (plan.mode === "group_count") select = `${plan.groupBy}${embed}`;
  else select = `${plan.columns.join(",")}${embed}`;
  let q = client.from(plan.table).select(select, opts);
  for (const f of plan.filters) q = f.op === "in" ? q.in(f.col, f.val) : f.op === "is" ? q.is(f.col, null) : q[f.op](f.col, f.val);
  if (plan.branch) q = q.in(plan.branch.col, plan.branch.val);
  if (plan.mode === "rows") {
    if (plan.orderBy) q = q.order(plan.orderBy, { ascending: !plan.descending });
    q = q.limit(plan.limit);
  } else if (plan.mode === "group_count") q = q.limit(MAX_GROUP_SCAN);
  const { data, count, error } = await q;
  if (error) throw new Error(`CRM query failed: ${error.message}`);
  if (plan.mode === "count") return JSON.stringify({ table: plan.table, count });
  if (plan.mode === "group_count") {
    const groups = {};
    for (const r of data || []) { const k = String(r[plan.groupBy]); groups[k] = (groups[k] || 0) + 1; }
    return JSON.stringify({ table: plan.table, group_by: plan.groupBy, groups, scanned: data?.length || 0, complete: (data?.length || 0) < MAX_GROUP_SCAN });
  }
  const rows = (data || []).map((r) => { if (plan.branch?.embed) delete r[plan.branch.embed.relation]; return r; });
  return fit(JSON.stringify({ table: plan.table, rows, returned: rows.length }), 30000);
}

// ── Deterministic audits (public.ai_os_runner_audit) ─────────────────────────
// The agent's modules that have an audit procedure.
export function auditModules(agent) {
  return [...new Set((agent.access?.modules || []).filter((m) => AUDIT_MODULES[m] && moduleAllowed(agent, m)))];
}

export function crmAuditToolSchema(agent) {
  const modules = auditModules(agent);
  return {
    name: "crm_audit",
    description: `Run the read-only CRM audit procedure for one of your modules (${modules.map((m) => `${m}: ${AUDIT_MODULES[m]}`).join("; ")}). Your branch scope is applied automatically. Returns aggregate counts, amounts, branches and record ids (no customer contact data). Default window: the last 30 days, Asia/Kolkata.`,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        module: { type: "string", enum: modules },
        date_from: { type: "string", description: "YYYY-MM-DD, inclusive (optional)." },
        date_to: { type: "string", description: "YYYY-MM-DD, inclusive (optional)." },
      },
      required: ["module"],
    },
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Validated RPC arguments for one audit, with the agent's branch scope forced.
export function planCrmAudit(agent, input = {}) {
  const module = String(input.module || "");
  if (!AUDIT_MODULES[module]) throw new Error(`Unknown audit module "${module}".`);
  if (!moduleAllowed(agent, module)) throw new Error(`This agent has no read access to the ${module} module.`);
  for (const k of ["date_from", "date_to"]) {
    if (input[k] != null && (!DAY_RE.test(String(input[k])) || !isRealDate(String(input[k])))) throw new Error(`${k} must be a date (YYYY-MM-DD).`);
  }
  if (input.date_from && input.date_to && input.date_to < input.date_from) throw new Error("date_to is before date_from.");
  return { p_module: module, p_branches: branchScope(agent), p_from: input.date_from || null, p_to: input.date_to || null };
}

export async function runCrmAudit(client, args) {
  const { data, error } = await client.rpc("ai_os_runner_audit", args);
  if (error) throw new Error(`Audit failed: ${error.message}`);
  return data;
}
