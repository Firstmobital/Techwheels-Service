// Shared vocabulary for Techwheels AI OS (UI + agent server). Keep in sync with
// the CHECK constraints in the *_ai_os_platform_* migration.

// Row in public.modules whose view / modify / delete rights gate AI OS (public.ai_os_allowed).
export const MODULE_NAME = "ai_control_centre";

export const DEPARTMENTS = ["Management", "Sales", "Accounts", "Stock", "Service", "HR", "IT", "CRM", "Marketing", "Insurance"];

// provider → adapter key used by the execution server, plus model suggestions.
export const PROVIDERS = {
  "Claude Code": { adapter: "claude", models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"], defaultModel: "claude-opus-5-5" },
  Codex: { adapter: "openai", models: ["gpt-5", "gpt-5-mini", "gpt-5-codex"], defaultModel: "gpt-5" },
  // Models come from each OpenAI API account (read from OpenAI with its key).
  "OpenAI API": { adapter: "openai_api", models: [], defaultModel: "" },
  // Our own servers (Ollama, vLLM…). Models are the ones installed on each server.
  "Self-Hosted AI / Ollama": { adapter: "self_hosted", models: [], defaultModel: "" },
  Gemini: { adapter: "gemini", models: ["gemini-2.5-pro", "gemini-2.5-flash"], defaultModel: "gemini-2.5-pro" },
  Cursor: { adapter: "engine", models: [], defaultModel: "" },
  "GitHub Copilot": { adapter: "cli", models: [], defaultModel: "" },
  OpenCode: { adapter: "cli", models: [], defaultModel: "" },
  "CRM Native": { adapter: "crm_native", models: ["knowledge-digest"], defaultModel: "knowledge-digest" },
  Custom: { adapter: "engine", models: [], defaultModel: "" },
};
export const PROVIDER_NAMES = Object.keys(PROVIDERS);
// Providers whose official CLI runs on an AI OS agent host (signed-in accounts).
export const AGENT_HOST_PROVIDERS = ["Claude Code", "Codex", "Gemini", "Cursor", "GitHub Copilot", "OpenCode"];

export const ENVIRONMENTS = {
  techwheels_runner: "Techwheels agent server",
  switch: "Switch execution engine",
  self_hosted: "Self-hosted AI (Oracle runner, private servers)",
  crm_native: "CRM native (in database)",
  agent_host: "AI OS agent host (signed-in CLI)",
};

export const SELF_HOSTED = "Self-Hosted AI / Ollama";
export const EXECUTION_POLICIES = {
  local_only: "Local only: wait for the server, never use a cloud model",
  cloud_fallback: "Cloud fallback: use a paid cloud model when the server is off",
};

export const EXECUTION_MODES = {
  manual: "Manual — only when asked",
  scheduled: "Scheduled — via Schedules",
  event: "Event-triggered",
  continuous: "Continuous — standing duty on an interval",
};

// Operations an agent may be granted. Approval can be required per operation.
export const OPERATIONS = {
  read: "Read CRM data in its scope",
  delegate: "Delegate tasks to other agents",
  message: "Message other agents",
  memory_write: "Write to its own memory",
  external_send: "Send email / chat messages outside the CRM",
  crm_write: "Change CRM records",
  github_write: "Open issues / pull requests",
  browse: "Read public web pages",
  browser_act: "Use its own signed-in browser (allowed sites only)",
  db_write: "Write back to its scoped data queue",
};
export const DEFAULT_APPROVAL_REQUIRED = ["external_send", "crm_write", "github_write", "db_write"];

// CRM modules an agent can be granted read access to. The agent server maps
// these to tables and column allow-lists (agent-server/src/tools/crmCatalog.js).
// CRM modules an agent may read. Keep in sync with CRM_CATALOG in
// agent-server/src/tools/crmCatalog.js and AUDIT_MODULES in ./crmActions.js.
export const CRM_MODULES = {
  job_cards: "Job cards & reception",
  service_bookings: "Service bookings & follow-ups",
  bodyshop: "Bodyshop repairs & settlements",
  parts: "Parts stock, orders & requests",
  complaints: "Customer complaints",
  insurance_renewal: "Insurance renewal calling",
  telecalling: "Service reminder telecalling",
  feedback: "Post-service feedback",
  accounts: "Accounts: invoices & credit",
  drivers: "Pickup & drop trips",
  staff_tasks: "Staff tasks",
};

// Imported job-card sheets split Sitapura by portal, so a branch granted to an
// agent also covers these spellings of the same branch.
export const BRANCH_ALIASES = { Sitapura: ["Sitapura EV", "Sitapura PV"] };

export const CONNECTOR_KINDS = {
  crm: { label: "Techwheels CRM", tool: true },
  gmail: { label: "Gmail / email", tool: true },
  github: { label: "GitHub", tool: true },
  browser: { label: "Web browser", tool: true },
  mcp: { label: "MCP server", tool: true },
  webhook: { label: "Custom webhook tool", tool: true },
  slack: { label: "Slack", channel: true },
  teams: { label: "Microsoft Teams", channel: true },
  telegram: { label: "Telegram", channel: true },
  whatsapp: { label: "WhatsApp (signed webhook)", channel: true },
  switch: { label: "Switch engine", engine: true },
};

// Approvals an administrator can make mandatory for every agent
// (ai_os_settings.mandatory_approvals; changed only with the 'approve' right).
export const MANDATORY_APPROVAL_OPTIONS = {
  external_send: "Send email / chat messages outside the CRM",
  crm_write: "Change CRM records",
  github_write: "Open issues / pull requests",
  db_write: "Write back to scoped data queues",
  delete: "Delete records",
  payment: "Payments",
};

export const DEFAULT_GUARDRAILS = { enabled: true, block_contact_details: true, block_price_commitments: true, max_chars: 4000 };

// Agent columns a user with create/edit may write directly…
export const AGENT_BASIC_FIELDS = ["name", "department", "provider", "instructions", "role", "model", "execution_mode", "trigger_config", "timeout_seconds", "max_turns"];
// …and the security columns that change only through ai_os_configure_agent ('approve' right).
export const AGENT_SECURITY_FIELDS = ["approval_required", "access", "tools", "can_delegate_to", "can_message", "execution_environment", "engine_config", "monthly_budget_usd"];

// What the database gives a new agent when no approver has configured it.
export function safeAgentSecurity(mandatory = DEFAULT_APPROVAL_REQUIRED) {
  return {
    approval_required: [...new Set(mandatory)].sort(),
    access: { branches: [], modules: [], operations: ["read"], include_contact_details: false },
    tools: [],
    can_delegate_to: [],
    can_message: [],
    execution_environment: "techwheels_runner",
    engine_config: {},
    monthly_budget_usd: 25,
  };
}

// "a, b,, c " -> ["a", "b", "c"]
export function parseCsvList(text) {
  return String(text ?? "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
}

export const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

// Lower-case host of an https URL, or null.
export function httpsHost(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && u.hostname ? u.hostname.toLowerCase() : null;
  } catch { return null; }
}

// Parses the allowed-engine-hosts text box. Returns { hosts, errors }.
export function parseHostList(text) {
  const hosts = [...new Set(parseCsvList(String(text ?? "").replace(/\s+/g, ",")).map((h) => h.toLowerCase()))].sort();
  const errors = hosts.filter((h) => !HOSTNAME_PATTERN.test(h) || h.length > 253).map((h) => `"${h}" is not a host name (no https://, paths or ports).`);
  if (hosts.length > 50) errors.push("At most 50 engine hosts.");
  return { hosts, errors };
}

export function validateGuardrails(g) {
  const errors = [];
  for (const k of ["enabled", "block_contact_details", "block_price_commitments"]) if (typeof g?.[k] !== "boolean") errors.push(`Guardrail ${k} must be on or off.`);
  const n = Number(g?.max_chars);
  if (!Number.isInteger(n) || n < 100 || n > 20000) errors.push("Maximum reply length must be 100–20000 characters.");
  return errors;
}

function canon(v) {
  if (Array.isArray(v)) return JSON.stringify([...v].map(String).sort());
  if (v && typeof v === "object") return JSON.stringify(Object.keys(v).sort().map((k) => [k, Array.isArray(v[k]) ? [...v[k]].map(String).sort() : v[k]]));
  return JSON.stringify(v ?? null);
}

// The ai_os_configure_agent payload for a draft: every security field for a new
// agent, otherwise only the fields that changed. Mandatory approvals are always kept.
export function agentSecurityPatch(draft, original, mandatory = []) {
  const next = {
    approval_required: [...new Set([...(draft.approval_required || []), ...mandatory])].sort(),
    access: { ...(draft.access || {}) },
    tools: [...(draft.tools || [])],
    can_delegate_to: [...(draft.can_delegate_to || [])],
    can_message: [...(draft.can_message || [])],
    execution_environment: draft.execution_environment,
    engine_config: Object.fromEntries(Object.entries(draft.engine_config || {}).filter(([, v]) => v !== "" && v != null)),
    monthly_budget_usd: Number(draft.monthly_budget_usd),
  };
  if (!original) return next;
  const patch = {};
  for (const k of AGENT_SECURITY_FIELDS) {
    const before = k === "monthly_budget_usd" ? Number(original[k]) : original[k];
    if (canon(next[k]) !== canon(before)) patch[k] = next[k];
  }
  return patch;
}

export const TASK_STATUSES = ["queued", "running", "awaiting_approval", "waiting", "completed", "failed", "cancelled"];
export const OPEN_TASK_STATUSES = ["queued", "running", "awaiting_approval", "waiting"];

export const SECRET_ENV_PATTERN = /^AI_OS_SECRET_[A-Z0-9_]{1,60}$/;
export const CONNECTOR_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

export function emptyAgent(department = "Service") {
  return {
    name: "",
    department,
    role: "",
    instructions: "",
    provider: "Claude Code",
    model: PROVIDERS["Claude Code"].defaultModel,
    execution_environment: "techwheels_runner",
    engine_config: {},
    tools: ["crm"],
    access: { branches: [], modules: [], operations: ["read"] },
    execution_mode: "manual",
    trigger_config: {},
    can_message: [],
    can_delegate_to: [],
    approval_required: [...DEFAULT_APPROVAL_REQUIRED],
    monthly_budget_usd: 25,
    timeout_seconds: 300,
    max_turns: 12,
  };
}

// Validates an agent draft before it is saved. Returns a list of messages.
export function validateAgent(draft, opts = {}) {
  return [...validateAgentBasics(draft), ...validateAgentSecurity(draft, opts)];
}

// Fields any user with create/edit may change.
export function validateAgentBasics(draft) {
  const errors = [];
  if (!draft?.name?.trim()) errors.push("Name is required.");
  if ((draft?.name || "").length > 100) errors.push("Name must be 100 characters or fewer.");
  if (!draft?.instructions?.trim()) errors.push("Role instructions are required.");
  if (!DEPARTMENTS.includes(draft?.department)) errors.push("Choose a department.");
  if (!PROVIDER_NAMES.includes(draft?.provider)) errors.push("Choose an AI provider.");
  if (!EXECUTION_MODES[draft?.execution_mode]) errors.push("Choose an execution mode.");
  const limited = draft?.provider !== SELF_HOSTED; // our own servers have no turn or time limit
  const timeout = Number(draft?.timeout_seconds);
  if (limited && (!Number.isInteger(timeout) || timeout < 10 || timeout > 3600)) errors.push("Timeout must be 10–3600 seconds.");
  const turns = Number(draft?.max_turns);
  if (limited && (!Number.isInteger(turns) || turns < 1 || turns > 50)) errors.push("Max turns must be 1–50.");
  if (draft?.execution_mode === "continuous") {
    const every = Number(draft?.trigger_config?.interval_minutes);
    if (!Number.isInteger(every) || every < 5) errors.push("Continuous agents need an interval of at least 5 minutes.");
    if (!draft?.trigger_config?.instruction?.trim()) errors.push("Continuous agents need a standing instruction.");
  }
  if (draft?.execution_mode === "event" && !(draft?.trigger_config?.events || []).length) errors.push("Event-triggered agents need at least one event type.");
  return errors;
}

// Security fields (approve right). allowedEngineHosts: ai_os_settings.allowed_engine_hosts, when known.
export function validateAgentSecurity(draft, { allowedEngineHosts } = {}) {
  const errors = [];
  if (!ENVIRONMENTS[draft?.execution_environment]) errors.push("Choose an execution environment.");
  const ops = draft?.access?.operations || [];
  for (const op of ops) if (!OPERATIONS[op]) errors.push(`Unknown operation: ${op}`);
  for (const m of draft?.access?.modules || []) if (!CRM_MODULES[m]) errors.push(`Unknown CRM module: ${m}`);
  if ((draft?.can_delegate_to || []).length && !ops.includes("delegate")) errors.push("Grant the 'delegate' operation to allow delegation.");
  if ((draft?.can_message || []).length && !ops.includes("message")) errors.push("Grant the 'message' operation to allow agent messaging.");
  const budget = Number(draft?.monthly_budget_usd);
  if (!Number.isFinite(budget) || budget < 0 || budget > 100000) errors.push("Monthly budget must be between 0 and 100000 USD.");
  if (draft?.execution_environment === "agent_host") {
    const cliOk = AGENT_HOST_PROVIDERS.includes(draft?.provider);
    const ollamaOk = draft?.provider === SELF_HOSTED;
    if (!cliOk && !ollamaOk) errors.push(`${draft?.provider || "This provider"} cannot run on the AI OS agent host. Choose a signed-in CLI provider or ${SELF_HOSTED}.`);
  } else if (
    ["Claude Code", "Codex", "Gemini", "GitHub Copilot", "OpenCode"].includes(draft?.provider)
    && !["agent_host", "switch"].includes(draft?.execution_environment)
  ) {
    errors.push(`${draft.provider} runs only on the AI OS agent host environment.`);
  } else if (draft?.execution_environment === "self_hosted" && draft?.provider !== SELF_HOSTED) {
    errors.push(`Only ${SELF_HOSTED} uses the self-hosted runner environment.`);
  } else if ((draft?.execution_environment === "switch" || PROVIDERS[draft?.provider]?.adapter === "engine") && draft?.provider !== "CRM Native") {
    // External engines need an endpoint unless they run inside the Switch environment, whose URL is server-configured.
    if (draft?.execution_environment !== "switch" && !draft?.engine_config?.endpoint_url) errors.push("Cursor / Custom agents need an engine endpoint URL (or run them in the Switch environment).");
  }
  const local = draft?.provider === SELF_HOSTED;
  if (local && draft?.execution_environment !== "self_hosted" && draft?.execution_environment !== "agent_host") {
    errors.push(`${SELF_HOSTED} runs on the self-hosted runner or the AI OS agent host (for browser employees).`);
  }
  if (local) {
    const ec = draft.engine_config || {};
    if (ec.execution_policy && !EXECUTION_POLICIES[ec.execution_policy]) errors.push("Choose local only or cloud fallback.");
    if (ec.execution_policy === "cloud_fallback" && !(ec.fallback_account_id && ec.fallback_model)) errors.push("Cloud fallback needs an OpenAI API account and a model.");
    if (ec.response_schema != null && (typeof ec.response_schema !== "object" || Array.isArray(ec.response_schema))) errors.push("The answer format must be a JSON Schema object.");
  }
  if (draft?.engine_config?.endpoint_url) {
    const host = httpsHost(draft.engine_config.endpoint_url);
    if (!host) errors.push("Engine endpoint must use https://");
    else if (Array.isArray(allowedEngineHosts) && !allowedEngineHosts.includes(host)) errors.push(`Engine host ${host} is not in the allowed engine hosts (Settings → Security).`);
  }
  if (draft?.engine_config?.secret_env && !SECRET_ENV_PATTERN.test(draft.engine_config.secret_env)) errors.push("Engine secret variable must look like AI_OS_SECRET_NAME.");
  return errors;
}
