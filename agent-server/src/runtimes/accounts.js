// Running agents on AI OS provider accounts.
//
//  • cliAdapter: on an agent host, one turn is one run of the account's real
//    CLI (Claude Code, Codex, Gemini CLI, Cursor, Copilot, OpenCode). The CLI
//    uses its own tools inside the agent's workspace; AI OS's CRM tools are
//    not offered to it.
//  • edge accounts: on the serverless runner, an API-key account is opened
//    with the runner's Vault-held key and used through the provider's model
//    API (the only thing a serverless host can run).
//
// Nothing here reads the CRM's own AI keys.
import { RUNTIMES, runtimeForProvider } from "../../../src/lib/aiOs/providerCatalog.js";
import { generateHostKey, keyId, open } from "../../../src/lib/aiOs/seal.js";
import { ProviderError } from "../adapters/transcript.js";
import { createClaudeAdapter } from "../adapters/claude.js";
import { createOpenAIAdapter, textModels } from "../adapters/openai.js";
import { createGeminiAdapter } from "../adapters/gemini.js";
import { isStepLimitError } from "../stepLimit.js";
import { isProviderLimitError } from "../providerLimit.js";

const MAX_PROMPT_CHARS = 90_000; // a single CLI argument stays well under the kernel's 128 KiB limit
// The CLI's own tool-loop limit; the agent registry allows 1–50 turns.
export const MAX_CLI_TURNS = 50;
const UNUSABLE = { needs_sign_in: "is not signed in", expired: "sign-in has expired", signed_out: "is signed out", pending: "is not connected yet", signing_in: "is still signing in", failed: "failed its last check" };

const NEWEST_RESULT_CHARS = 16_000;
const OLD_RESULT_CHARS = 1_000;

/**
 * The conversation so far, as one prompt for a CLI that starts fresh each turn. Everything the employee was told stays;
 * tool results are given in full from the newest back, as far as there is room, so finished look-ups are not repeated.
 */
export function transcriptPrompt(transcript) {
  const parts = [];
  const results = []; // [index in parts, name, text]
  for (const e of transcript || []) {
    if (e.role === "user") parts.push(`[User]\n${e.text}`);
    else if (e.role === "assistant") {
      if (e.text) parts.push(`[You, earlier]\n${e.text}`);
      for (const c of e.tool_calls || []) parts.push(`[You called ${c.name}]\n${JSON.stringify(c.input ?? {}).slice(0, 2000)}`);
    }
    else if (e.role === "tool") for (const r of e.results || []) { results.push([parts.length, r.name, String(r.content)]); parts.push(""); }
  }
  let room = MAX_PROMPT_CHARS - parts.reduce((n, p) => n + p.length + 2, 0) - results.length * (OLD_RESULT_CHARS + 60);
  for (const [i, name, text] of results.reverse()) {
    const size = Math.min(text.length, Math.max(OLD_RESULT_CHARS, Math.min(NEWEST_RESULT_CHARS, OLD_RESULT_CHARS + Math.max(0, room))));
    room -= Math.max(0, size - OLD_RESULT_CHARS);
    parts[i] = `[Result of ${name}]\n${text.slice(0, size)}${size < text.length ? "\n…(shortened)" : ""}`;
  }
  let out = parts.join("\n\n");
  if (out.length > MAX_PROMPT_CHARS) {
    // Too long even so: the task itself always stays, the oldest steps go.
    const first = (parts[0] || "").slice(0, 30_000);
    out = `${first}\n\n[Earlier steps omitted]\n…${out.slice(-(MAX_PROMPT_CHARS - first.length))}`;
  }
  const last = (transcript || []).at(-1);
  return parts.length > 1 || last?.role !== "user" ? `${out}\n\nReply to the latest message above.` : String(last.text);
}

function accountProblem(account, hostId) {
  if (!account) return "Its AI provider account was removed. Choose another in AI Providers.";
  if (account.host_id !== hostId) return "Its AI provider account is on a different host.";
  if (UNUSABLE[account.status]) return `AI provider account "${account.label}" ${UNUSABLE[account.status]}. Fix it in AI OS → AI Providers.`;
  return null;
}

