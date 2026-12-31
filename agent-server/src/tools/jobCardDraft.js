// "Service Requests:New" works once per car. When its row was never saved, this check proves it and allows New again.
// The program searches the DMS itself, by registration and by chassis; what the AI writes is not proof (DBL-0380).
import { browserConfig, createBrowserClient } from "../browser/client.js";
import { browserPolicy } from "./browser.js";
import { browserSessionId } from "../dmsBrowser.js";

const SR = { list: "Service Requests List Applet", columns: ["SR_Number", "Serial_Number", "Created"] };
const iso = (v) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(String(v || "")); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const istDay = (v) => new Date(v).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const PAGES = 15;

export const jobCardAgent = (agent, task) => /^(pv|ev)-jc:\d+$/.test(String(task?.input?.subject || "")) && Object.values(agent?.access?.browser?.txn_actions || {}).includes("service_request");

export function jobCardDraftTools({ agent, cfg, store, task, clientFactory = createBrowserClient }) {
  const conf = browserConfig(cfg), policy = browserPolicy(agent);
  if (!conf || !store?.jobCardDraftClear || !jobCardAgent(agent, task)) return [];
  const { subject, reg, chassis } = task.input;
  const client = clientFactory(conf), id = browserSessionId(agent);
  const step = async (body) => (await client.act(id, { action: "siebel", ...body, allowedHosts: policy.allowedHosts })).data.lists[0];
  const no = (m) => ({ content: `${m} "Service Requests:New" stays blocked.`, is_error: true });

  // Every row of one search. Anything unclear is an error, never "nothing found".
  async function rowsOf(fields) {
    await step({ step: "screen", name: "Service Request", read: [SR] });
    const rows = [];
    let page = await step({ step: "search", fields, read: [SR] });
    for (let n = 1; ; n++) {
      if (!page?.found) throw new Error("the list of service requests is not on the screen");
      if (page.missing?.length) throw new Error(`the list does not show ${page.missing.join(", ")}`);
      rows.push(...page.rows);
      if (!page.more) return rows;
      if (n >= PAGES) throw new Error("the list is too long");
      page = await step({ step: "next", list: SR.list, read: [SR] });
    }
  }

  return [{
    name: "job_card_draft_check",
    description: "After \"Service Requests:New\" was used but the SR was not saved: searches the DMS for this car and says whether an SR exists. If none was saved, New is allowed again. First leave the unsaved row with Escape. Changes nothing in the DMS.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
    operation: "browser_act",
    activity: () => "check whether the New SR click saved anything",
    async execute() {
      try {
        const used = (await store.bookingLedger(subject)).filter((r) => r.status !== "cleared");
        if (used.some((r) => r.kind !== "service_request")) return no("\"New Job Card\" was clicked too, so an SR was saved. Search the car and go on with that SR.");
        const click = used.find((r) => r.kind === "service_request");
        if (!click) return { content: "No New click is recorded for this car, so \"Service Requests:New\" is allowed." };
        const since = istDay(click.created_at);
        const searches = [{ "Registration No.": reg }, ...(chassis ? [{ "Chassis No": chassis }] : [])];
        const newer = new Map();
        let seen = 0;
        for (const fields of searches) {
          for (const r of await rowsOf(fields)) {
            const day = iso(r.Created);
            if (!r.SR_Number || !day) return no("A row in the list has no SR number or no date, so this cannot be decided.");
            seen++;
            if (day >= since) newer.set(r.SR_Number, r.Created);
          }
        }
        if (newer.size) return no(`The DMS has ${[...newer].map(([sr, at]) => `${sr} (${at})`).join(", ")} for this car, made on or after the day of the click. Open it and go on from there; make no other SR.`);
        const r = await store.jobCardDraftClear(agent.id, subject, task.id, { searches: searches.length, rows: seen, newer: 0, since, at: new Date().toISOString() });
        if (!r?.ok) return no(`The DMS shows no SR since ${since}, but the record was not cleared: ${r?.reason || "no answer"}.`);
        return { content: `Proven: the DMS has no SR for ${reg} on or after ${since} (${seen} older rows read). The click saved nothing. "Service Requests:New" is allowed once more: go on with step 3.` };
      } catch (err) {
        return no(`The check could not be finished: ${String(err.message || err).split("\n")[0].slice(0, 200)}. If an unsaved row is open, press Escape once and call this again.`);
      }
    },
  }];
}
