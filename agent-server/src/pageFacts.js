// What a DMS page says about the car, its service requests and its job cards, worked out by the program from the page's
// own data (browser-host/src/lists.js) and not from a long page text. Every AI provider gets the same facts.
const list = (lists, name) => (lists || []).find((l) => l.name === name) || null;
const squash = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const cell = (l, row, id, label) => row.cells[id] ?? row.cells[Object.keys(l.labels).find((k) => l.labels[k] === label)] ?? "";

export const isJobCardTask = (task) => /^(pv|ev)-jc:\d+$/.test(String(task?.input?.subject || "")) || task?.input?.check_job_card === true;
export const SR_LIST = "Service Requests";
/** The lists under the service request list belong to one service request, and only the page title names it. */
export const ownerSr = (title) => /\b(SR-[\w/-]+)\s*$/.exec(String(title || ""))?.[1] || "";
export const counter = (l) => { const m = /(\d+) - (\d+) of (\d+)(\+?)/.exec(l?.counter || ""); return m ? { from: +m[1], to: +m[2], of: +m[3], open: m[4] === "+" } : null; };

/** Siebel writes 31/12/2026 12:58 PM, with or without seconds. Returns minutes, to compare two times. */
export function dmsTime(v) {
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4})(?:\s+(\d\d?):(\d\d)(?::\d\d)?\s*(AM|PM)?)?/i.exec(String(v || "").trim());
  if (!m) return null;
  const h = m[6] ? (Number(m[4]) % 12) + (/pm/i.test(m[6]) ? 12 : 0) : Number(m[4] || 0);
  return Date.UTC(+m[3], m[2] - 1, +m[1], h, Number(m[5] || 0)) / 60_000;
}

/** { owner, requests: [{ sr, type, status, reg, chassis, made, jc, selected }] or null, jobCards: [numbers] or null, more } */
export function pageFacts(lists, title) {
  const srs = list(lists, SR_LIST); const cards = list(lists, "Job Card");
  const hasJc = !!srs && Object.entries(srs.labels).some(([k, v]) => k === "TM_Job_Card__" || v === "Job Card #");
  const owner = ownerSr(title);
  return {
    owner, more: !!srs?.more, before: !!srs?.before, count: counter(srs),
    requests: srs && "SR_Number" in srs.labels ? srs.rows.map((r) => ({
      sr: cell(srs, r, "SR_Number", "SR #"), type: cell(srs, r, "Service_Type", "Service Type"), status: cell(srs, r, "Status", "Status"),
      reg: cell(srs, r, "", "Registration No."), chassis: cell(srs, r, "Serial_Number", "Chassis No./ Registration No."), made: cell(srs, r, "Created", "SR Created Date/Time"),
      jc: hasJc ? cell(srs, r, "TM_Job_Card__", "Job Card #") : null, selected: r.selected,
    })) : null,
    jobCards: cards ? [...new Set(cards.rows.flatMap((r) => Object.values(r.cells)).filter((v) => /^JC-/i.test(v)))] : null,
  };
}

/** The facts as the AI reads them, in front of the page itself. */
export function factsText(snap, task) {
  if (!snap?.lists?.length) return "";
  const f = pageFacts(snap.lists, snap.title); const out = [];
  if (isJobCardTask(task)) out.push(`Car of this task: ${task.input.reg || "?"}, chassis ${task.input.chassis || "not known"}`);
  if (f.owner) out.push(`Service request this page is at now: ${f.owner}`);
  for (const l of snap.lists) {
    const c = counter(l); const at = l.rows.findIndex((r) => r.selected);
    const sr = l.name === SR_LIST && f.requests;
    out.push(`List "${l.name}"${f.owner && l.name !== SR_LIST && /^(Job Card|Customer Complaints|Performed Jobs)$/.test(l.name) ? ` of ${f.owner} only` : ""}: ${l.rows.length ? `${l.rows.length} row${l.rows.length > 1 ? "s" : ""} here` : "no rows"}${c ? `, rows ${c.from} - ${c.to} of ${c.of}${c.open ? "+" : ""}` : ""}; more rows on a next page: ${l.more ? "YES" : "no"}${l.before ? "; earlier rows on the page before: YES" : ""}${!sr && at >= 0 ? `; selected: row ${at + 1}` : ""}`);
    if (sr) for (const r of f.requests) out.push(`  ${[r.sr || "(not saved yet)", r.type || "no type", r.status || "no status", r.made ? `made ${r.made}` : "", r.reg, r.chassis].filter(Boolean).join(" | ")} | job card: ${r.jc || (r.sr && r.sr === f.owner && f.jobCards ? f.jobCards.join(", ") || "none" : r.jc === null ? "not shown in this list, select the row to see it" : "none")}${r.sr && r.sr === f.owner ? "   <- SELECTED" : ""}`);
  }
  if (f.owner && f.jobCards) out.push(`Job card of ${f.owner}: ${f.jobCards.join(", ") || "none"}`);
  return `PAGE FACTS (read by the program from the page's own data; the full page follows)\n${out.join("\n")}\nEND OF PAGE FACTS`;
}

/** Why "New Job Card" must not be clicked now, or null. Only what the page proves counts. */
export function jobCardBlock(lists, title, task) {
  const f = pageFacts(lists, title); const want = task?.input || {};
  const r = f.owner && f.requests?.find((x) => x.sr === f.owner);
  const has = [...new Set([...(f.jobCards || []), ...(r?.jc ? [r.jc] : [])])];
  if (f.owner && has.length) return `${f.owner} already has the job card ${has.join(", ")}`;
  if (!r) return null;
  if (r.chassis && want.chassis && squash(r.chassis) !== squash(want.chassis)) return `${r.sr} is of another car (chassis ${r.chassis}, this task is for ${want.chassis})`;
  if (r.reg && want.reg && squash(r.reg) !== squash(want.reg)) return `${r.sr} is of another car (${r.reg}, this task is for ${want.reg})`;
  if (r.type && !/accident/i.test(r.type)) return `${r.sr} is a "${r.type}" service request, not an Accident one`;
  return null;
}