/** Adapter that runs turns on the agent's signed-in CLI account (agent host only). */
export function createCliAdapter({ host, store }) {
  return {
    name: "cli",
    // The CLI runs its own tool loop: the harness passes `liveTools` (the
    // agent's tool definitions) and `callTool`, served to the CLI over MCP.
    liveTools: true,
    async complete({ agent, system, transcript, signal, tools, callTool, maxTurns, session }) {
      // The agent's chosen account, or this host's default account for its provider.
      const runtime = runtimeForProvider(agent.provider);
      const account = agent.provider_account_id ? await store.getAccount(agent.provider_account_id)
        : runtime ? await store.defaultAccount(runtime, host.hostId) : null;
      let problem = agent.provider_account_id || account ? accountProblem(account, host.hostId)
        : `No ${runtime ? RUNTIMES[runtime].label : agent.provider} account is set up on this agent host. Add one in AI OS → AI Providers.`;
      if (!problem && RUNTIMES[account.runtime].crmProvider !== agent.provider) {
        problem = `The agent's provider is ${agent.provider}, but its account "${account.label}" is a ${RUNTIMES[account.runtime].label} account. Choose a matching account.`;
      }
      if (problem) throw new ProviderError(problem);
      // Go on in the CLI's own chat when it still is the same account: only what is new is sent.
      const fresh = session?.id && session.account === account.id && session.upto < transcript.length ? transcript.slice(session.upto) : null;
      const turn = (extra) => host.runTurn(account, {
        system, model: agent.model || undefined,
        mode: agent.engine_config?.cli_mode === "workspace" ? "workspace" : "chat",
        maxTurns: maxTurns || Math.min(MAX_CLI_TURNS, agent.max_turns || 8), agentId: agent.id, signal,
        timeoutMs: Math.max(30_000, (agent.timeout_seconds || 300) * 1000),
        tools: callTool ? tools : undefined, callTool, ...extra,
      });
      let r;
      try {
        if (fresh) {
          // A chat the CLI no longer has is no reason to fail: start fresh with the whole conversation.
          r = await turn({ prompt: transcriptPrompt(fresh), resume: session.id }).catch((err) => {
            if (signal?.aborted || err.mcpCalls || err.signedOut || isProviderLimitError(err.message)) throw err;
            return null;
          });
        }
        if (!r) r = await turn({ prompt: transcriptPrompt(transcript) });
      } catch (err) {
        if (err.signedOut) await store.updateAccount(account.id, { status: "expired", status_detail: "The provider refused the sign-in during a task" }).catch(() => {});
        const limit = isProviderLimitError(err.message);
        const emptyCli = /returned no result/i.test(String(err.message || ""));
        // Empty CLI with zero MCP calls is not transient: retrying the same broken invoke does not help.
        const transient = limit || /timed out|temporar/i.test(String(err.message || "")) || (emptyCli && (err.mcpCalls || 0) > 0);
        const e = new ProviderError(err.message, { retryable: transient });
        if (isStepLimitError(err.message)) e.stepLimit = true;
        if (limit) e.providerLimit = true;
        throw e;
      }
      // Subscription sign-ins are not billed per token; API keys are, at the CLI's own reckoning.
      const cost = account.auth_method === "api_key" && typeof r.reported_cost_usd === "number" ? r.reported_cost_usd : 0;
      return {
        text: String(r.text || "").trim(), toolCalls: [], stop: "end",
        model: r.model || agent.model || RUNTIMES[account.runtime].cli,
        provider: `${RUNTIMES[account.runtime].label} (${account.label})`,
        usage: { ...r.usage, cost_usd: cost },
        ...(r.session ? { session: { id: r.session, account: account.id } } : {}),
      };
    },
  };
}

// ── Serverless runner ─────────────────────────────────────────────────────────

const API_ADAPTERS = {
  claude_code: (apiKey) => createClaudeAdapter({ apiKey }),
  codex: (apiKey) => createOpenAIAdapter({ apiKey }),
  gemini: (apiKey) => createGeminiAdapter({ apiKey }),
  openai_api: (apiKey) => createOpenAIAdapter({ apiKey }),
};
const EDGE_RUNTIME_BY_ADAPTER = { claude: "claude_code", openai: "codex", gemini: "gemini", openai_api: "openai_api" };

/** The serverless runner's host identity: Vault-held key, published public key. */
export async function edgeHostKey(store) {
  let text = await store.edgeHostKey(null);
  if (!text) {
    const { privateKey } = await generateHostKey();
    text = await store.edgeHostKey(JSON.stringify(privateKey));
  }
  const priv = JSON.parse(text);
  const publicKey = { kty: "EC", crv: "P-256", x: priv.x, y: priv.y };
  return { privateKey: priv, publicKey, keyId: await keyId(publicKey) };
}

/**
 * API-key accounts on the serverless runner. `adapterFor(agent, adapterKey)`
 * gives the model adapter for an agent's bound account, or the provider's
 * default account on this host.
 */
