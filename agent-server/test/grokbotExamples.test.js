// Regression tests from the successful GrokBot bookings in its knowledge
// transfer (18 Dec 2026): the AI employee must accept what GrokBot legitimately
// did, and refuse what GrokBot stopped on.
import test from "node:test";
import assert from "node:assert/strict";
import { finalCheck } from "../src/tools/bookingProgress.js";
import { holdApplies } from "../src/watch.js";
import { createMemoryStore } from "./memoryStore.js";

const SO = /^SO-TstDlr-\d{4}-\d{6}$/;
const PAYMENT = { mode: "Cash", type: "Booking", amount: 51000 };
const receipt = (over = {}) => ({ payment_rows: 1, payment_total: "51,000.00", payment_mode: "Cash", payment_type: "Booking", receipt: "TstDlr-RCT-2627-001611", ...over });
const check = (dms, crm, recordedSo = dms.so_no) => finalCheck({ dms, crm, payment: PAYMENT, soPattern: SO, recordedSo });

test("8345 MD ashad Hussain: DMS VC 54971824AL3R changed to the CRM VC 54971824AIJR: passes with no note", () => {
  const r = check(receipt({ child_vc: "54971824AIJR", so_no: "SO-TstDlr-2627-001601" }), { vc: "54971824AIJR" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.notes, []);
});

test("8188 Abhaya / 7858 / 7860 / 8118: VC read-only, DMS VC kept, Auto Quote went through: passes, reported", () => {
  for (const [dmsVc, crmVc] of [["54646127AIJR", "54646127AL3R"], ["54893525AL1R", "54893525ANZR"], ["54972624AL3R", "54972624AIJR"]]) {
    const r = check(receipt({ child_vc: dmsVc, so_no: "SO-TstDlr-2627-001589" }), { vc: crmVc });
    assert.equal(r.ok, true, dmsVc);
    assert.match(r.notes.join(" "), new RegExp(`Child VC kept from DMS: "${dmsVc}"`));
  }
});

test("Kishan Lal Yadav (CRM 5100) and 8412 (CRM 21000): the CRM amount never blocks the standard 51,000 booking", () => {
  for (const crmAmount of [5100, 21000, 11000, 1]) {
    const r = check(receipt({ so_no: "SO-TstDlr-2627-001609" }), { vc: "", booking_amount: crmAmount });
    assert.equal(r.ok, true, String(crmAmount));
  }
});

test("Khushi 7342: a receipt saved as Rs.0 stops the write-back (GrokBot asked the owner)", () => {
  const r = check(receipt({ payment_total: "0.00", so_no: "SO-TstDlr-2627-001394" }), {});
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /authorised amount is 51000/);
  // Two receipts (the owner-approved second 51,000) is never written back automatically either.
  assert.equal(check(receipt({ payment_rows: 2, payment_total: "51000", so_no: "SO-TstDlr-2627-001394" }), {}).ok, false);
});

test("Khushi 7342: a recorded receipt can never be cleared for a second payment", async () => {
  const store = createMemoryStore({});
  store._s.ledger.push({ id: "p", agent_id: "a", task_id: "t1", subject: "opty:5-X", kind: "payment", status: "done", detail: { value: "TstDlr-RCT-2627-001395" } });
  const r = await store.bookingClearUnconfirmed("a", "opty:5-X", "t1", "payment", "amount shows Rs.0");
  assert.equal(r.ok, false);
  assert.match(r.reason, /exists/);
});

test("Akshita 7466: payment did not save (Payment Method missing): the same SO may get the payment once more", async () => {
  const store = createMemoryStore({});
  store._s.ledger.push({ id: "p", agent_id: "a", task_id: "t1", subject: "opty:5-Y", kind: "payment", status: "done", detail: {} });
  assert.equal((await store.bookingClearUnconfirmed("a", "opty:5-Y", "t1", "payment", "Payment Details empty: Payment Method missing")).ok, true);
});

test("a quote another live run is still creating cannot be cleared (no duplicate quote)", async () => {
  const store = createMemoryStore({});
  store._s.ledger.push({ id: "q", agent_id: "a", task_id: "other", subject: "opty:5-Z", kind: "quote", status: "started", detail: {} });
  const r = await store.bookingClearUnconfirmed("a", "opty:5-Z", "t1", "quote", "no quote in the list");
  assert.equal(r.ok, false);
  assert.match(r.reason, /another run/);
});

test("8334 Rasabh / 8088 Mukesh / 7397 Trivesh: a hold lifts when the owner changes crm_opty_id", () => {
  const hold = { kind: "hold", snapshot: { crm_opty_id: "5-9Y63UYHV" } };
  assert.equal(holdApplies(hold, { crm_opty_id: "5-9Y63UYHV", child_vc: "X" }), true);
  assert.equal(holdApplies(hold, { crm_opty_id: "5-9XGDRV0P", child_vc: "X" }), false);
});

test("7692 Gaurav gotwal: that hold also lifts on a child_vc change; 7702 (ignore) never lifts", () => {
  const hold = { kind: "hold", snapshot: { crm_opty_id: "5-9X6BOL2D", child_vc: "OLDVC" } };
  assert.equal(holdApplies(hold, { crm_opty_id: "5-9X6BOL2D", child_vc: "OLDVC" }), true);
  assert.equal(holdApplies(hold, { crm_opty_id: "5-9X6BOL2D", child_vc: "NEWVC" }), false);
  assert.equal(holdApplies({ kind: "ignore", snapshot: null }, { crm_opty_id: "anything" }), true);
});
