// Workflow graph helpers shared by the Workflow Builder and the execution server.
// A workflow is an array of steps:
//   { key, name, agent_id, instruction, depends_on: [keys], requires_approval: bool }
// Step instructions may reference {{input.x}} and {{steps.<key>.output}}.

export const STEP_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

export function validateSteps(steps, agentIds = null) {
  const errors = [];
  if (!Array.isArray(steps) || steps.length === 0) return ["Add at least one step."];
  if (steps.length > 50) errors.push("A workflow can have at most 50 steps.");
  const keys = new Set();
  for (const [i, s] of steps.entries()) {
    const label = s?.name || s?.key || `Step ${i + 1}`;
    if (!STEP_KEY_PATTERN.test(s?.key || "")) errors.push(`${label}: key must be lowercase letters, digits or _.`);
    else if (keys.has(s.key)) errors.push(`${label}: duplicate key "${s.key}".`);
    keys.add(s?.key);
    if (!s?.agent_id) errors.push(`${label}: choose an agent.`);
    else if (agentIds && !agentIds.has(s.agent_id)) errors.push(`${label}: agent no longer exists or is archived.`);
    if (!String(s?.instruction || "").trim()) errors.push(`${label}: instruction is required.`);
  }
  for (const s of steps) {
    for (const dep of s?.depends_on || []) {
      if (!keys.has(dep)) errors.push(`${s.key}: depends on unknown step "${dep}".`);
      if (dep === s.key) errors.push(`${s.key}: cannot depend on itself.`);
    }
    for (const ref of referencedSteps(s?.instruction)) {
      if (!keys.has(ref)) errors.push(`${s.key}: instruction references unknown step "${ref}".`);
      else if (!dependsTransitively(steps, s.key, ref)) errors.push(`${s.key}: uses output of "${ref}" but does not depend on it.`);
    }
  }
  if (!errors.length && hasCycle(steps)) errors.push("Steps depend on each other in a loop.");
  return errors;
}

function referencedSteps(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(/\{\{\s*steps\.([a-z0-9_]+)\./g)) out.add(m[1]);
  return out;
}

function dependsTransitively(steps, from, target, seen = new Set()) {
  const step = steps.find((s) => s.key === from);
  for (const dep of step?.depends_on || []) {
    if (dep === target) return true;
    if (!seen.has(dep)) { seen.add(dep); if (dependsTransitively(steps, dep, target, seen)) return true; }
  }
  return false;
}

export function hasCycle(steps) {
  const state = new Map();
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const visit = (key) => {
    if (state.get(key) === 1) return true;
    if (state.get(key) === 2) return false;
    state.set(key, 1);
    for (const dep of byKey.get(key)?.depends_on || []) if (byKey.has(dep) && visit(dep)) return true;
    state.set(key, 2);
    return false;
  };
  return steps.some((s) => visit(s.key));
}

// Steps whose dependencies have all completed and that have not been started.
export function readySteps(steps, stepState = {}) {
  return steps.filter((s) => !stepState[s.key] && (s.depends_on || []).every((d) => stepState[d]?.status === "completed"));
}

export function runOutcome(steps, stepState = {}) {
  if (steps.some((s) => ["failed", "cancelled"].includes(stepState[s.key]?.status))) return "failed";
  if (steps.every((s) => stepState[s.key]?.status === "completed")) return "completed";
  return "running";
}

// Mustache-style rendering limited to dotted paths; unknown paths render as "".
export function renderTemplate(template, context, maxValueLength = 8000) {
  return String(template || "").replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, path) => {
    let v = context;
    for (const part of path.split(".")) {
      if (v == null || typeof v !== "object" || !Object.prototype.hasOwnProperty.call(v, part)) { v = undefined; break; }
      v = v[part];
    }
    if (v == null) return "";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return s.length > maxValueLength ? s.slice(0, maxValueLength) + "…" : s;
  });
}

// Whether an event (type + payload) matches a trigger config { events: [...], filter: { field: value } }.
export function eventMatches(triggerConfig, event) {
  const events = triggerConfig?.events || (triggerConfig?.event ? [triggerConfig.event] : []);
  if (!events.length) return false;
  const typeOk = events.some((e) => e === event.event_type || (e.endsWith(".*") && event.event_type.startsWith(e.slice(0, -1))));
  if (!typeOk) return false;
  for (const [field, expected] of Object.entries(triggerConfig?.filter || {})) {
    if (String(event.payload?.[field]) !== String(expected)) return false;
  }
  return true;
}