export function createEdgeAccounts({ store, hostId, makeAdapter = API_ADAPTERS }) {
  let key = null;
  const cache = new Map(); // account id → { rev, adapter }

  async function hostKey() {
    if (!key) key = await edgeHostKey(store);
    return key;
  }

  async function publish() {
    const k = await hostKey();
    await store.upsertHost({ id: hostId, name: "Techwheels serverless runner", kind: "edge", public_key: k.publicKey, key_id: k.keyId,
      runtimes: { claude_code: { installed: false, api: true }, codex: { installed: false, api: true }, gemini: { installed: false, api: true }, openai_api: { installed: false, api: true } }, version: "1.0.0", status: "online" });
    return k;
  }

  async function adapterForAccount(account) {
    const hit = cache.get(account.id);
    if (hit && hit.rev === account.credential_revision) return hit.adapter;
    const full = await store.getAccount(account.id, { withCredential: true });
    if (!full?.sealed_credential) throw new ProviderError(`AI provider account "${account.label}" has no key. Add one in AI OS → AI Providers.`);
    const k = await hostKey();
    let payload;
    try { payload = await open(k.privateKey, full.sealed_credential, { hostId, accountId: account.id }); } catch {
      throw new ProviderError(`The key for "${account.label}" cannot be opened on this runner. Enter it again in AI Providers.`);
    }
    const make = makeAdapter[account.runtime];
    if (!make) throw new ProviderError(`${RUNTIMES[account.runtime]?.label || account.runtime} cannot run on the serverless runner`);
    const adapter = make(String(payload.credential || ""));
    cache.set(account.id, { rev: account.credential_revision, adapter });
    return adapter;
  }

  async function accountFor(agent, adapterKey) {
    const runtime = EDGE_RUNTIME_BY_ADAPTER[adapterKey];
    if (agent.provider_account_id) {
      const a = await store.getAccount(agent.provider_account_id);
      if (!a || a.host_id !== hostId) throw new ProviderError("This agent's AI provider account is not on the serverless runner.");
      if (a.runtime !== runtime) throw new ProviderError(`This agent's account is for ${RUNTIMES[a.runtime].label}, not ${agent.provider}.`);
      return a;
    }
    const a = await store.defaultAccount(runtime, hostId);
    if (!a) throw new ProviderError(`No ${RUNTIMES[runtime].label} API key is set up for AI OS. Add one in AI OS → AI Providers (the CRM's own AI keys are not used).`);
    return a;
  }

  return {
    publish, hostKey,
    async adapterFor(agent, adapterKey) {
      return (await this.resolve(agent, adapterKey)).adapter;
    },
    /** The agent's account and its adapter. Refuses an account over its monthly budget. */
    async resolve(agent, adapterKey) {
      const account = await accountFor(agent, adapterKey);
      if (["signed_out", "pending"].includes(account.status)) throw new ProviderError(`AI provider account "${account.label}" ${UNUSABLE[account.status]}.`);
      const budget = Number(account.monthly_budget_usd);
      if (budget > 0 && store.accountMonthSpend) {
        const spent = await store.accountMonthSpend(account.id);
        if (spent >= budget) throw new ProviderError(`Monthly budget of $${budget} for ${RUNTIMES[account.runtime].label} account "${account.label}" reached ($${spent.toFixed(2)} spent). Raise it in AI OS → AI Providers.`);
      }
      return { account, adapter: await adapterForAccount(account) };
    },
    adapterForAccount,
    async openCredential(account, envelope) {
      const k = await hostKey();
      return open(k.privateKey, envelope, { hostId, accountId: account.id });
    },
  };
}

/** The text models an OpenAI key can use (a free, authenticated request). */
export async function listEdgeModels(edge, account, { timeoutMs = 20_000 } = {}) {
  const adapter = await edge.adapterForAccount(account);
  if (!adapter.listModels) return null;
  return textModels(await adapter.listModels({ signal: AbortSignal.timeout(timeoutMs) }));
}

/** One small real request with an edge account's key. */
export async function testEdgeAccount(edge, account, { timeoutMs = 25_000, model: wanted } = {}) {
  const adapter = await edge.adapterForAccount(account);
  const model = wanted || RUNTIMES[account.runtime].models[0];
  if (!model) throw new ProviderError("No model to test with");
  const started = Date.now();
  const res = await adapter.complete({
    model, system: "You are a connectivity check. Reply with the single word OK.",
    transcript: [{ role: "user", text: "Health check: reply OK." }], tools: [], maxTokens: 1024, effort: "low",
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { model: res.model || model, ms: Date.now() - started, usage: res.usage };
}
