// Self-hosted inference servers for this CRM: registration work from AI
// Providers (check, test, switch off), health, and running employees on them.
// Loaded only by the long-running server on Oracle; the serverless runner
// cannot reach the private network and never sees these employees.
import { open } from "../../../src/lib/aiOs/seal.js";
import { ProviderError } from "../adapters/transcript.js";
import { createGatewayClient, discover, runTurn } from "../adapters/selfHosted.js";

export const HOST_ID = "oracle-inference";
export const PROVIDER = "Self-Hosted AI / Ollama";
const RUNTIME = "self_hosted";

const ago = () => new Date().toISOString();

export function createInferenceHost({ cfg, store, edge, client, runOptions }) {
  const env = cfg.env || {};
  const gateway = client || createGatewayClient({ url: env.AI_OS_INFERENCE_GATEWAY_URL, token: env.AI_OS_INFERENCE_GATEWAY_TOKEN });
  const keys = new Map(); // account id → { rev, key }

  async function apiKey(account) {
    if (account.auth_method !== "api_key") return null;
    const hit = keys.get(account.id);
    if (hit && hit.rev === account.credential_revision) return hit.key;
    const full = await store.getAccount(account.id, { withCredential: true });
    if (!full?.sealed_credential) throw new ProviderError(`"${account.label}" has no key. Enter it in AI Providers.`);
    const { privateKey } = await edge.hostKey();
    let key;
    try { key = String((await open(privateKey, full.sealed_credential, { hostId: HOST_ID, accountId: account.id })).credential || ""); } catch {
      throw new ProviderError(`The key for "${account.label}" cannot be opened. Enter it again in AI Providers.`);
    }
    keys.set(account.id, { rev: account.credential_revision, key });
    return key;
  }

  async function publish(status = "online") {
    const k = await edge.hostKey();
    await store.upsertHost({ id: HOST_ID, name: "Oracle inference gateway", kind: "inference", public_key: k.publicKey, key_id: k.keyId, runtimes: { [RUNTIME]: { installed: true } }, version: "1.0.0", status });
  }

  /** Is the server there, and which models does it have? No model is run. */
  async function check(account) {
    const at = ago();
    try {
      const found = await discover(gateway, account, { apiKey: await apiKey(account), signal: AbortSignal.timeout(60_000) });
      const names = Object.keys(found.models).filter((n) => found.models[n].chat).sort();
      const detail = `Online${found.version ? `, version ${found.version}` : ""}; ${names.length} model${names.length === 1 ? "" : "s"} installed`;
      await store.updateAccount(account.id, { status: "signed_in", status_detail: null, identity: detail, models: names, models_checked_at: at, last_checked_at: at, last_online_at: at,
        ...(account.last_signed_in_at ? {} : { last_signed_in_at: at }), server_info: { ...(account.server_info || {}), version: found.version, models: found.models } });
      if (account.status === "failed") await store.log({ actor_type: "runner", action: "inference.online", entity_type: "provider_account", entity_id: account.id, summary: `${account.label} is online again` });
      return { ok: true, detail, models: names };
    } catch (err) {
      const detail = String(err.message).slice(0, 290);
      await store.updateAccount(account.id, { status: "failed", status_detail: detail, last_checked_at: at });
      if (account.status !== "failed") await store.log({ actor_type: "runner", action: "inference.offline", entity_type: "provider_account", entity_id: account.id, summary: detail });
      return { ok: false, detail };
    }
  }

  /** One small real answer. */
  async function test(account) {
    const c = await check(account);
    if (!c.ok) return c;
    const fresh = await store.getInferenceServer(account.id);
    const size = (n) => fresh.server_info?.models?.[n]?.size || Infinity;
    const model = [...c.models].sort((a, b) => size(a) - size(b))[0];
    const at = ago();
    let ok = false; let detail;
    if (!model) detail = "The server has no chat model installed";
    else {
      try {
        const r = await runTurn(gateway, fresh, { model, system: "You are a connectivity check. Reply with the single word OK.", transcript: [{ role: "user", text: "Health check: reply OK." }], tools: [], maxTokens: 512,
          apiKey: await apiKey(fresh), signal: AbortSignal.timeout(((fresh.request_timeout_seconds || 300) + 600) * 1000) }, runOptions);
        ok = true;
        detail = `${model} answered in ${(r.metrics.duration_ms / 1000).toFixed(1)}s${r.metrics.tokens_per_second ? ` at ${r.metrics.tokens_per_second} tokens/s` : ""}${r.metrics.load_ms > 500 ? `, ${(r.metrics.load_ms / 1000).toFixed(1)}s of it loading the model` : ""}`;
        await record(fresh, r, { agent_id: null, task_id: null }).catch(() => {});
      } catch (err) { detail = String(err.message).slice(0, 290); }
    }
    await store.updateAccount(account.id, { last_test_at: at, last_test_ok: ok, last_test_detail: detail });
    return { ok, detail };
  }

  const providerName = (a) => `${PROVIDER} (${a.label})`;
  const record = (a, r, ids) => store.recordUsage({ ...ids, provider_account_id: a.id, provider: providerName(a), model: r.model, input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, cache_read_tokens: 0, cost_usd: 0, ...r.metrics });

  async function tick() {
    const ops = await store.claimHostOps(HOST_ID, 4);
    // Checks are quick; a test may wait in the queue, so ops run side by side.
    await Promise.all(ops.map(async (op) => {
      const finish = (status, message, error = null) => store.updateOp(op.id, { status, message, error, finished_at: ago() }, { onlyIfOpen: true });
      try {
        const account = await store.getInferenceServer(op.account_id);
        if (!account) return await finish("cancelled", "The server was removed");
        if (op.kind === "logout") {
          await store.updateAccount(account.id, { status: "signed_out", status_detail: "Switched off in AI Providers" });
          return await finish("succeeded", "Switched off");
        }
        const r = op.kind === "test" ? await test(account) : await check(account);
        await (r.ok ? finish("succeeded", r.detail) : finish("failed", null, r.detail));
      } catch (err) { await finish("failed", null, String(err.message).slice(0, 600)).catch(() => {}); }
    }));
    return ops.length;
  }

  async function checkAll() {
    const list = (await store.listInferenceServers(HOST_ID)).filter((a) => a.status !== "signed_out");
    await Promise.all(list.map(check));
    return list.length;
  }

  async function serverFor(agent) {
    const list = await store.listInferenceServers(HOST_ID);
    const a = agent.provider_account_id ? list.find((x) => x.id === agent.provider_account_id) : list.find((x) => x.is_default) || list[0];
    if (!a) throw new ProviderError("No self-hosted AI server is set up. Add one in AI OS → AI Providers.");
    if (a.status === "signed_out") throw new ProviderError(`Self-hosted AI: "${a.label}" is switched off in AI Providers.`);
    return a;
  }

  // Cloud fallback: only when this employee's policy names an account and a
  // model, and only before it has done anything. In the middle of a task the
  // local model may already have acted; another model must not start over.
  async function cloud(req, why) {
    const ec = req.agent.engine_config || {};
    const { adapter, account } = await edge.resolve({ ...req.agent, provider: "OpenAI API", provider_account_id: ec.fallback_account_id }, "openai_api");
    const res = await adapter.complete({ ...req, maxTokens: req.maxTokens || 16000, model: ec.fallback_model, responseSchema: ec.response_schema });
    if (why) await store.log({ actor_type: "runner", actor_agent: req.agent.id, action: "inference.cloud_fallback", entity_type: "task", entity_id: req.task?.id, summary: `Used ${ec.fallback_model} instead: ${why}`.slice(0, 480) });
    return { ...res, provider: `OpenAI API (${account.label})`, provider_account_id: account.id, route: "cloud" };
  }
  const mayUseCloud = (agent) => agent.engine_config?.execution_policy === "cloud_fallback" && !!agent.engine_config.fallback_account_id && !!agent.engine_config.fallback_model;

  const adapter = {
    name: RUNTIME,
    readsImages: true,
    async complete(req) {
      const agent = req.agent || {};
      if (req.route === "cloud") {
        // The policy may have been changed to local-only while the task waited.
        if (!mayUseCloud(agent)) throw new ProviderError("This task started on a cloud model, but the employee is now local only. Start the task again.");
        return cloud(req);
      }
      let server;
      try {
        server = await serverFor(agent);
        const res = await runTurn(gateway, server, { ...req, model: req.model, schema: agent.engine_config?.response_schema, thinking: agent.engine_config?.thinking === true,
          // Each growth of the context loads the model again. An employee with long tasks can start at the size it will need.
          context: Math.max(req.context || 0, Number(agent.engine_config?.start_context) || 0), apiKey: await apiKey(server) }, runOptions);
        return { ...res, provider: providerName(server), provider_account_id: server.id, usage: { ...res.usage, cost_usd: 0 } };
      } catch (err) {
        if (!err.unavailable || req.signal?.aborted) throw err;
        const untouched = !req.transcript.some((e) => e.role === "assistant");
        if (mayUseCloud(agent) && untouched) return cloud(req, err.message);
        err.waitForServer = true; // the task keeps its progress and waits
        throw err;
      }
    },
  };

  return { hostId: HOST_ID, adapter, publish, tick, check, test, checkAll };
}
