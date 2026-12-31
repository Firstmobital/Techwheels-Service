// Makes cases.json: the two production employees and, for each, the last task Cursor finished with "RESULT: OPENED".
// Only reads. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. EV_REG / PV_REG choose a car.
import fs from "node:fs";
const E = process.env; const IDS = { EV: "e7a0c0de-0310-4000-a000-000000000001", PV: "e7a0c0de-0322-4000-a000-000000000001" };
const get = async (q) => {
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/${q}`, { headers: { apikey: E.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${E.SUPABASE_SERVICE_ROLE_KEY}` } });
  if (!r.ok) throw new Error(`${r.status} for ${q.split("?")[0]}`);
  return r.json();
};
const agents = {}; const tasks = {};
for (const [k, id] of Object.entries(IDS)) {
  [agents[k]] = await get(`ai_control_agent_registry?id=eq.${id}&select=id,name,provider,instructions,access,tools,approval_required,role,department`);
  const reg = E[`${k}_REG`]; const all = await get(`ai_os_tasks?agent_id=eq.${id}&status=eq.completed&select=title,instruction,input,output&order=finished_at.desc&limit=200`);
  tasks[k] = all.find((t) => String(t.output).includes("RESULT: OPENED") && (!reg || t.input?.reg === reg));
  if (!tasks[k]) throw new Error(`no finished ${k} job card found`);
  console.log(k, "instructions", agents[k].instructions.length, "characters; car", tasks[k].input.reg);
}
fs.writeFileSync(`${E.OUT || "."}/cases.json`, JSON.stringify({ agents, tasks }), { mode: 0o600 });
