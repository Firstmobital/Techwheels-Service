// file_tmi_claim: files the claim intimation of ONE car on the TMIBASL portal
// and saves the claim number on the repair card (DBL-0311).
//
// The steps are fixed code, not the model's choice: a task that carries
// tmi_card_id gets only this tool, no other browser tool, and the tool takes no
// input. What to file comes from the database, which has checked it and handed
// the car to this one task. Every value is read back from the page before
// Submit. Submit is pressed at most once per car: it is written to the
// transaction ledger first, and after that only a number seen on the portal
// counts as filed; anything else is "unsure" and waits for a person.
import { createBrowserClient, browserConfig } from "../browser/client.js";
import { browserPolicy } from "./browser.js";

const LIST_PATH = "/Claim/ClaimNotificationListing/CLaimNotification";
const KIND = "claim_notification";
const BOXES = { front: "Front", front_left: "FRONTLEFT", front_right: "FRONTRIGHT", rear: "REAR", rear_left: "REARLEFT", rear_right: "REARRIGHT", roof: "ROOF" };
const compact = (s) => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
class Stop extends Error { constructor(outcome, message) { super(message); this.outcome = outcome; } }

export function parseElement(line) {
  const m = String(line).match(/^\[([\d-]+)\] (\S+) "((?:[^"]|"(?! value=| \(|$| choices:))*)"(?: value="([^"]*)")?(?: \(([a-z,]+)\))?(?: choices: (.*))?$/);
  return m ? { ref: m[1], role: m[2], name: m[3], value: m[4] || "", flags: (m[5] || "").split(",").filter(Boolean), choices: m[6] || "" } : null;
}
const readPage = (snap) => ({
  url: String(snap?.url || ""),
  els: (snap?.frames || []).flatMap((f) => f.elements || []).map(parseElement).filter(Boolean),
  text: squash((snap?.frames || []).map((f) => f.text).join(" ")),
  dialogs: (snap?.dialogs || []).map((d) => squash(d.message)),
});

// The claims of this policy on the listing: number and the day it was notified.
export function listedClaims(text) {
  const claims = [];
  for (const m of text.matchAll(/\b(HCGTMINCLM\d+)\b(?:\s+([A-Z][a-z]{2} \d{1,2} \d{4}))?/g)) {
    const at = m[2] ? new Date(`${m[2]} UTC`) : null;
    claims.push({ no: m[1], day: at && !Number.isNaN(at.getTime()) ? at.toISOString().slice(0, 10) : null });
  }
  return claims;
}

export function tmiClaimTask(agent, task) {
  const id = Number(task?.input?.tmi_card_id);
  return agent?.access?.tmi_claims === true && Number.isInteger(id) && id > 0 ? id : null;
}

