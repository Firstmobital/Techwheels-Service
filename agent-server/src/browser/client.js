// HTTP client for the browser host (browser-host/src/server.js). Internal
// network only; bearer token. Pure fetch so it also loads in the Edge bundle
// (where it is never configured).
export class BrowserHostError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export function browserConfig(cfg) {
  const env = cfg?.env || {};
  const url = env.AI_OS_BROWSER_URL;
  const token = env.BROWSER_HOST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export function createBrowserClient({ url, token, fetchImpl = fetch, timeoutMs = 90_000 }) {
  async function request(id, op, { body, actor = "agent", raw = false, method } = {}) {
    if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new BrowserHostError("invalid session id", 400);
    const res = await fetchImpl(`${url}/s/${id}/${op}`, {
      method: method || (body ? "POST" : "GET"),
      headers: { authorization: `Bearer ${token}`, "x-actor": actor, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (raw && res.ok) return new Uint8Array(await res.arrayBuffer());
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new BrowserHostError(json.error || `browser host ${res.status}`, res.status);
    return json;
  }
  return {
    open: (id, { url: pageUrl, allowedHosts, actor } = {}) => request(id, "open", { body: { url: pageUrl, allowedHosts }, actor }),
    // full: the whole page, without the short form's limits.
    snapshot: (id, { full = false } = {}) => request(id, full ? "snapshot?full=1" : "snapshot"),
    act: (id, body, actor = "agent") => request(id, "act", { body, actor }),
    describe: (id, ref) => request(id, "describe", { body: { ref } }),
    control: (id, controller) => request(id, "control", { body: { controller }, actor: "human" }),
    recording: (id) => request(id, "recording"),
    screenshot: (id) => request(id, "screenshot", { raw: true }),
    status: (id) => request(id, "status"),
    close: (id) => request(id, "close", { body: {} }),
    reset: (id) => request(id, "reset", { body: {} }),
    async health() {
      const res = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new BrowserHostError(`browser host ${res.status}`, res.status);
      return res.json();
    },
  };
}
