// Booking-scoped authorisation for a live run.
//
// A person approves ONE booking (ai_os_approve_live_run), or turns the agent's
// Automatic booking ON and the server starts a run from a READY pre-check
// (ai_os_auto_live_run). Either way the database writes ai_os_live_approvals:
// the subject (e.g. opty:5-9XGMM219), the row, and the authorisation (dealer
// account, payment, workflow). Inside that one run, the steps of the
// predefined workflow no longer need a click-by-click approval:
//   - field edits in the application, except protected fields (never allowed);
//   - payment fields only with exactly the authorised mode, type and amount;
//   - the workflow's saving/transactional buttons and keys
//     (access.workflow_authorization.texts / keys);
//   - the one write-back of the result column for that row.
// Everything else still asks a person: buttons outside the workflow, other
// rows, other subjects, other columns. The transaction ledger still allows each
// quote/SO/payment only once, and an uncertain step blocks the booking.
//
// The authorisation is read from the database (service role) by task id; a
// task's own input can never grant it.
//
// Configured per agent in access.workflow_authorization:
//   { enabled: true, workflow: "PV booking (Tata carsdms)",
//     dealer_account: "RM_1234567 / EXAMPLE-DEALER-ACCOUNT",
//     texts: ["Save", "Qualify", "Auto Quote", "Sales Order", "New Payment"],
//     keys: ["Control+s"],
//     protected_fields: ["Mobile", "Source"],
//     payment_fields: { amount: ["Amount"], mode: ["Payment Mode"], type: ["Payment Type"] },
//     write_columns: ["crm_so_no"], result_pattern: "^SO-TstDlr-\\d{4}-\\d{6}$",
//     payment_modes: ["Cash"], payment_types: ["Booking"], default_payment: {...},
//     automation: { enabled: false, hours: { days: [1,2,3,4,5,6], start: "10:00", end: "19:45", tz: "Asia/Kolkata" }, payment: {...} } }

const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const compact = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, "");

export function workflowPolicy(agent) {
  const w = agent?.access?.workflow_authorization;
  if (!w || typeof w !== "object" || w.enabled !== true) return null;
  const pf = w.payment_fields && typeof w.payment_fields === "object" ? w.payment_fields : {};
  let pattern = null;
  try { pattern = w.result_pattern ? new RegExp(String(w.result_pattern)) : null; } catch { pattern = null; }
  return {
    workflow: String(w.workflow || "the predefined workflow").slice(0, 120),
    texts: list(w.texts),
    keys: list(w.keys),
    protectedFields: list(w.protected_fields),
    paymentFields: { amount: list(pf.amount).length ? list(pf.amount) : ["Amount"], mode: list(pf.mode), type: list(pf.type) },
    writeColumns: list(w.write_columns),
    resultPattern: pattern,
    recovery: recoveryPolicy(w.recovery),
  };
}

// Booking recovery (access.workflow_authorization.recovery):
//   { enabled: true, auto_resume: true, max_resumes: 2,
//     heartbeat_stall_seconds: 180, progress_stall_minutes: 20,
//     verify: { variant_column: "variant_name", vc_column: "child_vc" } }
// With it, the run records its progress per booking (booking_progress tool),
// and the CRM write-back needs a passing final check of the DMS variant, VC and
// payment against the CRM row and the authorised payment.
export function recoveryPolicy(r) {
  if (!r || typeof r !== "object" || r.enabled !== true) return null;
  const v = r.verify && typeof r.verify === "object" ? r.verify : {};
  const ident = (x, d) => (typeof x === "string" && /^[a-z_][a-z0-9_]*$/i.test(x) ? x : d);
  return {
    autoResume: r.auto_resume === true,
    variantColumn: ident(v.variant_column, "variant_name"),
    vcColumn: ident(v.vc_column, "child_vc"),
  };
}

// Exact label match (spacing/punctuation-insensitive), like txnKind: "Source"
// protects the Source field, not "Lead Source Details" text elsewhere.
export function labelIs(name, labels) {
  const n = norm(name);
  const c = compact(name);
  if (!n) return null;
  return labels.find((l) => norm(l) === n || (compact(l) && compact(l) === c)) || null;
}

// "51,000", "Rs 51000.00", "51000" → 51000
export function amountOf(v) {
  const s = String(v ?? "").replace(/rs\.?|inr|₹/gi, "").replace(/[,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

// Checks one field edit against the authorisation. Returns null (allowed
// without asking), or { refuse: "…" } (never allowed in this run).
export function checkAuthorisedEdit(d, value, policy, auth) {
  const name = d?.name || "";
  const prot = labelIs(name, policy.protectedFields);
  if (prot) return { refuse: `"${name}" is a protected field (${prot}): it is never changed by ${policy.workflow}. Stop and report.` };
  const pay = auth?.payment || {};
  if (labelIs(name, policy.paymentFields.amount)) {
    const want = amountOf(pay.amount);
    const got = amountOf(value);
    if (want === null) return { refuse: "This booking's authorisation has no payment amount, so no amount can be entered. Stop and report." };
    if (got !== want) return { refuse: `The amount must be exactly the authorised ${want} (you tried ${JSON.stringify(String(value).slice(0, 30))}). Nothing was entered. Stop and report if the screen needs something else.` };
  }
  if (labelIs(name, policy.paymentFields.mode) && norm(value) !== norm(pay.mode)) {
    return { refuse: `The payment mode must be the authorised "${pay.mode || "?"}". Nothing was entered.` };
  }
  if (labelIs(name, policy.paymentFields.type) && norm(value) !== norm(pay.type)) {
    return { refuse: `The payment type must be the authorised "${pay.type || "?"}". Nothing was entered.` };
  }
  return null;
}

// Lazily reads and checks the run's authorisation once per task.
// Returns async () => auth | null.
export function liveAuthorization({ agent, store, task }) {
  let p = null;
  return () => {
    if (!p) {
      p = (async () => {
        const policy = workflowPolicy(agent);
        if (!policy || !task?.id || !store?.liveApproval) return null;
        if (task.input?.live !== true || task.input?.supervised !== true) return null;
        if (task.input?.read_only === true || task.input?.read_only === "true") return null;
        const row = await store.liveApproval(task.id);
        if (!row || row.agent_id !== agent.id) return null;
        const subject = String(task.input?.subject || "").trim();
        if (!subject || norm(row.subject) !== norm(subject)) return null;
        const a = row.authorization && typeof row.authorization === "object" ? row.authorization : {};
        return {
          taskId: task.id,
          subject: row.subject,
          rowKey: row.row_key != null ? String(row.row_key) : null,
          scope: a.scope || task.input?.watch?.scope || null,
          table: a.table || task.input?.watch?.table || null,
          payment: a.payment || null,
          source: row.source || "owner",
          policy,
        };
      })().catch(() => null);
    }
    return p;
  };
}