export function tmiClaimTool({ agent, cfg, store, task, clientFactory = createBrowserClient, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const cardId = tmiClaimTask(agent, task);
  const conf = browserConfig(cfg);
  const policy = browserPolicy(agent);
  if (!cardId || !conf || !policy.allowedHosts.length || !policy.startUrl) return null;
  const client = clientFactory(conf);
  const id = agent.id;
  const subject = `tmi-card:${cardId}`;
  const listUrl = new URL(LIST_PATH, policy.startUrl).href;
  const act = (body) => client.act(id, { ...body, allowedHosts: policy.allowedHosts });
  const look = async () => readPage(await client.snapshot(id));
  const rpc = async (fn, args) => {
    const { data, error } = await store.client.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  const until = async (test, tries = 10, ms = 1500) => {
    let p = await look();
    for (let i = 0; i < tries && !test(p); i++) { await wait(ms); p = await look(); }
    return p;
  };

  // The login page: user name and password come from the vault, so a person only has to type the captcha.
  async function prepareLogin(p) {
    const pw = p.els.findIndex((e) => e.role === "password");
    const user = p.els.slice(0, Math.max(pw, 0)).reverse().find((e) => e.role === "text");
    if (pw < 0 || !user || !policy.loginCredential) return;
    const cred = await store.credentialForAgent(policy.loginCredential, id);
    for (const [ref, value, field] of [[user.ref, cred.username, "username"], [p.els[pw].ref, cred.secret, "password"]]) {
      await act({ action: "fill_secret", ref, value, field, label: policy.loginCredential, secretHosts: cred.allowed_hosts });
    }
  }

  async function listing(policyNo) {
    await act({ action: "goto", url: listUrl });
    let p = await until((x) => x.els.some((e) => e.name === "Policy_No" || e.role === "password"));
    const box = p.els.find((e) => e.name === "Policy_No");
    if (!box) {
      if (p.els.some((e) => e.role === "password") || !/\/Claim\//i.test(p.url)) {
        await prepareLogin(p).catch(() => {});
        throw new Stop("login", "The TMI portal asks for a new sign-in. A person has to type the captcha in AI OS.");
      }
      throw new Stop("stopped", "The claim list of the TMI portal did not open as usual.");
    }
    const search = p.els.find((e) => e.role === "button" && e.value === "Search");
    if (!search) throw new Stop("stopped", "The search button of the TMI portal was not found.");
    await act({ action: "fill", ref: box.ref, text: policyNo });
    await act({ action: "click", ref: search.ref });
    // the policy no. in the search box is not page text, so seeing it means a row is there
    p = await until((x) => compact(x.text).includes(compact(policyNo)) && x.els.filter((e) => e.name.toUpperCase() === "NOTIFY CLAIM").length === 1, 8);
    if (!compact(p.text).includes(compact(policyNo))) throw new Stop("stopped", `Policy ${policyNo} was not found on the TMI portal. Check the policy no. and whether the policy type is really TMI.`);
    return p;
  }

  async function fillForm(job) {
    const d = job.details;
    const b = job.branch;
    let p = await until((x) => x.els.some((e) => e.name === "NatureOfAccident") && x.els.some((e) => e.name === "WorkshopID"));
    const all = compact(p.text);
    if (!all.includes(compact(job.policy_no)) || !all.includes(compact(job.reg_number))) throw new Stop("stopped", `The TMI form does not show policy ${job.policy_no} and car ${job.reg_number}.`);
    const need = (name) => { const e = p.els.find((x) => x.name === name); if (!e) throw new Stop("stopped", `The field ${name} was not found on the TMI form.`); return e; };
    // the names of date, time and contact change with their content: remember where they are
    const refs = Object.fromEntries(Object.entries({
      nature: "NatureOfAccident", noThird: "No (ISTHIRD_PARTY_LOSS)", state: "ACC_STATE", city: "ACC_CITY", pin: "strAccPinCode", place: "ACC_PLACE", date: "DD/MM/YYYY", time: "HH:MM",
      what: "ACC_REMARKS", notParked: "No (IS_VEHICLE_PARKED)", by: "CLAIM_INTIMATED_BY", byName: "INTIMATOR_NAME", byMobile: "INTIMATOR_MOB_NO", driver: "DRIVER_NAME",
      workshop: "WorkshopID", contact: "DealerContactNo", email: "DealerEmail", office: "intFKICOfcId", submit: "btnsave",
      ...Object.fromEntries(Object.entries(BOXES).map(([k, n]) => [`box_${k}`, n])),
    }).map(([k, n]) => [k, need(n).ref]));
    const at = (k) => p.els.find((e) => e.ref === refs[k]);
    if (!/^submit$/i.test(at("submit").value)) throw new Stop("stopped", "The Submit button of the TMI form looks different.");
    const [y, m, day] = d.accident_date.split("-");
    const want = {
      nature: "Partial Loss", state: d.state, city: d.city, pin: d.pincode, by: "Representative", workshop: b.workshop,
      place: d.place, what: d.description, byName: b.intimator_name, byMobile: b.intimator_mobile, driver: d.driver_name, contact: b.contact, email: b.email,
      date: `${day}/${m}/${y}`, time: d.accident_time,
    };
    const office = at("office");
    if (/^select/i.test(office.value)) {
      const choices = [...office.choices.matchAll(/"([^"]+)"/g)].map((x) => x[1]).filter((x) => !/^select/i.test(x));
      if (choices.length !== 1) throw new Stop("stopped", "The insurer's office has to be chosen by hand on the TMI portal.");
      want.office = choices[0];
    } else want.office = office.value;

    for (const k of ["nature", "state", "city", "pin", "by", "workshop", "office"]) {
      if (at(k).value === want[k] && !["city", "pin"].includes(k)) continue;
      await act({ action: "select", ref: refs[k], value: want[k] }).catch((err) => { throw err.status === 409 ? err : new Stop("stopped", `The TMI portal did not take "${want[k]}": ${squash(err.message).slice(0, 200)}`); });
    }
    for (const k of ["place", "what", "byName", "byMobile", "driver", "contact", "email"]) if (at(k).value !== want[k]) await act({ action: "fill", ref: refs[k], text: want[k] });
    for (const k of ["noThird", "notParked"]) await act({ action: "fill", ref: refs[k], text: "checked" });
    for (const k of Object.keys(BOXES)) await act({ action: "fill", ref: refs[`box_${k}`], text: d.damage.includes(k) ? "checked" : "unchecked" });
    // The calendars blank or change a typed value when they close, unless they
    // have taken it in (date: any key) or are already closed (time: Escape first).
    await act({ action: "fill", ref: refs.date, text: want.date });
    for (const key of ["End", "Tab"]) await act({ action: "press", key });
    await act({ action: "click", ref: refs.time });
    await act({ action: "press", key: "Escape" });
    await act({ action: "fill", ref: refs.time, text: want.time });
    await act({ action: "press", key: "Tab" });
    await act({ action: "click", ref: refs.place });
    await wait(800);

    p = await look();
    const wrong = Object.entries(want).filter(([k, v]) => squash(at(k)?.value) !== squash(v).slice(0, 60).trim()).map(([k]) => k);
    for (const k of ["noThird", "notParked"]) if (!at(k)?.flags.includes("checked")) wrong.push(k);
    for (const k of Object.keys(BOXES)) if (!!at(`box_${k}`)?.flags.includes("checked") !== d.damage.includes(k)) wrong.push(k);
    if (at("submit")?.name !== "btnsave") wrong.push("submit");
    if (wrong.length) throw new Stop("stopped", `The TMI form did not keep these fields: ${wrong.join(", ")}. Nothing was submitted.`);
    return refs.submit;
  }

  async function run() {
    const job = await rpc("bodyshop_tmi_intimation_job", { p_card_id: cardId, p_task: task.id });
    if (!job?.ok) throw new Stop("stopped", job?.error || "The car could not be loaded.");
    let p = await listing(job.policy_no);
    const before = listedClaims(p.text);
    const recent = before.find((c) => !c.day || c.day >= job.details.accident_date);
    if (recent) throw new Stop("stopped", `The TMI portal already shows claim ${recent.no}${recent.day ? ` of ${recent.day.split("-").reverse().join("/")}` : ""} for this policy. If it is for this accident, enter that number on the car.`);
    const links = p.els.filter((e) => e.name.toUpperCase() === "NOTIFY CLAIM");
    if (links.length !== 1) throw new Stop("stopped", `The TMI portal shows ${links.length} "Notify Claim" buttons for this policy; exactly one is expected.`);
    await act({ action: "click", ref: links[0].ref });
    const submit = await fillForm(job);

    const entry = await store.txnStart({ agent_id: id, task_id: task.id, approval_id: null, subject, kind: KIND, detail: { reg: job.reg_number } });
    if (!entry) throw new Stop("unsure", "Submit was already pressed once for this car. Check the TMI portal.");
    let no = null;
    let said = "";
    try {
      await act({ action: "click", ref: submit });
      const known = new Set(before.map((c) => c.no));
      // Only the portal's own success message, or this policy's row, names OUR
      // claim: the list shown afterwards can hold the claims of other cars.
      const fresh = (x) => [x.text, ...x.dialogs].map((t) => t.match(/Notification No\.?[\s:-]*(HCGTMINCLM\d+)/i)?.[1].toUpperCase()).find((n) => n && !known.has(n)) || null;
      p = await until((x) => fresh(x), 12);
      no = fresh(p);
      said = [...p.dialogs, ...(p.text.match(/(Please (?:select|enter|provide)[^.]{3,80}\.|[^.]{0,60}\bnot (?:allowed|valid)[^.]{0,60}\.)/gi) || [])].join(" ").slice(0, 200);
      if (!no) {
        p = await listing(job.policy_no);
        const row = new RegExp(`${job.policy_no.replace(/[^0-9A-Za-z]/g, "\\$&")}\\s+(HCGTMINCLM\\d+)\\b`, "gi");
        const mine = [...p.text.matchAll(row)].map((m) => m[1].toUpperCase()).filter((n) => !known.has(n));
        if (mine.length === 1) no = mine[0];
      }
    } catch (err) { said = `${said} ${squash(err.message)}`.trim(); }
    await store.txnFinish(entry.id, no ? "done" : "unknown", { reg: job.reg_number, ...(no ? { claim_no: no } : { said }) }).catch(() => {}); // a number that was seen is never lost to a logging error
    if (!no) throw new Stop("unsure", `Submit was pressed, but no new claim number was seen on the TMI portal.${said ? ` It said: ${said}` : ""} Check there before anything is filed again.`);
    return no;
  }

  return {
    name: "file_tmi_claim",
    description: "Files the claim intimation of this task's car on the TMI portal and saves the claim number on the repair card. Takes no input. Call it once.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
    operation: "browser_act",
    activity: () => `file the TMI claim of card ${cardId}`,
    async execute() {
      let outcome, no = null, note = null;
      try { no = await run(); outcome = "filed"; } catch (err) {
        outcome = err instanceof Stop ? err.outcome : err.status === 409 ? "busy" : "stopped";
        note = err.status === 409 ? "A person is using the browser." : squash(err.message).slice(0, 480);
      }
      try {
        const r = await rpc("bodyshop_tmi_intimation_finish", { p_card_id: cardId, p_task: task.id, p_outcome: outcome, p_claim_no: no, p_note: note });
        if (outcome === "filed") return { content: `Filed. Claim number ${no}. ${r?.saved ? "It is saved on the repair card." : r?.why ? "It could NOT be written on the repair card; staff must type it there." : "The card already had a claim number, which was kept."}` };
        return { content: `${note} (${r?.outcome || outcome})${outcome === "login" || outcome === "busy" ? " The car is tried again by itself afterwards." : " Staff see this on the car in step 3."}`, is_error: outcome !== "login" && outcome !== "busy" };
      } catch (err) {
        return { content: `${no ? `FILED with claim number ${no}, but` : `${note} Also,`} the result could not be saved on the car: ${err.message}. Report this; do not call the tool again.`, is_error: true };
      }
    },
  };
}
