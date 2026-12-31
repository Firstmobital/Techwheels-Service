// Tools of the EV / PV estimate employees (DBL-0328): one car per task, all photos seen before saving, no approval tool.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import jpeg from "jpeg-js";
import { bodyshopEstimateTools, draftProblem, leftOut, refitGaps, withChanges } from "../src/tools/bodyshopEstimate.js";

const task = { id: "t-1", input: { bodyshop_estimate_id: 7 } };
const jpg = (w, h) => jpeg.encode({ width: w, height: h, data: Buffer.alloc(w * h * 4, 200) }, 80).data;
const car = {
  ok: true, vehicle_kind: "EV", car: { reg: "RJ00XX0000" }, voice: { status: "done", text: "front bumper broken" }, staff_note: null, earlier_lines: [],
  photos: [{ no: 1, slot: "front", bucket: "autodoc", path: "a" }, { no: 2, slot: "damage1", bucket: "autodoc", path: "b" }, { no: 3, slot: null, bucket: "autodoc", path: "c" }],
  video: { bucket: "autodoc", path: "v", seconds: 3 },
};
function fakeStore(read = car, files = { a: jpg(2000, 1000), b: jpg(40, 30), c: jpg(40, 30) }) {
  const calls = [];
  return {
    calls,
    client: {
      rpc: async (fn, args) => {
        calls.push([fn, args]);
        return { data: fn.endsWith("task_read") ? read : { ok: true, totals: { total: 118, missing_rates: 0 } }, error: null };
      },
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
  const store = fakeStore({ ...car, video: null });
  const t = tools(store);
  assert.match((await t.read_estimate_car.execute({})).content, /front bumper broken/);
  assert.match((await t.save_estimate_draft.execute({ lines: [], note: "" })).content, /Look at photo 1, 2 first/);
  const seen = await t.see_estimate_pictures.execute({ photos: [1, 2, 9] });
  assert.equal(seen.images.length, 2);
  assert.match(seen.content, /There is no photo 9/);
  assert.match((await t.save_estimate_draft.execute({ lines: [{ kind: "labour", description: "Bumper R/R" }], note: "n" })).content, /Saved as a draft/);
  assert.ok(store.calls.every(([, a]) => a.p_task_id === "t-1"));
});

test("a file that cannot be opened is said, not hidden", async () => {
  const r = await tools(fakeStore(car, {})).see_estimate_pictures.execute({ photos: [1], video_from: 0 });
  assert.equal(r.is_error, true);
  assert.match(r.content, /Photo 1 could not be opened[\s\S]*video could not be opened/);
});

test("a closed estimate stops the employee", async () => {
  const t = tools(fakeStore({ ok: false, error: "This task has no open estimate. Stop here." }));
  for (const [n, a] of [["read_estimate_car", {}], ["see_estimate_pictures", { photos: [1] }], ["save_estimate_draft", { lines: [], note: "" }]]) assert.equal((await t[n].execute(a)).is_error, true, n);
});

// The phone said 41.8 s (counted from the tap), the picture was shorter: the last still failed and the whole video counted as not opened.
const movie = (picture, sound) => {
  const file = path.join(os.tmpdir(), `est-short-${process.pid}.mp4`);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=duration=${picture}:size=320x240:rate=10`, "-f", "lavfi", "-i", `sine=duration=${sound}`, "-preset", "ultrafast", file]);
  const bytes = fs.readFileSync(file);
  fs.rmSync(file);
  return bytes;
};
const both = { a: jpg(40, 30), b: jpg(40, 30) };
const line = { lines: [{ kind: "labour", description: "Bumper R/R" }], note: "n" };

test("the real picture length counts, and a draft is saved only after the whole video was seen", { skip: !hasFfmpeg }, async () => {
  const store = fakeStore({ ...car, video: { ...car.video, seconds: 41.8 } }, { ...both, v: movie(38, 39) });
  const t = tools(store);
  await t.see_estimate_pictures.execute({ photos: [1, 2] });
  assert.match((await t.save_estimate_draft.execute(line)).content, /Not saved\. Look at the whole video/);
  const all = await t.see_estimate_pictures.execute({ video_from: 0 });
  assert.equal(all.images.length, 8);
  assert.doesNotMatch(all.content, /could not be opened|No picture/);
  assert.match((await t.save_estimate_draft.execute(line)).content, /Look at the video from second 0 to 28 first/);
  await t.see_estimate_pictures.execute({ video_from: 0, video_to: 28 });
  assert.match((await t.save_estimate_draft.execute(line)).content, /Look at the video from second \d+ to 38 first/);
  await t.see_estimate_pictures.execute({ video_from: 28, video_to: 41.8 });
  assert.match((await t.save_estimate_draft.execute(line)).content, /Saved as a draft/);
  assert.equal(store.calls.filter(([fn]) => fn.endsWith("save_draft")).length, 1);
});

test("a video that cannot be opened goes to staff, not into a draft", { skip: !hasFfmpeg }, async () => {
  const t = tools(fakeStore(car, { ...both, v: Buffer.from("not a video") }));
  assert.match((await t.see_estimate_pictures.execute({ photos: [1, 2], video_from: 0 })).content, /could not be opened[\s\S]*estimate_needs_staff/);
  assert.match((await t.save_estimate_draft.execute(line)).content, /Not saved/);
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

test("every replaced part, also a possible one, needs its own remove and refit labour", async () => {
  const store = fakeStore({ ...car, video: null });
  const t = tools(store);
  await t.see_estimate_pictures.execute({ photos: [1, 2] });
  const p = (description, fitted_by) => ({ section: "possible", kind: "part", description, fitted_by });
  const j = (description) => ({ section: "possible", kind: "labour", description });
  const save = (lines) => t.save_estimate_draft.execute({ lines, note: "n" });
  assert.match((await save([p("Bumper", "R/R bumper"), p("Bumper bracket", null), j("R/R bumper")])).content, /no remove and refit labour: Bumper bracket\./);
  assert.match((await save([p("Bumper", "Paint bumper"), { kind: "paint", description: "Paint bumper" }])).content, /no remove and refit labour: Bumper\./);
  const shared = [p("Bumper", "R/R bumper"), p("Bumper bracket", "R/R bumper"), p("Bumper clips", null), j("R/R bumper")];
  assert.match((await save(shared)).content, /share one labour line: Bumper \+ Bumper bracket/);
  shared[1].fitted_by = "R/R bracket";
  assert.match((await save([...shared, j("R/R bracket"), { ...p("Old panel", null), action: "repair" }])).content, /Saved as a draft/);
  assert.deepEqual(refitGaps([p("Bumper", " r/r Bumper "), p("Bracket", "R/R bracket"), j("R/R bumper"), j("R/R bracket")]), { none: [], shared: [] });
});

test("a trial or a draft without labour never becomes the estimate", async () => {
  const real = [{ kind: "part", description: "Front bumper", rate: 100 }, { kind: "labour", description: "Front bumper R/R", rate: 50 }];
  assert.equal(draftProblem(real, "Paint type not confirmed."), null);
  assert.match(draftProblem(real, "Test line - ignore"), /no trial save/);
  assert.match(draftProblem([{ kind: "labour", description: "Test line", rate: 1 }], "ok"), /no trial save/);
  assert.match(draftProblem([real[0]], "ok"), /no labour/);
});

test("rates missing because the DMS did not answer: look again, then go on later, never a half draft", async () => {
  const store = fakeStore({ ...car, video: null });
  const run = { lookupProblem: "The DMS did not show the list." };
  const t = Object.fromEntries(bodyshopEstimateTools({ store, task, run }).map((x) => [x.name, x]));
  await t.see_estimate_pictures.execute({ photos: [1, 2] });
  const lines = Array.from({ length: 5 }, (_, i) => ({ kind: "labour", description: `Job ${i}`, rate: null }));
  const save = () => t.save_estimate_draft.execute({ lines, note: "n" });
  assert.match((await save()).content, /Repeat the look-up/);
  assert.equal((await save()).later, undefined);
  assert.ok((await save()).later);
  assert.equal(store.calls.filter(([fn]) => fn.endsWith("save_draft")).length, 0);
  run.lookupProblem = null; // the look-up finished: a rate nobody has stays empty
  const ok = await save();
  assert.match(ok.content, /Saved as a draft/); assert.equal(ok.final, true);
});

test("what was looked up and is in no line is asked about once, then the draft is saved", async () => {
  const store = fakeStore({ ...car, video: null });
  const run = { looked: new Set(["HEAD LAMP", "FRONT BUMPER"]), priced: new Map([["5464AB", "BUMPER"], ["5442CD", "WASHER BOTTLE"]]) };
  const lines = [{ kind: "part", description: "Bumper", part_no: "5464ab", rate: 1, fitted_by: "R/R front bumper" }, { kind: "labour", description: "R/R front bumper", rate: 1 }];
  assert.deepEqual(leftOut(run, lines), ["HEAD LAMP", "WASHER BOTTLE 5442CD"]);
  assert.deepEqual(leftOut({}, lines), []);
  assert.deepEqual(leftOut({ looked: new Set(["HEAD LAMP"]) }, [{ kind: "labour", description: "Remove and refit headlamp, left" }]), []);
  const t = Object.fromEntries(bodyshopEstimateTools({ store, task, run }).map((x) => [x.name, x]));
  await t.see_estimate_pictures.execute({ photos: [1, 2] });
  const save = () => t.save_estimate_draft.execute({ lines, note: "n" });
  assert.match((await save()).content, /in no line: HEAD LAMP; WASHER BOTTLE 5442CD/);
  assert.equal(store.calls.filter(([fn]) => fn.endsWith("save_draft")).length, 0);
  assert.equal((await save()).final, true);
});

test("coolant and gas need no refit labour, their hoses and tanks do", () => {
  const p = (description) => ({ kind: "part", description, fitted_by: null });
  assert.deepEqual(refitGaps([p("Coolant premix"), p("A/C refrigerant gas 134A"), p("Coolant hose"), p("Engine oil cooler")]).none, ["Coolant hose", "Engine oil cooler"]);
});

test("a refused list is kept: a correction needs only the changed lines, and a few lines never replace it", async () => {
  const store = fakeStore({ ...car, video: null }), own = { ...task, id: "t-kept" };
  const make = () => tools(store, own); // new tools: what a shortened memory or another provider sees
  const t = make();
  await t.see_estimate_pictures.execute({ photos: [1, 2] });
  const j = (n) => ({ kind: "labour", description: `Job ${n}`, rate: 1 });
  const part = { kind: "part", description: "Bumper", rate: 5, fitted_by: null };
  assert.match((await t.save_estimate_draft.execute({ lines: [part, j(1), j(2), j(3)], note: "n" })).content, /no remove and refit labour: Bumper[^]*4 lines are kept/);
  const again = make();
  assert.match((await again.read_estimate_car.execute()).content, /NOT SAVED YET \(4 lines[^]*Job 3/);
  await again.see_estimate_pictures.execute({ photos: [1, 2] });
  assert.match((await again.save_estimate_draft.execute({ lines: [j(4)], note: "n" })).content, /refused list has 4/);
  const done = await again.save_estimate_draft.execute({ lines: [{ ...part, fitted_by: "R/R bumper" }, { kind: "labour", description: "R/R bumper", rate: 2 }], remove: ["Job 2"], keep_refused: true, note: "n" });
  assert.equal(done.final, true);
  const sent = store.calls.find(([fn]) => fn.endsWith("save_draft"))[1].p_lines;
  assert.deepEqual(sent.map((l) => l.description), ["Bumper", "Job 1", "Job 3", "R/R bumper"]);
  assert.match((await again.save_estimate_draft.execute({ lines: [j(1)], keep_refused: true, note: "n" })).content, /no refused list/);
  assert.deepEqual(withChanges([j(1)], [{ ...j(1), rate: 9 }]), [{ ...j(1), rate: 9 }]);
});
