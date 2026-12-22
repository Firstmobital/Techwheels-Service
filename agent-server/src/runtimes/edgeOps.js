// Provider-account work on the serverless runner (API keys only): put a key
// in place (and prove it with one small request), check or test it, log out.
// Also the periodic live check of each key, which System Health shows.
import { RUNTIMES } from "../../../src/lib/aiOs/providerCatalog.js";
import { checkDue, errorKind } from "../providerCheck.js";
import { priceUsage } from "../pricing.js";
import { listEdgeModels, testEdgeAccount } from "./accounts.js";
import { MODEL_PRICES } from "../../../src/lib/aiOs/policy.js";

const KIND_TEXT = {
  auth: "The provider refused the key", model_not_found: "The key cannot use the model tried; choose another default model in Settings",
  rate_limited: "Rate limited by the provider", bad_request: "The provider rejected the request (check the account's billing and credit)",
  overloaded: "The provider is unavailable", timeout: "The provider did not answer in time", network: "Could not reach the provider", other: "The request failed",
};

// The cheapest model with a verified price among those a key can use.
export function cheapestPriced(models) {
  const priced = (models || []).filter((m) => MODEL_PRICES[m] && !MODEL_PRICES[m].premium);
  return priced.sort((a, b) => (MODEL_PRICES[a].input + MODEL_PRICES[a].output) - (MODEL_PRICES[b].input + MODEL_PRICES[b].output))[0] || null;
}

async function verify({ store, edge, account, settings, kind = "check" }) {
  const at = new Date().toISOString();
  const model = settings?.default_model?.[RUNTIMES[account.runtime].crmProvider] || undefined;
  try {
    let r = null;
    let detail;
    if (account.runtime === "openai_api") {
      // Listing models proves the key and costs nothing. Only "Test" spends
      // a few tokens, on the cheapest priced model the key can use.
      const started = Date.now();
      const models = await listEdgeModels(edge, account);
      await store.updateAccount(account.id, { models: (models || []).slice(0, 500), models_checked_at: at });
      detail = `Key accepted; ${models.length} text models available`;
      if (kind === "test") {
        const testModel = model || cheapestPriced(models);
        if (!testModel) throw Object.assign(new Error("None of this key's models has a verified price to test with"), { status: null });
        r = await testEdgeAccount(edge, account, { model: testModel });
        detail = `Answered in ${(r.ms / 1000).toFixed(1)}s (${r.model}); ${models.length} text models available`;
      } else detail += ` (${((Date.now() - started) / 1000).toFixed(1)}s)`;
    } else {
      r = await testEdgeAccount(edge, account, { model });
      detail = `Answered in ${(r.ms / 1000).toFixed(1)}s (${r.model})`;
    }
    if (r?.usage) {
      const priced = priceUsage(r.model, r.model, r.usage);
      await store.recordUsage({ agent_id: null, task_id: null, provider_account_id: account.id, provider: `${RUNTIMES[account.runtime].label} (${account.label})`, model: r.model,
        input_tokens: r.usage.input_tokens || 0, output_tokens: r.usage.output_tokens || 0, cache_read_tokens: r.usage.cache_read_tokens || 0, cost_usd: priced.cost }).catch(() => {});
    }
    await store.updateAccount(account.id, { status: "signed_in", status_detail: null, identity: "API key", last_checked_at: at,
      last_signed_in_at: account.last_signed_in_at || at, last_test_at: at, last_test_ok: true, last_test_detail: detail });
    return { ok: true, detail };
  } catch (err) {
    const kind = errorKind(err);
    const detail = `${KIND_TEXT[kind] || KIND_TEXT.other}${err.status ? ` (HTTP ${err.status})` : ""}`;
    await store.updateAccount(account.id, { status: kind === "auth" ? "expired" : "failed", status_detail: detail, last_checked_at: at,
      last_test_at: at, last_test_ok: false, last_test_detail: detail });
    return { ok: false, detail, kind };
  }
}

export async function tickEdgeOps({ store, edge, hostId, settings, limit = 4 }) {
  const ops = await store.claimHostOps(hostId, limit);
  for (const op of ops) {
    const finish = (status, message, error = null) => store.updateOp(op.id, { status, message, error, finished_at: new Date().toISOString() }, { onlyIfOpen: true });
    try {
      const account = await store.getAccount(op.account_id);
      if (!account) { await finish("cancelled", "The account was removed"); continue; }
      if (op.kind === "sign_in") { await finish("failed", null, "Account sign-in needs an agent host; the serverless runner takes API keys only"); continue; }
      if (op.kind === "logout") {
        await store.updateAccount(account.id, { status: "signed_out", status_detail: null, identity: null, sealed_credential: null, last_checked_at: new Date().toISOString() });
        await finish("succeeded", "Key removed");
        continue;
      }
      const r = await verify({ store, edge, account, settings, kind: op.kind });
      await (r.ok ? finish("succeeded", r.detail) : finish("failed", null, r.detail));
    } catch (err) {
      await finish("failed", null, String(err.message).slice(0, 600)).catch(() => {});
    }
  }
  return ops.length;
}

/** Live check of each usable key: every 30 minutes while passing, every 5 while failing. */
export async function checkEdgeAccounts({ store, edge, hostId, settings, now = Date.now() }) {
  const results = {};
  for (const a of await store.listHostAccounts(hostId)) {
    if (["signed_out", "pending", "signing_in"].includes(a.status)) continue;
    const prev = a.last_test_at ? { at: a.last_test_at, ok: a.last_test_ok === true } : null;
    if (!checkDue(prev, now)) { results[a.id] = { ...prev, runtime: a.runtime, label: a.label }; continue; }
    const r = await verify({ store, edge, account: a, settings });
    results[a.id] = { ok: r.ok, at: new Date(now).toISOString(), runtime: a.runtime, label: a.label, error_kind: r.kind || null };
  }
  return results;
}
