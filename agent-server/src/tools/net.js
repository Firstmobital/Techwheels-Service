// Outbound HTTP guard: agents may only reach public hosts (no SSRF into the
// server's network, cloud metadata or localhost). Addresses are checked at
// connect time: the default transport resolves the name itself and connects
// only to an address it has vetted, so a DNS answer cannot change between the
// check and the connection (DNS rebinding).
import dns from "node:dns/promises";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { Buffer } from "node:buffer";

function v4Private(ip) {
  const [a, b, c] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) // CGNAT (also Alibaba metadata 100.100.100.200)
    || (a === 169 && b === 254) // link-local / cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) // IETF protocol assignments, TEST-NET-1
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // TEST-NET-2/3
}

// Parses an IPv6 literal (with optional embedded dotted IPv4 and zone id) to 8 16-bit groups.
export function parseIPv6(raw) {
  let s = String(raw).toLowerCase().replace(/^\[|\]$/g, "");
  s = s.split("%")[0];
  const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const [a, b, c, d] = v4[1].split(".").map(Number);
    s = `${s.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part) => (part ? part.split(":") : []);
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isPrivateAddress(ip) {
  const raw = String(ip || "").replace(/^\[|\]$/g, "");
  if (net.isIPv4(raw)) return v4Private(raw);
  const g = parseIPv6(raw);
  if (!g) return true; // not an address we understand: refuse
  const zeroPrefix = (n) => g.slice(0, n).every((x) => x === 0);
  if (zeroPrefix(8)) return true; // ::
  if (zeroPrefix(7) && g[7] === 1) return true; // ::1
  if (zeroPrefix(5) && g[5] === 0xffff) return v4Private(v4From(g[6], g[7])); // ::ffff:a.b.c.d (mapped)
  if (zeroPrefix(6)) return true; // ::a.b.c.d (deprecated IPv4-compatible)
  if (zeroPrefix(4) && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:a.b.c.d (SIIT)
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard 100::/64
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001::/32
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x2002) return v4Private(v4From(g[1], g[2])); // 6to4 carries an IPv4 address
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7 (incl. AWS fd00:ec2::254)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;

function parseOutboundUrl(raw, { httpsOnly = false } = {}) {
  let url;
  try { url = raw instanceof URL ? new URL(raw.toString()) : new URL(raw); } catch { throw new Error("Invalid URL"); }
  const allowed = httpsOnly ? ["https:"] : ["https:", "http:"];
  if (!allowed.includes(url.protocol)) throw new Error(httpsOnly ? "Only https URLs are allowed" : "Only http(s) URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || BLOCKED_NAMES.test(host) || host === "metadata.google.internal") throw new Error("That host is not publicly reachable");
  return { url, host };
}

const defaultLookup = (host) => dns.lookup(host, { all: true, verbatim: true });

async function vettedAddresses(host, lookup = defaultLookup, isPrivate = isPrivateAddress) {
  const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true });
  if (!addrs?.length || addrs.some((a) => isPrivate(a.address))) throw new Error("That host is not publicly reachable");
  return addrs.map((a) => ({ address: a.address, family: a.family || net.isIP(a.address) }));
}

export async function assertPublicUrl(raw, lookup = defaultLookup, opts = {}) {
  const { url, host } = parseOutboundUrl(raw, opts);
  await vettedAddresses(host, lookup);
  return url;
}

// fetch-compatible request over node:http(s) whose DNS lookup only ever yields
// vetted public addresses. Works on Node and on Deno's node: compatibility layer.
// (`isPrivate` is replaceable only so tests can exercise the transport locally.)
export function pinnedFetch(raw, init = {}, { lookup = defaultLookup, maxBytes = 5_000_000, isPrivate = isPrivateAddress } = {}) {
  const { url, host } = parseOutboundUrl(raw);
  const mod = url.protocol === "https:" ? https : http;
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) if (v != null) headers[k.toLowerCase()] = String(v);
  const body = init.body == null ? null : typeof init.body === "string" ? init.body : Buffer.from(init.body);
  if (body != null) headers["content-length"] = String(Buffer.byteLength(body));
  // IP literals bypass the lookup hook, so they are checked here.
  if (net.isIP(host) && isPrivate(host)) return Promise.reject(new Error("That host is not publicly reachable"));
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) return reject(signal.reason || new Error("aborted"));
    const req = mod.request({
      protocol: url.protocol, hostname: host, port: url.port || undefined, path: `${url.pathname}${url.search}`,
      method: init.method || "GET", headers, servername: net.isIP(host) ? undefined : host,
      lookup: (_h, opts, cb) => {
        vettedAddresses(host, lookup, isPrivate).then((addrs) => {
          if (opts?.all) cb(null, addrs);
          else cb(null, addrs[0].address, addrs[0].family);
        }, (err) => cb(err));
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); return; }
        chunks.push(c);
      });
      const done = () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
        const status = res.statusCode || 0;
        const nullBody = [101, 204, 205, 304].includes(status);
        resolve(new Response(nullBody ? null : Buffer.concat(chunks), { status: status < 200 || status > 599 ? 502 : status, statusText: res.statusMessage || "", headers: h }));
      };
      res.on("end", done);
      res.on("close", done);
      res.on("error", reject);
    });
    req.on("error", reject);
    if (signal) signal.addEventListener("abort", () => req.destroy(signal.reason || new Error("aborted")), { once: true });
    if (body != null) req.write(body);
    req.end();
  });
}

// One guarded request (no redirects followed). A custom fetchImpl (tests,
// special transports) gets a pre-checked URL; the default transport is pinned.
export async function guardedFetch(raw, init = {}, { fetchImpl, lookup, httpsOnly = false, maxBytes } = {}) {
  const { url } = parseOutboundUrl(raw, { httpsOnly });
  if (fetchImpl) {
    await assertPublicUrl(url, lookup, { httpsOnly });
    return fetchImpl(url.toString(), { ...init, redirect: "manual" });
  }
  return pinnedFetch(url, init, { lookup, maxBytes });
}

export async function safeFetch(raw, { fetchImpl, lookup, maxBytes = 200_000, timeoutMs = 15_000, headers = {} } = {}) {
  let url = parseOutboundUrl(raw).url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await guardedFetch(url, { headers: { "user-agent": "TechwheelsAgent/1.0", ...headers }, signal: AbortSignal.timeout(timeoutMs) }, { fetchImpl, lookup, maxBytes: maxBytes + 1 });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), url);
      continue;
    }
    const reader = res.body?.getReader();
    const chunks = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(value);
      if (size >= maxBytes) { await reader.cancel(); break; }
    }
    const text = Buffer.concat(chunks).toString("utf8").slice(0, maxBytes);
    return { status: res.status, url: url.toString(), contentType: res.headers.get("content-type") || "", text, truncated: size >= maxBytes };
  }
  throw new Error("Too many redirects");
}

export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
}
