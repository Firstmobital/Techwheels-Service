// booking_progress: the persistent progress of ONE booking in a live run.
//
// Offered only inside an authorised live run of an agent whose
// access.workflow_authorization.recovery is enabled. The agent records each
// step it has SEEN done on screen; a quote / Sales Order / payment recorded
// here is also locked in the transaction ledger, so even a confused run can
// never create it a second time. verify_final compares what the Sales Order
// shows (receipt, payment, one row, SO) as GrokBot did before writing back; the
// CRM write-back is refused until it passes (see dataScope.js). not_created
// restores GrokBot's single retries when the screen shows nothing was created.
import { clip } from "../adapters/transcript.js";
import { liveAuthorization, amountOf } from "./liveAuth.js";

export const BOOKING_STEPS = ["opportunity", "followup", "qualified", "vehicle", "quote", "sales_order", "booking_details", "payment"];
const NUMBERED = { quote: "the quote number", sales_order: "the Sales Order number", payment: "the receipt number" };
const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const compact = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, "");

// Pure comparison used by verify_final (and tests). Blocking checks are the
// ones GrokBot made before writing the SO back: the receipt number, the
// payment (mode, type, amount) and exactly one payment row, plus the SO number
// itself. The variant and Child VC are compared for the report only: GrokBot's
// fallback keeps the DMS VC when the CRM VC will not save, and reports it.
export function finalCheck({ dms, crm, payment, soPattern, recordedSo }) {
  const problems = [];
  const notes = [];
  if (compact(crm?.variant) && compact(dms.variant) && compact(dms.variant) !== compact(crm.variant)) notes.push(`DMS variant "${dms.variant}" differs from the CRM variant "${crm.variant}"`);
  if (compact(crm?.vc) && compact(dms.child_vc) !== compact(crm.vc)) notes.push(`Child VC kept from DMS: "${dms.child_vc || "?"}" (CRM "${crm.vc}")`);
  const rows = Number(dms.payment_rows);
  if (rows !== 1) problems.push(`the Sales Order has ${Number.isFinite(rows) ? rows : "an unknown number of"} payment rows; exactly one is expected`);
  const want = amountOf(payment?.amount);
  const got = amountOf(dms.payment_total);
  if (want === null) problems.push("this run has no authorised payment amount");
  else if (got !== want) problems.push(`payments total ${dms.payment_total ?? "?"} on the Sales Order, but the authorised amount is ${want}`);
  if (payment?.mode && norm(dms.payment_mode) !== norm(payment.mode)) problems.push(`payment mode "${dms.payment_mode ?? ""}" is not the authorised "${payment.mode}"`);
  if (payment?.type && norm(dms.payment_type) !== norm(payment.type)) problems.push(`payment type "${dms.payment_type ?? ""}" is not the authorised "${payment.type}"`);
  if (!String(dms.receipt || "").trim()) problems.push("no receipt number was read from the screen");
  const so = String(dms.so_no || "").trim();
  if (!so) problems.push("no Sales Order number was read from the screen");
  else if (soPattern && !soPattern.test(so)) problems.push(`"${so}" does not look like a Sales Order number`);
  else if (recordedSo && compact(recordedSo) !== compact(so)) problems.push(`the Sales Order on screen (${so}) is not the one recorded for this booking (${recordedSo})`);
  return { ok: problems.length === 0, problems, notes };
}

