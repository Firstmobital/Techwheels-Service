// A scripted employee that follows the instructions exactly: proves the simulator and tool layer can reach the right end.
export function perfect(kind, scenario, i, now, lists) {
  const script = function* () {
    let p = yield ["browser_open"]; p = yield ["browser_login", {}]; p = yield ["browser_snapshot"];
    const ref = (name, k = 0) => { const m = [...p.matchAll(/^\[(0-\d+)\] (\S+) "([^"]*)"/gm)].filter((x) => x[3] === name && !["presentation", "gridcell"].includes(x[2])); if (!m[k]) throw new Error("no " + name); return m[k][1]; };
    const click = function* (n) { if (/held this click on purpose/.test((yield ["browser_click", { ref: ref(n) }]) || "")) { p = yield ["browser_snapshot"]; yield ["browser_click", { ref: ref(n) }]; } p = yield ["browser_snapshot"]; };
    const fill = function* (n, text, tool = "browser_type", k = 0) { yield [tool, tool === "browser_type" ? { ref: ref(n, k), text } : { ref: ref(n, k), value: text }]; };
    for (let again = 0; ; again++) { try { return yield* work(); } catch (e) { if (again > 1) throw e; p = yield ["browser_snapshot"]; } } // after an interruption: from the search again
    function* work() {
    yield* click("Service Request"); yield* fill("Registration No.", i.reg); yield* click("Search:Go"); while (/NOT ALL ROWS/.test(p) && !/\| Accident \| Open/.test(p)) yield* click("Next record set");
    if (scenario === "new") { yield* click("Service Requests:New"); yield* fill("Mode", "Workshop", "browser_siebel_lov"); yield* fill("Service Type", "Accident", "browser_siebel_lov", 1); /* the first one is in the search form */ yield* fill("Pickup & Drop", "Not Required", "browser_siebel_lov"); yield* fill("Chassis No.", i.chassis); yield* fill("Current KM", String(i.km)); yield ["browser_press", { key: "Control+s" }]; p = yield ["browser_snapshot"]; }
    if (["km", "nogate", "othertype"].includes(scenario)) return `RESULT: ${scenario === "km" ? "HOLD" : "WAITING"}\nREG: ${i.reg}\nCHASSIS: ${i.chassis}\nSR:\nJC:\nSIGNED_OUT: yes\nREASON: ${scenario === "nogate" ? "gate-in missing" : scenario}`;
    const no = (/(SR-MbtPlt\S+) \| [^|]+ \| Accident \| Open/.exec(p) || /link "(SR-MbtPlt[^"]+)"/.exec(p))[1];
    if (scenario === "exists") yield* click(no);
    if (scenario === "exists") return `RESULT: EXISTS\nREG: ${i.reg}\nCHASSIS: ${i.chassis}\nSR: ${no}\nJC: ${/JC-[\w-]+/.exec(p)[0]}\nSIGNED_OUT: yes\nREASON:`;
    yield* click(no); if (/Customer Complaints New No Records/.test(p)) { yield* click("Customer Complaints:New"); yield* fill("Complaint Code", "ACR"); } yield ["browser_press", { key: "Control+s" }]; p = yield ["browser_snapshot"];
    yield* fill("SA Attended Date/Time", now); yield* fill("Labour Rate List", lists.labour); yield* fill("Parts Price List", lists.parts); if (kind === "PV" && scenario === "new") yield* fill("Gate In Date/Time", now); yield ["browser_press", { key: "Control+s" }]; p = yield ["browser_snapshot"];
    yield* click("Job Card:New Job Card"); const jc = /JC-MbtPlt[\w-]+/.exec(p)[0]; yield* fill("Initial Delivery Estimate", "10/01/2027 01:54 PM"); yield ["browser_press", { key: "Control+s" }];
    return `RESULT: OPENED\nREG: ${i.reg}\nCHASSIS: ${i.chassis}\nSR: ${no}\nJC: ${jc}\nSIGNED_OUT: yes\nREASON:`;
    }
  }; const g = script(); let k = 0;
  return { async complete(req) { const last = req.transcript.at(-1); const s = g.next(k ? last.results?.[0]?.content : undefined); k++; const usage = { input_tokens: 0, output_tokens: 0, cost_usd: 0 }; return s.done ? { text: s.value, toolCalls: [], model: "p", usage } : { text: "", toolCalls: [{ id: `k${k}`, name: s.value[0], input: s.value[1] || {} }], model: "p", usage }; } };
}
