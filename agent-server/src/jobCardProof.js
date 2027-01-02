// An AI employee's report "OPENED" or "EXISTS" is a claim. Before the number may reach Reception, the program looks in the
// DMS itself: it searches the car, reads every page, and compares the service request and its job card. Fixed steps that
// only read (browser-host/src/siebel.js), the same for every AI provider.
import { browserConfig, createBrowserClient } from "./browser/client.js";
import { browserPolicy } from "./tools/browser.js";
import { browserSessionId } from "./dmsBrowser.js";
import { createDmsSession } from "./dmsSession.js";
import { dmsTime, isJobCardTask, pageFacts, SR_LIST } from "./pageFacts.js";

const PAGES = 40;
const squash = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// Our own employees are always held to the proof. The others are only watched (a log line, nothing changes for them) until
// ai_os_settings.job_card_proof is "enforce". The database rule (DBL-0400) follows the same switch.
export const proofEnforced = (settings, local) => !!local || settings?.job_card_proof === "enforce";
const line = (text, name) => (new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(String(text || ""))?.[1] || "").trim();

/** null: nothing to prove. Else { ok: {...} }, { wrong: "..." } or { unable: "..." }. */
export async function proveJobCard({ agent, task, answer, cfg, store, clientFactory = createBrowserClient, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const result = line(answer, "RESULT").toUpperCase(); const conf = browserConfig(cfg);
  if (!isJobCardTask(task) || !["OPENED", "EXISTS"].includes(result) || !conf) return null;
  const sr = line(answer, "SR"), jc = line(answer, "JC"), want = task.input;
  if (!/^SR-/i.test(sr) || !/^JC-/i.test(jc)) return { wrong: `the report says ${result}, but names no service request or no job card number` };
  if (squash(line(answer, "REG")) !== squash(want.reg)) return { wrong: `the report is for ${line(answer, "REG") || "no car"}, the task is for ${want.reg}` };
  const chassis = want.chassis || line(answer, "CHASSIS");
  if (squash(line(answer, "CHASSIS")) !== squash(chassis)) return { wrong: `the report says chassis ${line(answer, "CHASSIS") || "nothing"}, the task is for ${chassis}` };

  const policy = browserPolicy(agent), client = clientFactory(conf), id = browserSessionId(agent);
  const look = async (body) => {
    const { data } = await client.act(id, { action: "siebel", ...body, all: true, allowedHosts: policy.allowedHosts });
    if (!Array.isArray(data?.all)) throw new Error("the browser host cannot read the lists of this page");
    return pageFacts(data.all, data.view);
  };
  const read = async () => {
    await look({ step: "screen", name: "Service Request" });
    const all = new Map(); let page, at, pageOfSr = -1, fields;
    // A car can be in the DMS without its number, or with an older one: then it is found by its chassis.
    for (fields of [{ "Registration No.": want.reg }, { "Chassis No": chassis }]) {
    page = await look({ step: "search", fields });
    for (at = 0; ; at++) {
      if (!page.requests) throw new Error("the list of service requests is not on the screen");
      for (const r of page.requests) { if (!r.sr || dmsTime(r.made) == null) throw new Error("a row of the list cannot be read"); all.set(r.sr, r); if (r.sr === sr) pageOfSr = at; }
      if (!page.more) break;
      if (at >= PAGES) throw new Error("the list is too long");
      page = await look({ step: "next", name: SR_LIST });
    }
    if (pageOfSr >= 0) break;
    }
    const mine = all.get(sr);
    if (!mine) return { wrong: `the DMS shows no ${sr} for ${want.reg} (${all.size} service requests read)` };
    if (!mine.chassis || !mine.type) throw new Error(`the row of ${sr} cannot be read`);
    if (squash(mine.chassis) !== squash(chassis)) return { wrong: `${sr} belongs to chassis ${mine.chassis}, the task is for ${chassis}` };
    if (!/accident/i.test(mine.type)) return { wrong: `${sr} is a "${mine.type}" service request, not an Accident one` };
    if (/cancel/i.test(mine.status)) return { wrong: `${sr} is cancelled` };
    // The card of an earlier visit is not the card of this visit.
    const made = dmsTime(mine.made);
    const newer = [...all.values()].filter((r) => r.sr !== sr && squash(r.chassis) === squash(chassis) && /accident/i.test(r.type) && !/cancel/i.test(r.status) && dmsTime(r.made) > made);
    if (newer.length) return { wrong: `${sr} of ${mine.made} is an older visit: the newer Accident service request is ${newer.map((r) => `${r.sr} of ${r.made}`).join(", ")}` };

    // Its own job card list, with its row selected and named by the page title.
    if (pageOfSr !== at) {
      page = await look({ step: "search", fields: { ...fields, "SR #": sr } }).catch(async () => {
        let p = await look({ step: "search", fields });
        for (let i = 0; i < pageOfSr; i++) p = await look({ step: "next", name: SR_LIST });
        return p;
      });
    }
    if (page.owner !== sr) page = await look({ step: "select", name: SR_LIST, value: sr });
    for (let i = 0; i < 5 && (page.owner !== sr || !page.jobCards); i++) { await wait(1500); page = await look({ step: "read" }); }
    if (page.owner !== sr || !page.jobCards) throw new Error(`the page did not go to ${sr}`);
    const cards = [...new Set([...page.jobCards, ...(mine.jc ? [mine.jc] : [])].map((x) => x.trim()))];
    if (!cards.some((x) => x.toUpperCase() === jc.toUpperCase())) return { wrong: `the DMS shows ${cards.length ? `the job card ${cards.join(", ")}` : "no job card"} for ${sr}, not ${jc}` };
    return { ok: { sr, jc, chassis: mine.chassis, type: mine.type, sr_date: mine.made, rows_read: all.size, job_cards: cards.length, at: new Date().toISOString() } };
  };
  // A slow page is not a wrong number: looked at three times before it is called unproven.
  for (let i = 0; ; i++) {
    try {
      return await createDmsSession({ client, id, policy, store, agent, task, wait }).run(read);
    } catch (err) {
      if (i >= 2 || err.status === 409) return { unable: String(err.message || err).split("\n")[0].slice(0, 250) };
      await wait(5000 * (i + 1));
    }
  }
}
