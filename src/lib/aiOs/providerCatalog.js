// AI provider runtimes AI OS can sign in to, and how. Shared by the CRM UI
// and the agent host. Keep in sync with the CHECK constraints in
// supabase/migrations/20261220090000_ai_os_provider_accounts.sql and
// 20261231100000_ai_os_openai_api_provider.sql.
//
// Two kinds of place run agents:
//   agent_host — a machine running the AI OS agent host with the official
//                agent CLIs installed. Signed-in accounts live there, one
//                isolated home per account, and turns run the real CLI.
//   edge       — the serverless runner. No CLI: API keys only, used through
//                the provider's model API.

export const SIGN_IN_TIMEOUT_MINUTES = 10;

// Auth methods. `browser`: the CLI's own account sign-in, run on the host and
// finished by the person in their browser. The rest are pasted, sealed in
// the browser to the host's key.
export const AUTH_METHODS = {
  browser: { label: "Sign in with account", pasted: false },
  api_key: { label: "API key", pasted: true },
  setup_token: { label: "Long-lived sign-in token", pasted: true },
  auth_json: { label: "Sign-in file (auth.json)", pasted: true },
  github_token: { label: "GitHub token", pasted: true },
};

export const RUNTIMES = {
  claude_code: {
    label: "Claude Code",
    crmProvider: "Claude Code",
    cli: "claude",
    vendor: "Anthropic",
    account: "Claude account (Pro, Max, Team or Enterprise) or Anthropic Console",
    methods: {
      browser: {
        hint: "Opens Claude's sign-in page. After you approve, Claude shows a code: paste it back here.",
      },
      setup_token: {
        hint: "From `claude setup-token` on any computer where you are signed in to Claude.",
        placeholder: "sk-ant-oat01-…", pattern: "^sk-ant-oat\\d{2}-[A-Za-z0-9_-]{20,}$",
      },
      api_key: { hint: "An Anthropic Console API key, billed per use.", placeholder: "sk-ant-api03-…", pattern: "^sk-ant-[A-Za-z0-9_-]{20,}$" },
    },
    edge: ["api_key"],
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
  },
  codex: {
    label: "Codex",
    crmProvider: "Codex",
    cli: "codex",
    vendor: "OpenAI",
    account: "ChatGPT account (Plus, Pro, Business, Edu or Enterprise)",
    methods: {
      browser: { hint: "Opens OpenAI's device sign-in page. Type the code shown here, then approve." },
      auth_json: { hint: "The contents of ~/.codex/auth.json from a computer signed in to Codex with ChatGPT.", placeholder: "{\"tokens\": {…}}", json: true },
      api_key: { hint: "An OpenAI Platform API key, billed per use.", placeholder: "sk-…", pattern: "^sk-[A-Za-z0-9_-]{20,}$" },
    },
    edge: ["api_key"],
    models: ["gpt-5", "gpt-5-codex", "gpt-5-mini"],
  },
  gemini: {
    label: "Gemini CLI",
    crmProvider: "Gemini",
    cli: "gemini",
    vendor: "Google",
    account: "Google account (Gemini Code Assist, or Google AI Pro / Ultra)",
    methods: {
      browser: { hint: "Opens Google's sign-in page. After you approve, Google shows an authorization code: paste it back here." },
      api_key: { hint: "A Gemini API key from Google AI Studio.", placeholder: "AIza…", pattern: "^[A-Za-z0-9_-]{30,}$" },
    },
    edge: ["api_key"],
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  cursor: {
    label: "Cursor",
    crmProvider: "Cursor",
    cli: "cursor-agent",
    vendor: "Cursor",
    account: "Cursor account",
    methods: {
      browser: { hint: "Opens Cursor's sign-in page. The host notices when you have approved it." },
      api_key: { hint: "A Cursor API key (Cursor dashboard → Integrations).", placeholder: "key_…", pattern: "^[A-Za-z0-9_-]{20,}$" },
    },
    edge: [],
    models: [],
  },
  copilot: {
    label: "GitHub Copilot",
    crmProvider: "GitHub Copilot",
    cli: "copilot",
    vendor: "GitHub",
    account: "GitHub account with a Copilot plan",
    methods: {
      browser: { hint: "Opens GitHub's device page. Type the code shown here, then approve." },
      github_token: {
        hint: "A fine-grained personal access token with the \"Copilot Requests\" permission. Classic ghp_ tokens are not accepted.",
        placeholder: "github_pat_…", pattern: "^(github_pat_|gho_|ghu_)[A-Za-z0-9_]{20,}$",
      },
    },
    edge: [],
    models: [],
  },
  opencode: {
    label: "OpenCode",
    crmProvider: "OpenCode",
    cli: "opencode",
    vendor: "OpenCode",
    account: "ChatGPT account through OpenCode, or a model provider key",
    methods: {
      browser: { hint: "Signs OpenCode in with ChatGPT: opens OpenAI's device page. Type the code shown here, then approve." },
      api_key: { hint: "An OpenCode Zen API key.", placeholder: "sk-…", pattern: "^[A-Za-z0-9_-]{20,}$" },
      auth_json: { hint: "The contents of ~/.local/share/opencode/auth.json from a computer where OpenCode is signed in.", placeholder: "{\"openai\": {…}}", json: true },
    },
    edge: [],
    models: [],
  },
  openai_api: {
    label: "OpenAI API",
    crmProvider: "OpenAI API",
    cli: null,
    vendor: "OpenAI",
    account: "OpenAI Platform API key, billed per use (separate from Codex sign-ins)",
    methods: {
      api_key: { hint: "An OpenAI Platform API key (platform.openai.com → API keys), billed to that key's organization or project.", placeholder: "sk-…", pattern: "^sk-[A-Za-z0-9_-]{20,}$" },
    },
    edge: ["api_key"],
    agentHost: false,
    // Each account lists the models its own key can use (read from OpenAI).
    models: [],
  },
  // Servers are added with their own form (InferenceServers.jsx), not here.
  self_hosted: {
    label: "Self-Hosted AI / Ollama",
    crmProvider: "Self-Hosted AI / Ollama",
    cli: null,
    vendor: "Techwheels",
    account: "Our own inference servers (Ollama, vLLM and compatible). No charge per token.",
    methods: { api_key: { hint: "The server's own key, if it has one.", placeholder: "" } },
    edge: [],
    agentHost: false,
    models: [],
  },
};
export const RUNTIME_IDS = Object.keys(RUNTIMES);
// Providers whose accounts are added with "Add account".
export const ACCOUNT_RUNTIME_IDS = RUNTIME_IDS.filter((id) => id !== "self_hosted");

export const ACCOUNT_STATUS = {
  pending: { label: "Not connected yet", tone: "idle" },
  signing_in: { label: "Signing in…", tone: "busy" },
  signed_in: { label: "Signed in", tone: "ok" },
  unconfirmed: { label: "Sign-in not confirmed", tone: "warn" },
  needs_sign_in: { label: "Not signed in", tone: "warn" },
  expired: { label: "Sign-in expired", tone: "warn" },
  failed: { label: "Check failed", tone: "down" },
  signed_out: { label: "Signed out", tone: "idle" },
};

export const OP_KINDS = ["sign_in", "apply", "check", "test", "logout"];
export const OP_OPEN = ["pending", "running", "awaiting_user"];

/** A host is online when it says so and has reported in the last 3 minutes. */
export function hostOnline(host, now = Date.now()) {
  return host?.status === "online" && now - new Date(host.last_seen_at).getTime() < 3 * 60 * 1000;
}

/** Methods a runtime offers on a given kind of host. */
export function methodsFor(runtimeId, hostKind) {
  const rt = RUNTIMES[runtimeId];
  if (!rt) return [];
  if (hostKind === "edge") return rt.edge;
  if (hostKind === "inference") return [];
  if (rt.agentHost === false) return [];
  return Object.keys(rt.methods);
}

/** Validate a pasted credential before it is sealed. Returns an error message or null. */
export function credentialProblem(runtimeId, method, value) {
  const spec = RUNTIMES[runtimeId]?.methods?.[method];
  if (!spec || !AUTH_METHODS[method]?.pasted) return "That sign-in method is not available for this provider.";
  const v = String(value ?? "").trim();
  if (!v) return "Paste the credential first.";
  if (v.length > 16000) return "That is too long to be a credential.";
  if (spec.json) {
    try { const o = JSON.parse(v); if (!o || typeof o !== "object" || Array.isArray(o)) return "That is not a JSON object."; } catch { return "That is not valid JSON."; }
    return null;
  }
  if (/\s/.test(v)) return "A credential has no spaces or line breaks.";
  if (method === "github_token" && /^ghp_/.test(v)) return "Classic ghp_ tokens are not accepted by Copilot. Use a fine-grained token.";
  if (spec.pattern && !new RegExp(spec.pattern).test(v)) return `That does not look like a ${RUNTIMES[runtimeId].label} ${AUTH_METHODS[method].label.toLowerCase()}.`;
  return null;
}

/** The provider name agents use (ai_control_agent_registry.provider) → runtime id. */
export function runtimeForProvider(provider) {
  return RUNTIME_IDS.find((id) => RUNTIMES[id].crmProvider === provider) || null;
}
