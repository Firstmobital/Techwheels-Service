// CRM actions an AI employee may PROPOSE (public.ai_os_crm_actions). The agent
// server validates a proposal before asking a human; the Approvals page checks
// it again and runs the RPC as the signed-in approver. Shared by both.

// Modules with a deterministic audit procedure (public.ai_os_runner_audit).
// None yet in the service CRM: add a module here and a branch in the SQL router.
export const AUDIT_MODULES = {};

export const CRM_ACTION_TOOL = "crm_action";
export const PROPOSE_TOOL = "propose_crm_action";

const FORMATS = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  "date-time": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/,
  time: /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/,
};

// True for a calendar date that exists (rejects 2026-02-30, which Date.parse rolls over).
export function isRealDate(value) {
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function typeMatches(actual, expected) {
  return actual === expected || (expected === "number" && actual === "integer");
}

// Validates a value against the JSON-Schema subset used by ai_os_crm_actions.args_schema
// (type incl. type lists, enum, format, min/maxLength, pattern, minimum/maximum,
// items, min/maxItems, properties, required, additionalProperties: false).
// Returns a list of error messages (empty when valid).
export function validateArgs(schema, value, path = "args") {
  const errors = [];
  if (!schema || typeof schema !== "object") return [`${path}: no schema`];
  const actual = typeOf(value);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(actual, t))) return [`${path} must be ${types.join(" or ")}`];
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) errors.push(`${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (actual === "string") {
    if (schema.format && FORMATS[schema.format] && !FORMATS[schema.format].test(value)) errors.push(`${path} must be a ${schema.format}`);
    if (schema.format === "date" && FORMATS.date.test(value) && !isRealDate(value)) errors.push(`${path} is not a real date`);
    if (schema.minLength != null && value.trim().length < schema.minLength) errors.push(`${path} is too short`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path} must be at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path} has an invalid format`);
  }
  if (actual === "integer" || actual === "number") {
    if (!Number.isFinite(value)) errors.push(`${path} must be finite`);
    if (schema.minimum != null && value < schema.minimum) errors.push(`${path} must be at least ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${path} must be at most ${schema.maximum}`);
  }
  if (actual === "array") {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${path} needs at least ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path} allows at most ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validateArgs(schema.items, v, `${path}[${i}]`)));
  }
  if (actual === "object") {
    const props = schema.properties || {};
    // Own properties only: "__proto__" or "constructor" must not match Object.prototype.
    for (const k of schema.required || []) if (!Object.hasOwn(value, k)) errors.push(`${path}.${k} is required`);
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) errors.push(...validateArgs(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k} is not an allowed argument`);
    }
  }
  return errors;
}

// Checks a proposal against the allow-list rows and the agent's modules.
// Returns { action } or { error }.
export function checkCrmAction(actions, modules, rpc, args) {
  const action = (actions || []).find((a) => a.rpc === rpc);
  if (!action || action.enabled === false) return { error: `"${rpc}" is not an allow-listed CRM action.` };
  if (!action.args_schema || typeof action.args_schema !== "object" || action.args_schema.additionalProperties !== false) {
    return { error: `"${rpc}" has no closed argument schema, so it cannot be proposed or run.` };
  }
  if (!(modules || []).includes(action.module)) return { error: `"${rpc}" belongs to the ${action.module} module, which is not granted.` };
  if (!args || typeof args !== "object" || Array.isArray(args)) return { error: "args must be an object of named RPC arguments." };
  const errors = validateArgs(action.args_schema, args);
  if (errors.length) return { error: `Invalid arguments for ${rpc}: ${errors.slice(0, 8).join("; ")}.` };
  return { action };
}

// Approval rows created by propose_crm_action.
export function isCrmActionApproval(approval) {
  return approval?.kind === "tool_call" && approval?.payload?.tool === CRM_ACTION_TOOL && typeof approval?.payload?.rpc === "string";
}

// A short, PII-free summary of an RPC result for the approval note.
export function summarizeRpcResult(data, max = 300) {
  if (data === null || data === undefined) return "completed";
  if (typeof data !== "object") return String(data).slice(0, max);
  if (Array.isArray(data)) return `returned ${data.length} row${data.length === 1 ? "" : "s"}`;
  const keys = Object.keys(data);
  const flags = keys.filter((k) => ["ok", "success", "status", "eligible", "updated", "count"].includes(k)).map((k) => `${k}: ${JSON.stringify(data[k])}`);
  return (flags.length ? flags.join(", ") : `returned {${keys.slice(0, 8).join(", ")}}`).slice(0, max);
}

// What a resumed agent is told about the approved action.
export function crmActionOutcome(approval) {
  const result = approval?.payload?.result;
  const note = approval?.decision_note;
  if (result !== undefined) return `Approved and run by a human. Recorded result: ${JSON.stringify(result).slice(0, 4000)}${note ? `\nApprover note: ${note}` : ""}`;
  return `Approved by a human${note ? `: ${note}` : ""}. The approver runs the action from the Approvals page; no detailed result was recorded.`;
}

// "Approve & run" from the Approvals page. Order matters:
//   1. re-check the proposal against the current allow-list row (enabled, schema);
//   2. run the RPC as the signed-in approver — on failure nothing is approved;
//   3. approve with a note carrying the result summary (the agent may resume
//      straight away, so the note is what it is guaranteed to see);
//   4. record the PII-free result on the approval (ai_os_record_action_result).
// Dependencies are injected so the flow is testable without Supabase.
// Returns { summary, recorded } or throws with a message for the approver.
// An approval this close to expiry is not run: ai_os_decide_approval records an
// expired request as expired (without an error), so the RPC would have run with
// no approval on record. The margin also absorbs browser clock skew.
export const RUN_EXPIRY_MARGIN_MS = 10 * 60_000;

export async function approveAndRunCrmAction({ approval, action, note, callRpc, decide, recordResult, reload, now = Date.now() }) {
  if (!isCrmActionApproval(approval)) throw new Error("This approval is not a CRM action.");
  if (approval.status !== "pending") throw new Error("This approval has already been decided.");
  if (approval.expires_at && new Date(approval.expires_at).getTime() - RUN_EXPIRY_MARGIN_MS < now) {
    throw new Error("This approval has expired or expires within 10 minutes, so it cannot be run. Reject it; the agent can propose it again.");
  }
  const { rpc, args } = approval.payload;
  if (!action || action.rpc !== rpc) throw new Error(`"${rpc}" is not in the CRM action allow-list.`);
  const verdict = checkCrmAction([action], [action.module], rpc, args);
  if (verdict.error) throw new Error(verdict.error);

  let data;
  try {
    data = await callRpc(rpc, args);
  } catch (err) {
    throw new Error(`${rpc} failed, so nothing was approved: ${err.message || err}`);
  }
  const summary = summarizeRpcResult(data);
  const extra = String(note || "").trim();
  const decisionNote = `Ran ${rpc}: ${summary}${extra ? ` — ${extra}` : ""}`.slice(0, 2000);
  try {
    await decide(decisionNote);
    if (reload) {
      // ai_os_decide_approval returns normally for an expired request; make sure it is recorded as approved.
      const after = await reload();
      if (after?.status !== "approved") throw new Error(`the approval is now ${after?.status || "missing"}`);
    }
  } catch (err) {
    throw new Error(`${rpc} RAN (${summary}) but the approval could not be recorded: ${err.message || err}. Do not run it again; tell the agent's owner what was done.`);
  }
  try {
    await recordResult({ ok: true, rpc, summary });
    return { summary, recorded: true };
  } catch {
    // The approval (and its note) is already saved; the detailed result is optional.
    return { summary, recorded: false };
  }
}
