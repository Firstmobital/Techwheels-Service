// Tools of the EV / PV estimate employees (DBL-0328): one car per task, all photos seen before saving, no approval tool.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import jpeg from "jpeg-js";
import { bodyshopEstimateTools } from "../src/tools/bodyshopEstimate.js";

const task = { id: "t-1", input: { bodyshop_estimate_id: 7 } };
const jpg = (w, h) => jpeg.encode({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) }, 80).data;
const car = {
  ok: true, vehicle_kind: "EV", car: { reg: "RJ00XX0000" }, voice: { status: "done", text: "front bumper broken" }, staff_note: null, earlier_lines: [],
  photos: [{ no: 1, slot: "front", bucket: "autodoc", path: "a" }, { no: 2, slot: "damage1", bucket: "autodoc", path: "b" }, { no: 3, slot: null, bucket: "autodoc", path: "c" }],
  video: { bucket: "autodoc", path: "v", seconds: 3 },
};
function fakeStore(read = car, files = { a: jpg(2000, 1000), b: jpg(40, 30), c: jpg(40, 30) }, drive = {}) {
  const calls = [];
  return {
    calls,
    client: {
      rpc: async (fn, args) => {
        calls.push([fn, args]);
        return { data: fn.endsWith("task_read") ? read : { ok: true, totals: { total: 118, missing_rates: 0 } }, error: null };
      },
      functions: { invoke: async (fn, { body }) => {
        calls.push([fn, { p_task_id: body.task_id }]);
        return drive[body.path] ? { data: new Blob([drive[body.path]]), error: null }
          : { data: null, error: Object.assign(new Error("non-2xx"), { context: new Response(JSON.stringify({ error: "The file is gone." }), { status: 404 }) }) };
      } },
      storage: { from: () => ({ download: async (p) => (files[p] ? { data: new Blob([files[p]]), error: null } : { data: null, error: { message: "not found" } }) }) },
    },
  };
}
const tools = (store, t = task) => Object.fromEntries(bodyshopEstimateTools({ store, task: t }).map((x) => [x.name, x]));
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("only a task with an estimate gets the tools, and none of them approves", () => {
  assert.deepEqual(tools(fakeStore(), { id: "x", input: {} }), {});
  assert.deepEqual(tools(fakeStore(), { id: "x", input: { bodyshop_estimate_id: "7 or 1=1" } }), {});
  assert.deepEqual(Object.keys(tools(fakeStore())), ["read_estimate_car", "see_estimate_pictures", "save_estimate_draft", "estimate_needs_staff"]);
});

test("a draft is saved only after every placed photo was seen; the car comes from the task", async () => {
  const store = fakeStore();
  const t = tools(store);
  assert.match((await t.read_estimate_car.execute({})).content, /front bumper broken/);
  assert.match((await t.save_estimate_draft.execute({ lines: [], note: "" })).content, /Look at photo 1, 2 first/);
  const seen = await t.see_estimate_pictures.execute({ photos: [1, 2, 9] });
  assert.equal(seen.images.length, 2);
  assert.match(seen.content, /There is no photo 9/);
  assert.match((await t.save_estimate_draft.execute({ lines: [{ x: 1 }], note: "n" })).content, /Saved as a draft/);
  assert.ok(store.calls.every(([, a]) => a.p_task_id === "t-1"));
});

test("a file that cannot be opened is said, not hidden", async () => {
  const r = await tools(fakeStore(car, {})).see_estimate_pictures.execute({ photos: [1], video_from: 0 });
  assert.equal(r.is_error, true);
  assert.match(r.content, /Photo 1 could not be opened[\s\S]*video could not be opened/);
});

test("a receiving photo that was moved to Google Drive is fetched from there", async () => {
  const store = fakeStore(car, { a: jpg(40, 30), b: jpg(40, 30) }, { c: jpg(40, 30) });
  const r = await tools(store).see_estimate_pictures.execute({ photos: [1, 3] });
  assert.equal(r.images.length, 2);
  assert.deepEqual(store.calls.filter(([fn]) => fn === "bodyshop-estimate-photo"), [["bodyshop-estimate-photo", { p_task_id: "t-1" }]]);
  assert.match((await tools(fakeStore(car, {})).see_estimate_pictures.execute({ photos: [1] })).content, /Photo 1 could not be opened: The file is gone/);
});

test("a closed estimate stops the employee", async () => {
  const t = tools(fakeStore({ ok: false, error: "This task has no open estimate. Stop here." }));
  for (const [n, a] of [["read_estimate_car", {}], ["see_estimate_pictures", { photos: [1] }], ["save_estimate_draft", { lines: [], note: "" }]]) assert.equal((await t[n].execute(a)).is_error, true, n);
});

test("large photos are made smaller and the video gives stills with their time", { skip: !hasFfmpeg }, async () => {
  const file = path.join(os.tmpdir(), `est-${process.pid}.mp4`);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=10", file]);
  const video = fs.readFileSync(file);
  fs.rmSync(file);
  const r = await tools(fakeStore(car, { a: jpg(2000, 1000), v: video })).see_estimate_pictures.execute({ photos: [1], video_from: 0, video_to: 60 });
  assert.equal(jpeg.decode(Buffer.from(r.images[0].data, "base64")).width, 1568);
  assert.equal(r.images.length, 4);
  assert.match(r.content, /Video 0:00[\s\S]*Video 0:03/);
});
