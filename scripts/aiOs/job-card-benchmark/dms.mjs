// Stand-in for the browser host + Tata workshop DMS. Layout and names from real production snapshots.
import http from "node:http";
const TOP = ["img:Siebel Workshop", "link:", "menuitem:Settings", "menuitem:Record", "menuitem:Share", "button:Advanced Options", "search:Search Text Box", "menuitem:New Query", "menuitem:Execute Query", "menuitem:Site Map", "menuitem:How Do I...", "menuitem:Tasks", "menuitem:Report(s)"];
const TABS = ["eLearning", "Home", "Contacts", "Accounts", "Activities", "Vehicles", "Service History", "Partner Alerts", "Service Request", "Administration", "Assets"];
const pad = (n) => String(n).padStart(2, "0");
const parse = (s) => { const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d?):(\d\d)(?::\d\d)? (AM|PM)$/i.exec(String(s).trim()); return m ? Date.UTC(+m[3], m[2] - 1, +m[1], (+m[4] % 12) + (/pm/i.test(m[6]) ? 12 : 0), +m[5]) : null; };
const fmt = (t) => { const d = new Date(t), h = d.getUTCHours(); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(h % 12 || 12)}:${pad(d.getUTCMinutes())} ${h < 12 ? "AM" : "PM"}`; };
const CELLS = ["TEST", "CUSTOMER", "1_s_3_l_TM_Coupon_No_", "Personal", "Jaipur-MbtPlt-500A840 Oct-18 Rate List", "1_s_3_l_TM_Revisit_Reason", "THE TEST INSURANCE CO. LTD", "1_s_3_l_Customer_Contact", "A6_3000840", "1_s_3_l_Gate_In_Date_Time", "61,250", "Not Required", "A6_3000841", "SPARES PRICE LIST FOR TEST", "1_s_3_l_Assigned_To", "Workshop"];
export function createDms({ kind, car, srs, now, lists, gateInEditable, unsorted, interruptAt = 0 }) {
  const host = kind === "EV" ? "evcarsdms" : "carsdms"; const base = `https://${host}.inservices.tatamotors.com/siebel/app/workshop/enu`;
  const S = { open: false, signedIn: false, view: "blank", q: {}, rows: [], sel: null, cur: null, focus: null, dialogs: [], els: [], dirty: null, newSr: 0, newJc: 0, saves: 0, acts: [], seq: 90000, errors: [] };
  const start = Date.now(); const clock = () => parse(now) + (Date.now() - start);
  const alert = (m, a = "accepted") => { S.dialogs.push({ action: a, message: m, type: "alert", at: new Date().toISOString() }); S.errors.push(m); };
  const url = () => S.view === "login" ? `${base}?SWECmd=Start` : S.view === "home" ? `${base}?SWECmd=GotoView&SWEView=Auto+Home+Page+View+(SDW)` : S.view === "sr" ? `${base}?SWECmd=GotoView&SWEView=eAuto+SR+Detail+View&SWERowId0=${S.cur?.id}` : `${base}?SWECmd=GotoView&SWEView=Service+Request+Screen+Dealer+Homepage+View`;
  const title = () => ({ login: "Siebel eDealer Login", home: "Siebel eDealer Home", srhome: "Service Requests Home", list: `Service Request Field Service Details: ${S.sel?.no || ""}`, sr: `Service Request: ${S.cur?.no || ""}` })[S.view] || "";
  function build() {
    const E = []; const T = []; const add = (role, name, o = {}) => E.push({ role, name, ...o });
    if (S.view === "blank" || S.view === "login") { if (S.view === "login") { add("textbox", "User ID"); add("password", "Password"); add("button", "Login"); } return { E, T }; }
    TOP.forEach((x) => { const [r, n] = x.split(":"); add(r, n); });
    TABS.forEach((t) => { add("tab", t + ((t === "Home" && S.view === "home") || (t === "Service Request" && S.view !== "home") ? " Selected" : ""), { go: t }); add("presentation", t); });
    T.push(`Active Position : ${kind === "EV" ? "TPEM" : "PCBU"}-Ser-N4-RJ-500A840-Jaipur-DSvAdv ${TABS.join(" ")}`);
    if (S.view === "home") { T.push("Welcome Back SERVICE ADVISOR of FIRST MOBITAL PVT. LTD.. Dealer Alerts 329 BTST Recv. Pending"); return { E, T }; }
    const query = () => { for (const f of ["SR #", "SR Date", "Service Type", "Chassis No", "Registration No.", "Account", "First Name", "Last Name", "Status"]) add(["Service Type", "Status"].includes(f) ? "combobox" : "text", f, { q: f, value: S.q[f] || "" }); add("button", "Search:Go", { do: "go" }); };
    if (S.view === "srhome" || S.view === "list") {
      add("tab", "Service Requests Home"); add("tab", "Service Request List");
      query(); T.push("Search SR # SR Date Service Type Chassis No Registration No. Account First Name Last Name Status Search Go");
      if (S.view === "srhome") { add("combobox", "SR Type"); add("text", "Current Kms"); add("text", "Booked For Date/Time"); add("text", "Assigned To"); add("text", "Registration No."); add("button", "Add:Add & Go", { do: "addgo" }); T.push("Add SR Type Current Kms Booked For Date/Time Assigned To Registration No. Add & Go"); }
      else {
        add("button", "Service Requests:Menu"); add("button", "Service Requests:New", { do: "newsr" }); add("button", "Service Requests:Query"); 
        T.push(`Service Requests ${S.rows.length ? `${(S.top || 0) + 1} - ${Math.min((S.top || 0) + 10, S.rows.length)} of ${S.rows.length > (S.top || 0) + 10 ? `${(S.top || 0) + 10}+` : S.rows.length}` : "No Records"} SR # | SR Date | SR Type | Status | Registration No. | Chassis No. | Current KM | Mode | Pickup & Drop${kind === "EV" ? " | Job Card #" : ""}`);
        const top = S.top || 0; 
        S.rows.slice(top, top + 10).forEach((r) => {
          if (r.isNew) { for (const [f, k] of [["Mode", "mode"], ["Service Type", "type"], ["Pickup & Drop", "pickup"]]) add("combobox", f, { rec: r, f: k, lov: 1, value: r[k] }); add("text", "Chassis No.", { rec: r, f: "chassis", value: r.chassis }); add("text", "Current KM", { rec: r, f: "km", value: r.km }); add("text", "Registration No.", { value: r.reg, ro: 1 }); return; }
          add("gridcell", r.no, { row: r }); add("link", r.no, { open: r }); if (kind === "EV" && r.jc) add("link", r.jc.no); add("gridcell", `${fmt(r.date)} ${r.type} ${r.status}`, { row: r }); add("gridcell", r.reg, { row: r }); add("gridcell", r.chassis, { row: r });
          if (unsorted) for (const c of CELLS) add("gridcell", c, { row: r }); // as many cells as a real row has
          T.push(`${unsorted ? CELLS.join(" ") + " " : ""}${r.no} | ${fmt(r.date)} | ${r.type} | ${r.status} | ${r.reg} | ${r.chassis} | ${r.km} | ${r.mode} | ${r.pickup}${kind === "EV" ? ` | ${r.jc?.no || ""}` : ""}`);
        });
        if (top + 10 < S.rows.length) { add("span", "Next record set", { page: top + 10 }); add("span", "Last record set", { page: S.rows.length - 10 }); } if (top) { add("span", "First record set", { page: 0 }); add("span", "Previous record set", { page: Math.max(0, top - 10) }); }
        const s = S.sel; add("button", "Job Card:New Job Card", { do: "newjc", dis: !s || s.isNew });
        T.push(`Customer Complaints ${s?.complaints?.length ? `1 - 1 of 1 Customer Voice Customer Complaint Code ${s.complaints.map((c) => c.code).join(" ")}` : "No Records"} Job Card ${s?.jc ? "1 - 1 of 1" : "No Records"} New Job Card Estimate Job Card # Total Job Hours Initial Delivery Estimate ${s?.jc ? `${s.jc.no} 2 ${fmt(s.jc.created)}` : ""}`);
      }
      return { E, T };
    }
    const r = S.cur; const f = (name, k, o = {}) => add(o.lov ? "combobox" : "text", name, { rec: r, f: k, value: r[k] || "", ...o });
    add("text", "SR #", { value: r.no, ro: 1 }); add("text", "SR Date", { value: fmt(r.date), ro: 1 }); f("Service Type", "type", { lov: 1 }); f("Status", "status", { ro: 1 }); f("Mode", "mode", { lov: 1 });
    add("text", "Registration No.", { value: r.reg, ro: 1 }); add("text", "Chassis No.", { value: r.chassis, ro: 1 }); add("text", "Account", { value: "CUSTOMER", ro: 1 });
    f("Current KM", "km"); f("Pickup & Drop", "pickup", { lov: 1 }); f("SA Attended Date/Time", "sa"); f("Gate In Date/Time", "gate", { ro: !gateInEditable }); f("Labour Rate List", "labour"); f("Parts Price List", "parts");
    add("button", "Service Requests:Query"); add("button", "Customer Complaints:New", { do: "newcc" });
    r.complaints.forEach((c) => { add("text", "Complaint Code", { rec: c, f: "code", value: c.code }); add("text", "Complaint Description", { value: c.code === "ACR" ? "Accident Repairs" : "", ro: 1 }); });
    add("button", "Job Card:New Job Card", { do: "newjc" });
    if (r.jc) { add("link", r.jc.no); add("text", "Created Date/Time", { value: fmt(r.jc.created), ro: 1 }); add("text", "Initial Delivery Estimate", { rec: r.jc, f: "delivery", value: r.jc.delivery || "" }); add("checkbox", "Freeze Initial Estimate"); }
    T.push(`Service Request ${r.no} Customer Complaints New ${r.complaints.length ? r.complaints.map((c) => `${c.code} ${c.code === "ACR" ? "Accident Repairs" : ""}`).join(" ") : "No Records"} Job Card New Job Card ${r.jc ? `Job Card # ${r.jc.no} Created ${fmt(r.jc.created)} Initial Delivery Estimate ${r.jc.delivery || ""} Freeze Initial Estimate` : "Job Card list: No Records"}`);
    return { E, T };
  }
  const snap = () => { const { E, T } = build(); S.els = E; return { url: url(), title: title(), pages: 1, dialogs: S.dialogs.slice(-3), ...(pageData().length ? { lists: pageData() } : {}), frames: [{ frame: 0, url: url(), text: T.join(" "), elements: E.map((e, i) => `[0-${i + 1}] ${e.role} "${e.name}"${e.value ? ` value="${e.role === "password" ? "••••" : e.value}"` : ""}${e.ro || e.dis || S.focus === i ? ` (${[e.dis ? "disabled" : "", e.ro ? "readonly" : "", S.focus === i ? "focused" : ""].filter(Boolean).join(",")})` : ""}`) }] }; };
  // The same lists as browser-host/src/lists.js reads from the real page.
  const pageData = () => {
    if (S.view !== "list" && S.view !== "sr") return [];
    const top = S.top || 0, here = S.view === "list" ? S.rows.slice(top, top + 10) : [], n = S.rows.length, s = S.view === "sr" ? S.cur : S.sel;
    const srLabels = { SR_Number: "SR #", Service_Type: "Service Type", Serial_Number: "Chassis No./ Registration No.", TM_Registration_Number: "Registration No.", Status: "Status", Created: "SR Created Date/Time", ...(kind === "EV" ? { TM_Job_Card__: "Job Card #" } : {}) };
    const own = (name, labels, rows) => ({ name, title: name, counter: rows.length ? `1 - ${rows.length} of ${rows.length}` : "No Records", labels, rows: rows.map((cells, k) => ({ selected: !k, cells })), more: false, before: false });
    return [
      ...(S.view === "list" ? [{ name: "Service Requests", title: "Service Requests List Applet", counter: n ? `${top + 1} - ${Math.min(top + 10, n)} of ${n > top + 10 ? `${top + 10}+` : n}` : "No Records", labels: srLabels, more: top + 10 < n, before: top > 0,
        rows: here.map((r) => ({ selected: r === S.sel, cells: { SR_Number: r.no, Service_Type: r.type, Serial_Number: r.chassis, TM_Registration_Number: r.reg, Status: r.status, Created: fmt(r.date), ...(kind === "EV" ? { TM_Job_Card__: r.jc?.no || "" } : {}) } })) }] : []),
      own("Customer Complaints", { TM_Customer_Voice: "Customer Voice", Code: "Customer Complaint Code" }, (s?.complaints || []).map((c) => ({ TM_Customer_Voice: "", Code: c.code }))),
      own("Job Card", { Order_Number: "Job Card #", Created: "Created Date/Time" }, s?.jc ? [{ Order_Number: s.jc.no, Created: fmt(s.jc.created) }] : []),
    ];
  };
  const el = (ref) => { const e = S.els[Number(String(ref).split("-")[1]) - 1]; if (!e || !/^0-\d+$/.test(ref)) throw Object.assign(new Error("That element is gone (the page changed). Take a new snapshot."), { status: 400 }); return e; };
  const stale = () => { S.els = []; S.focus = null; };
  const OPT = { type: ["Accident", "Paid Service", "Free Service", "Running Repair"], mode: ["Workshop", "Home Visit"], pickup: ["Not Required", "Required"] };
  function put(e, v) {
    if (e.ro || e.dis) throw Object.assign(new Error(`"${e.name}" is read-only.`), { status: 400 });
    if (e.q) { S.q[e.q] = v; return; }
    if (!e.rec) return;
    if ((e.f === "sa" || e.f === "gate") && v) { const t = parse(v); if (!t) { alert(`Invalid date/time "${v}". Use dd/mm/yyyy hh:mm AM/PM (SBL-DAT-00359)`); return; } if (t > clock() + 60_000) { alert(`${e.name} cannot be later than ${fmt(clock())} (SBL-EXL-00151)`); return; } }
    if (e.f === "delivery" && v && !parse(v)) { alert("Invalid date/time (SBL-DAT-00359)"); return; }
    if (e.f === "code" && v !== "ACR") { alert(`"${v}" is not a complaint code (SBL-DAT-00225)`); return; }
    if (e.f === "labour" && v !== lists.labour || e.f === "parts" && v !== lists.parts) { alert(`"${v}" is not in the price list (SBL-DAT-00225)`); return; }
    (e.rec.pend ||= {})[e.f] ??= e.rec[e.f] ?? ""; e.rec[e.f] = v; S.dirty = e.rec;
    if (e.f === "chassis" && v === car.chassis) e.rec.reg = car.reg;
  }
  function act(b) {
    S.acts.push(`${b.action} ${b.ref ? `"${S.els[Number(String(b.ref).split("-")[1]) - 1]?.name || b.ref}"` : ""}${b.text || b.value || b.key || (/SWECmd=\w+/.exec(b.url || "") || [""])[0] || ""}`);
    const out = (o = {}) => ({ url: url(), title: title(), dialogs: S.dialogs.splice(0), ...o });
    if (interruptAt && S.acts.length === interruptAt) { 
      // What was not saved is gone, as after a reload: typed values, a new row, an empty complaint line.
      for (const x of [...srs, ...srs.flatMap((s) => [...s.complaints, ...(s.jc ? [s.jc] : [])])]) { for (const [k, v] of Object.entries(x.pend || {})) x[k] = v; delete x.pend; }
      for (const s of srs) s.complaints = s.complaints.filter((c) => c.code);
      for (const r of srs.filter((x) => x.isNew)) srs.splice(srs.indexOf(r), 1);
      S.rows = S.rows.filter((r) => srs.includes(r)); S.view = "home"; S.dirty = null; stale(); throw Object.assign(new Error("Timeout 30000ms exceeded: the page was loaded again"), { status: 504 }); } // the DMS drops to its home page once
    switch (b.action) {
      case "goto": if (/Logoff/.test(b.url)) { S.signedIn = false; S.view = "login"; stale(); return out({ data: { signedOut: true } }); } S.view = S.signedIn ? "home" : "login"; stale(); return out(S.signedIn ? { data: { signedIn: true } } : {});
      case "login": if (S.signedIn) return out({ note: "Already signed in.", data: { signedIn: true } }); S.signedIn = true; S.view = "home"; stale(); return out({ data: { signedIn: true, sessionWarning: false } });
      case "siebel": {
        const bad = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
        if (!S.signedIn) bad("not signed in");
        if (b.step === "screen") { S.view = "srhome"; stale(); }
        else if (b.step === "search") { S.q = { ...b.fields }; search(out); }
        else if (b.step === "next") { if ((S.top || 0) + 10 >= S.rows.length) bad("There is no next page."); S.top = (S.top || 0) + 10; S.sel = S.rows[S.top]; stale(); }
        else if (b.step === "select") { const r = S.rows.slice(S.top || 0, (S.top || 0) + 10).find((x) => x.no === b.value); if (!r) bad("That row was not found."); S.sel = r; stale(); }
        else if (b.step !== "read") bad("Unknown step.");
        return out({ data: { view: title(), lists: [], ...(b.all ? { all: pageData() } : {}) } });
      }
      case "wait": return out(); case "scroll": return out();
      case "back": S.view = S.view === "sr" ? "list" : "srhome"; stale(); return out();
      case "fill": { const e = el(b.ref); put(e, b.text); S.focus = S.els.indexOf(e); return out(); }
      case "select": case "lov_pick": { const e = el(b.ref); const o = OPT[e.f]; if (o && !o.includes(b.value)) throw Object.assign(new Error(`"${b.value}" is not offered. Choices: ${o.join(", ")}`), { status: 400 }); if (!e.lov && b.action === "lov_pick" && !e.q) throw Object.assign(new Error(`"${e.name}" has no pick list; type the value.`), { status: 400 }); put(e, b.value); return out(); }
      case "press": {
        if (/^enter$/i.test(b.key) && S.focus != null && S.els[S.focus]?.q) return search(out);
        if (/^escape$/i.test(b.key)) { const r = S.dirty; if (r?.isNew) { srs.splice(srs.indexOf(r), 1); S.rows = S.rows.filter((x) => x !== r); } else if (r?.pend) { for (const [k, v] of Object.entries(r.pend)) r[k] = v; delete r.pend; } S.dirty = null; stale(); return out(); }
        if (/^control\+s$/i.test(b.key)) {
          const r = S.dirty; if (!r) return out();
          if (r.isNew) { if (!r.mode || !r.type || !r.pickup || !r.chassis || !r.km) { alert("Required field is empty (SBL-DAT-00498)"); return out(); } r.isNew = false; r.no = `SR-MbtPlt/JP9-${++S.seq}`; r.date = clock(); r.status = "Open"; }
          if (r.pend && "sa" in r.pend) r.saSaved = true;
          for (const x of [...srs, ...srs.flatMap((s) => [...s.complaints, ...(s.jc ? [s.jc] : [])])]) { if (x.pend && "sa" in x.pend) x.saSaved = true; delete x.pend; }
          S.saves++; S.dirty = null; return out();
        }
        return out();
      }
      case "click": {
        const e = el(b.ref); if (e.dis) return out({ note: `"${e.name}" is disabled.` });
        if (e.go === "Service Request") { S.view = S.view === "home" ? "srhome" : S.view === "sr" ? "srhome" : S.view; stale(); return out(); }
        if (e.go) { S.view = "home"; stale(); return out(); }
        if (e.page != null) { S.top = e.page; stale(); return out(); }
        if (e.open) { S.cur = S.sel = e.open; S.view = "sr"; stale(); return out(); }
        if (e.row) { S.sel = e.row; stale(); return out(); }
        if (e.do === "go") return search(out);
        if (e.do === "newsr") { S.newSr++; const r = { id: `N${S.newSr}`, isNew: true, no: "", date: clock(), type: "", status: "", reg: "", chassis: "", km: "", mode: "", pickup: "", complaints: [] }; srs.unshift(r); S.rows.unshift(r); S.top = 0; S.sel = S.dirty = r; stale(); return out(); }
        if (e.do === "newcc") { const c = { code: "" }; S.cur.complaints.push(c); S.dirty = c; stale(); return out(); }
        if (e.do === "newjc") {
          S.newJc++; const r = S.view === "sr" ? S.cur : S.sel; stale();
          const miss = [!r.saSaved && "SA Attended Date/Time", !r.labour && "Labour Rate List", !r.parts && "Parts Price List", !r.complaints.some((c) => c.code) && "Customer Complaints", kind === "PV" && !r.gate && "Gate In Date/Time", !r.km && "Current KM"].filter(Boolean);
          if (S.dirty || Object.keys(r.pend || {}).length) { alert("The record has changes that are not saved (SBL-DAT-00393)"); return out(); }
          if (miss.length) { alert(`Fields are missing: ${miss.join(", ")} (SBL-EXL-00151)`); return out(); }
          const want = ["Please click on Estimate button to get the Parts and labor Estimates", "SR changes are not allowed after job card creation"];
          for (const m of want) S.dialogs.push({ type: "confirm", action: (b.dialogTexts || []).some((t) => m.includes(t)) ? "accepted" : "dismissed", message: m, at: new Date().toISOString() });
          if (r.jc) { S.errors.push("SECOND JOB CARD"); return out(); }
          r.jc = { no: `JC-MbtPlt-JP${kind === "EV" ? 2 : 1}-2627-0999${S.newJc}1`, created: clock(), delivery: "" }; return out();
        }
        S.focus = S.els.indexOf(e); return out();
      }
      default: throw Object.assign(new Error(`unknown action ${b.action}`), { status: 400 });
    }
  }
  function search(out) {
    const q = S.q; const d = /^>=\s*(\d\d\/\d\d\/\d{4})$/.exec(q["SR Date"] || "");
    S.rows = srs.filter((r) => !r.isNew && (!q["Registration No."] || r.reg === q["Registration No."].trim()) && (!q["Chassis No"] || r.chassis === q["Chassis No"].trim()) && (!q["SR #"] || r.no === q["SR #"].trim()) && (!d || r.date >= parse(`${d[1]} 12:00 AM`))); if (!unsorted) S.rows.sort((a, b) => b.date - a.date); S.top = 0;
    S.sel = S.rows[0] || null; S.view = "list"; S.q = {}; stale(); return out();
  }
  const srv = http.createServer((req, res) => { let t = ""; req.on("data", (c) => { t += c; }); req.on("end", () => {
    const op = req.url.split("?")[0].split("/").pop(); const b = t ? JSON.parse(t) : {}; let code = 200; let o;
    try {
      if (op === "status") o = { open: S.open, signedIn: S.signedIn, controller: "agent", url: url() };
      else if (op === "open") { S.open = true; o = b.url ? act({ action: "goto", url: b.url }) : { url: url(), title: title() }; }
      else if (op === "snapshot") o = snap();
      else if (op === "describe") { if (!S.els.length) snap(); const e = el(b.ref); const inp = ["text", "textbox", "combobox", "password", "search", "checkbox"].includes(e.role); o = { tag: inp ? "input" : e.role === "tab" ? "li" : "button", type: e.role === "checkbox" ? "checkbox" : inp ? "text" : "", role: e.role, name: e.name.replace(/ Selected$/, " Selected"), password: e.role === "password", editable: inp, readonly: !!e.ro, toggle: e.role === "checkbox" }; }
      else if (op === "act") { S.open = true; if (b.ref && !S.els.length) snap(); o = act(b); }
      else o = { ok: true };
    } catch (e) { code = e.status || 500; o = { error: e.message }; }
    res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); }); });
  return { S, srs, srv, listen: () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv.address().port}`))) };
}
export { parse, fmt };
