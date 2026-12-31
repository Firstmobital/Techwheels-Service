// Techwheels AI OS browser host. Internal service: no published ports; only
// the agent host on the same Docker network reaches it, with a bearer token.
// It holds no Supabase or provider credentials.
//
//   POST /s/:id/open        { url?, allowedHosts? }
//   GET  /s/:id/snapshot
//   POST /s/:id/act         { action, ... }   header x-actor: agent | human
//   POST /s/:id/describe    { ref }
//   GET  /s/:id/screenshot  → image/jpeg
//   POST /s/:id/control     { controller: "human" | "agent" }
//   GET  /s/:id/recording
//   POST /s/:id/close | /s/:id/reset
//   GET  /health
import http from "node:http";
import crypto from "node:crypto";
import { BrowserPool, BrowserError } from "./pool.js";

export function createServer({ pool, token }) {
  if (!token || token.length < 24) throw new Error("BROWSER_HOST_TOKEN must be set (24+ characters)");
  const expected = crypto.createHash("sha256").update(token).digest();
  const authorised = (req) => {
    const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    return crypto.timingSafeEqual(crypto.createHash("sha256").update(got).digest(), expected);
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 256_000) { reject(new BrowserError("body too large", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new BrowserError("invalid JSON")); } });
    req.on("error", reject);
  });
  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://browser-host");
      if (url.pathname === "/health" && req.method === "GET") return send(res, 200, { ok: true, sessions: pool.list() });
      if (!authorised(req)) return send(res, 401, { error: "unauthorised" });
      const m = /^\/s\/([a-z0-9-]{1,64})\/([a-z_]+)$/.exec(url.pathname);
      if (!m) return send(res, 404, { error: "not found" });
      const [, id, op] = m;
      const actor = req.headers["x-actor"] === "human" ? "human" : "agent";
      if (req.method === "GET") {
        if (op === "snapshot") return send(res, 200, await pool.snapshot(id, { full: url.searchParams.get("full") === "1" }));
        if (op === "status") return send(res, 200, pool.status(id));
        if (op === "recording") return send(res, 200, { steps: pool.recording(id) });
        if (op === "screenshot") {
          const img = await pool.screenshot(id, Number(url.searchParams.get("q")) || 60);
          res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
          return res.end(img);
        }
        return send(res, 404, { error: "not found" });
      }
      if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
      const body = await readJson(req);
      if (op === "open") {
        const s = await pool.ensure(id, { allowedHosts: body.allowedHosts });
        if (body.url) return send(res, 200, await pool.act(id, actor, { action: "goto", url: body.url }));
        return send(res, 200, { ...pool.status(id), title: await s.page?.title().catch(() => "") });
      }
      if (op === "act") return send(res, 200, await pool.act(id, actor, body));
      if (op === "describe") return send(res, 200, await pool.describe(id, body.ref));
      if (op === "control") return send(res, 200, pool.setController(id, body.controller));
      if (op === "close") { await pool.close(id); return send(res, 200, { ok: true }); }
      if (op === "reset") { await pool.reset(id); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: "not found" });
    } catch (err) {
      const status = err instanceof BrowserError ? err.status : 500;
      // Never echo request bodies: they may carry a credential being filled.
      send(res, status, { error: String(err.message || err).split("\n")[0].slice(0, 400) });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const { chromium } = await import("playwright");
  const pool = new BrowserPool({
    chromium,
    dataDir: process.env.BROWSER_DATA || "/data/profiles",
    maxSessions: Number(process.env.BROWSER_MAX_SESSIONS || 3),
    idleMs: Number(process.env.BROWSER_IDLE_MINUTES || 60) * 60_000,
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
  });
  const server = createServer({ pool, token: process.env.BROWSER_HOST_TOKEN });
  const port = Number(process.env.PORT || 7400);
  server.listen(port, "0.0.0.0", () => console.log(`[browser-host] listening on ${port}`));
  setInterval(() => pool.sweepIdle().catch(() => {}), 60_000).unref();
  // Every DMS session is signed out before the server goes away (see stop_grace_period in the compose file).
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await Promise.allSettled(pool.list().map((s) => pool.close(s.id)));
    process.exit(0);
  };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}