export function bookingProgressTool({ agent, store, task }) {
  const authorised = liveAuthorization({ agent, store, task });
  const subject = String(task?.input?.subject || "").trim();
  return {
    name: "booking_progress",
    description: clip([
      `The saved progress of this booking (${subject}). It survives interruptions, so a resumed run knows what was already done.`,
      'action "get": what is recorded so far (steps and the transaction ledger).',
      `action "record": a step you have SEEN done on screen: one of ${BOOKING_STEPS.join(", ")}. For quote, sales_order and payment give value = the number on screen (quote no., SO no., receipt no.); it is then locked so it can never be created again. Give evidence (what the screen shows).`,
      'action "not_created": the screen shows a quote / Sales Order / payment you clicked was NOT created (e.g. the payment + was auto-cancelled, "Please fill the Financier", a PAN or Accessory alert, SBL-EXL-00151 at Auto Quote, or after an interruption it is not in the Quotes / Orders / Payment Details list). Give step and evidence; you may then do that step once more, as GrokBot did. Never use it for something that exists.',
      'action "verify_final": before the CRM write-back, give what the Sales Order shows: dms_variant, dms_child_vc, payment_rows, payment_total, payment_mode, payment_type, receipt, so_no. The receipt and payment are checked as GrokBot did (receipt number, mode, type, amount, exactly one row) with the SO number; the variant and VC are compared for your report. Write back only when it passes; if it fails, stop and report.',
    ].join(" "), 1500),
    input_schema: {
      type: "object", additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["get", "record", "not_created", "verify_final"] },
        step: { type: "string", enum: BOOKING_STEPS },
        value: { type: "string" },
        evidence: { type: "string" },
        dms_variant: { type: "string" }, dms_child_vc: { type: "string" },
        payment_rows: { type: "number" }, payment_total: { type: "string" },
        payment_mode: { type: "string" }, payment_type: { type: "string" },
        receipt: { type: "string" }, so_no: { type: "string" },
      },
      required: ["action"],
    },
    operation: "read", // bookkeeping inside AI OS; changes nothing in the DMS or the CRM
    activity: (i) => `${i.action}${i.step ? ` ${i.step}` : ""}${i.value ? ` = ${clip(String(i.value), 40)}` : ""}`,
    async execute(input) {
      const auth = await authorised();
      if (!auth || !auth.policy.recovery) return { content: "booking_progress works only inside an authorised live booking run.", is_error: true };
      const progress = await store.bookingProgress(agent.id, auth.subject);
      if (input.action === "get") {
        const ledger = await store.bookingLedger(auth.subject);
        return { content: clip(JSON.stringify({ subject: auth.subject, status: progress?.status || "new", resumes: progress?.resumes || 0, last_event: progress?.last_event || null, steps: progress?.steps || {}, ledger }, null, 1), 12000) };
      }
      if (input.action === "record") {
        if (!BOOKING_STEPS.includes(input.step)) return { content: `Give a step: ${BOOKING_STEPS.join(", ")}.`, is_error: true };
        const evidence = String(input.evidence || "").trim();
        if (!evidence) return { content: "Give the evidence: what the screen shows for this step.", is_error: true };
        const value = String(input.value || "").trim();
        if (NUMBERED[input.step] && !value) return { content: `Give value = ${NUMBERED[input.step]} exactly as shown on screen.`, is_error: true };
        if (input.step === "sales_order" && auth.policy.resultPattern && !auth.policy.resultPattern.test(value)) return { content: `"${value}" does not look like a Sales Order number. Read it again from the screen.`, is_error: true };
        const r = await store.bookingStep(agent.id, auth.subject, task.id, input.step, { status: "done", ...(value ? { value: value.slice(0, 80) } : {}), evidence: evidence.slice(0, 500) });
        const lock = r?.ledger === "locked" ? ` ${input.step.replace("_", " ")} ${value} is now locked: it can never be created again for this booking.`
          : r?.ledger === "confirmed" ? ` The ledger entry for this ${input.step.replace("_", " ")} is confirmed (${value}).` : "";
        return { content: `Recorded: ${input.step}${value ? ` = ${value}` : ""}.${lock}` };
      }
      if (input.action === "not_created") {
        if (!["quote", "sales_order", "payment"].includes(input.step)) return { content: "not_created is for quote, sales_order or payment.", is_error: true };
        const evidence = String(input.evidence || "").trim();
        if (!evidence) return { content: "Give the evidence: what the screen shows (the alert, or the empty list you checked).", is_error: true };
        const r = await store.bookingClearUnconfirmed(agent.id, auth.subject, task.id, input.step, evidence.slice(0, 500));
        if (!r?.ok) return { content: `Not cleared: ${r?.reason || "unknown"}. Do not repeat the step; stop and report.`, is_error: true };
        return { content: `Noted: no ${input.step.replace("_", " ")} was created. You may do that step once more.` };
      }
      // verify_final
      const rv = auth.policy.recovery;
      // The CRM row is read only to report a variant / VC difference.
      let crm = null;
      try { crm = auth.table && auth.rowKey ? await store.bookingRow(auth.table, auth.rowKey, [rv.variantColumn, rv.vcColumn]) : null; } catch { crm = null; }
      crm = crm || {};
      const dms = { variant: input.dms_variant, child_vc: input.dms_child_vc, payment_rows: input.payment_rows, payment_total: input.payment_total, payment_mode: input.payment_mode, payment_type: input.payment_type, receipt: input.receipt, so_no: input.so_no };
      const verdict = finalCheck({ dms, crm: { variant: crm[rv.variantColumn], vc: crm[rv.vcColumn] }, payment: auth.payment, soPattern: auth.policy.resultPattern, recordedSo: progress?.steps?.sales_order?.value });
      await store.bookingStep(agent.id, auth.subject, task.id, "final_check", { status: verdict.ok ? "passed" : "failed", ok: verdict.ok, problems: verdict.problems, notes: verdict.notes, dms, crm_variant: crm[rv.variantColumn] ?? null, crm_vc: crm[rv.vcColumn] ?? null });
      if (verdict.ok) return { content: `Final check passed: receipt and payment as authorised, one row, SO ${String(input.so_no).trim()}. You may now write crm_so_no.${verdict.notes.length ? ` Say in your report: ${verdict.notes.join("; ")}.` : ""}` };
      await store.notifyAgent?.(agent.id, `ai_os.final_check.failed:${task.id}`, `${agent.name}: booking check failed — ${auth.subject}`,
        clip(`Before the CRM write-back, the Sales Order did not match: ${verdict.problems.join("; ")}. Nothing was written to the CRM. Please check the booking in the DMS.`, 1700),
        { kind: "ai_os_final_check_failed", subject: auth.subject }, task.id).catch(() => {});
      return { content: `Final check FAILED: ${verdict.problems.join("; ")}. Do not write back. Stop and report; the owner has been told.`, is_error: true };
    },
  };
}

// Is the CRM write-back allowed for this run? null = yes, otherwise why not.
export async function writeBackBlocked({ agent, store, auth, values }) {
  if (!auth?.policy?.recovery) return null;
  const progress = await store.bookingProgress(agent.id, auth.subject);
  const fc = progress?.steps?.final_check;
  if (!fc || fc.ok !== true) return "Run booking_progress verify_final with what the Sales Order shows first; the CRM write-back is allowed only after it passes.";
  const so = String(fc.dms?.so_no || "").trim();
  const bad = Object.values(values || {}).some((v) => compact(v) !== compact(so));
  return bad ? `Write exactly the Sales Order number that passed the final check (${so}).` : null;
}
