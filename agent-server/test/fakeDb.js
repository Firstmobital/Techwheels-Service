// Minimal in-memory stand-in for the Supabase query builder (the subset the
// queue watcher and correction tools use). Not a full PostgREST emulation.
import crypto from "node:crypto";

// "input->watch->>row_key" style JSON paths, as PostgREST accepts them.
const pick = (row, c) => String(c).split(/->>?/).reduce((v, k) => (v == null ? v : v[k]), row);

export function createFakeDb(tables = {}, { unique = {} } = {}) {
  const t = (name) => (tables[name] ||= []);
  function builder(name) {
    const filters = [];
    let op = "select", payload = null, opts = {}, single = false, maybe = false, limitN = null, order = null, returning = false;
    const match = (row) => filters.every((f) => f(row));
    const api = {
      select() { returning = op !== "select"; return api; },
      insert(p) { op = "insert"; payload = p; return api; },
      upsert(p, o = {}) { op = "upsert"; payload = p; opts = o; return api; },
      update(p) { op = "update"; payload = p; return api; },
      eq(c, v) { filters.push((r) => String(pick(r, c)) === String(v)); return api; },
      neq(c, v) { filters.push((r) => String(r[c] ?? "") !== String(v)); return api; },
      gt(c, v) { filters.push((r) => String(pick(r, c) ?? "") > String(v)); return api; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(r[c]))); return api; },
      is(c, v) { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return api; },
      ilike(c, v) { const re = new RegExp(`^${String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`, "i"); filters.push((r) => re.test(String(r[c] ?? ""))); return api; },
      not(c, o, v) {
        if (o === "is") filters.push((r) => r[c] != null);
        else if (o === "in") { const vs = String(v).replace(/[()]/g, "").split(","); filters.push((r) => !vs.includes(String(r[c]))); }
        return api;
      },
      or(expr) {
        const parts = expr.split(",").map((p) => p.split("."));
        filters.push((r) => parts.some(([c, o, ...v]) => (o === "is" ? r[c] == null : String(r[c] ?? "") === v.join("."))));
        return api;
      },
      order(c, o = {}) { order = [c, o.ascending !== false]; return api; },
      limit(n) { limitN = n; return api; },
      single() { single = true; return api; },
      maybeSingle() { maybe = true; return api; },
      then(res, rej) { return Promise.resolve().then(run).then(res, rej); },
    };
    function run() {
      const rows = t(name);
      let data;
      if (op === "select") {
        data = rows.filter(match);
        if (order) data.sort((a, b) => (a[order[0]] > b[order[0]] ? 1 : -1) * (order[1] ? 1 : -1));
        if (limitN) data = data.slice(0, limitN);
        data = data.map((r) => ({ ...r }));
      } else if (op === "insert" || op === "upsert") {
        const list = Array.isArray(payload) ? payload : [payload];
        const keys = (opts.onConflict || unique[name] || "").split(",").filter(Boolean);
        data = [];
        for (const p of list) {
          const dup = keys.length && rows.find((r) => keys.every((k) => String(r[k] ?? "") === String(p[k] ?? "")));
          if (dup) { if (op === "insert") return { data: null, error: { code: "23505", message: "duplicate" } }; continue; }
          const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...p };
          rows.push(row); data.push({ ...row });
        }
      } else if (op === "update") {
        data = rows.filter(match).map((r) => { Object.assign(r, payload); return { ...r }; });
      }
      if (single || maybe) return { data: data[0] || null, error: single && !data[0] ? { message: "no rows" } : null };
      return { data: op === "select" || returning ? data : null, error: null };
    }
    return api;
  }
  return { tables, from: builder };
}
