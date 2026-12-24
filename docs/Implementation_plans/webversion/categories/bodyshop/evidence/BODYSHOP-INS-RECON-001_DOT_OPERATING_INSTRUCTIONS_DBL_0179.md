# Dot operating instructions — insurance mailbox evidence (DBL-0179)

**Standalone authority for Dot operators.** Techwheels engine owns financial interpretation, matching, duplicates, revisions, and posting eligibility. Dot owns Gmail coverage and structured capture only.

**Capture rule:** Ingest **all** source facts on **every** relevant mail — including TDS amounts repeated on payment advisories, DO mails, and corroborating threads. Do **not** omit or deduplicate amounts in Dot; engine corroboration (DBL-0179c/d) decides posting targets.

**MCP:** `dotIngestHealth` → `dotIngestEvent` → `dotVerifyEventReadback` / `dotGetClaimReconState`.  
**Production ingest:** via Techwheels insurance-recon MCP plugin (OAuth).

---

## 1. Mandatory rules

1. **Ingest every in-scope insurance email** (payment advisories, fund transfers, DO/liability, garage authorization, consolidated settlement reports, insurer batch notices). **Never skip** because amounts or GST treatment are unclear.
2. **At least one row per Gmail message:** `event_type: mailbox_evidence`,  
   `source_event_id: {gmail_message_id}:{gmail_message_id}:mailbox-1`
3. **Best-effort extraction** goes in `extracted_payment` (see §3). Nulls and `parse_status` are allowed; do not invent claim numbers.
4. **Do not post ledger** or change repair cards from Dot.
5. **409 duplicate** = success. Re-send the **same** `source_event_id` with richer `extracted_payment`, `source_email_received_at`, or attachment notes.
6. **Do not replace** a payment mail with only `exception-deferred-gst-*` without `extracted_payment.main_inr` / `tds_inr` when the body or spreadsheet states them.

---

## 2. In-scope message types

| Pattern | Minimum ingest |
|---------|----------------|
| Insurer liability / DO | `mailbox_evidence` + optional `insurance_do` |
| Fund transfer / payment advisory | `mailbox_evidence` + `extracted_payment` |
| Garage payment authorization | `mailbox_evidence` (link claim if known) |
| Consolidated settlement XLS/PDF | **One `mailbox_evidence` per claim row** OR one capture row per message with `extracted_payment.claim_lines[]` in payload |
| Bajaj “Claim Payment Details” xlsx | `mailbox_evidence` with `extracted_payment.rows[]` (`payment_amount_printed`, `tds_printed`, `gst_hold_printed`, `gst_paid_printed`). Engine DBL-0190 derives MAIN/TDS/deferred GST; optional `payment_advisory` rows still welcome. |
| Bank payee advice (SCB etc.) | `mailbox_evidence` with `extracted_payment.source_report_rows` + `source_report_columns` (claim, gross, ser tax, TDS, amount). Engine DBL-0190 derives amounts when insurer workbook is absent on the same payload. **Also accepted (DBL-0274):** `source_facts.claim_line_inr`, `remittance_amount_inr`, `tds_inr` on `evidence_type` `bank_payee_advice` — engine owns posting; Dot must not omit TDS when printed. |
| Insurer PDF / body payment advice | `mailbox_evidence`, `evidence_type` `insurer_payment_advice` or `payment_advisory`, with `source_facts` numeric fields (`net_printed_inr`, `gst_printed_inr`, `tds_printed_inr`, `net_paid_as_printed`, `advised_inr`, `attachment_row.*`, etc.). **Do not** rely on top-level `main_inr` alone; nested facts are authoritative when present. Engine **DBL-0274** maps facts → `main_inr` / GST / TDS for auto-post. |
| Batch control / bank-only | `mailbox_evidence` + optional `payment_advisory` with `excluded_from_post: true` |
| Unparseable attachment | `mailbox_evidence` with `parse_status: failed` and `attachment_refs` |

---

## 3. `extracted_payment` schema (engine interprets)

```json
{
  "main_inr": 65148,
  "tds_inr": 1330,
  "deferred_gst_liability_inr": 11966,
  "gst_payment_inr": 0,
  "gst_payment_status": "confirmed_zero",
  "utr": "IN22632734650828",
  "payment_date": "2026-11-23",
  "payment_id": "26564987",
  "parse_status": "partial_xls"
}
```

**GST semantics (required when deferred GST exists):**

| `gst_payment_status` | Meaning |
|----------------------|---------|
| `unknown` | GST payment not determined — engine sets `gst_payment_unknown` integrity flag; **not** treated as paid GST |
| `confirmed_zero` | Insurer confirms no GST in this transfer (use with `gst_payment_inr: 0`) |
| `paid` | GST paid in this transfer — set `gst_payment_inr` |
| `deferred_liability_only` | GST deferred; set `deferred_gst_liability_inr`; **do not** put deferred amount in `gst_payment_inr` |
| `not_applicable` | Cash/FOC/non-GST line |

Alternative: `gst_payment_confirmed: true` with `gst_payment_inr: 0` for confirmed zero.

---

## 4. Typed rows (optional, in addition to mailbox_evidence)

- **`payment_advisory`** — postable insurer advice when classification is clear (`excluded_from_post: false`, evidence_type Insurer advice).
- **`insurance_do`** — liability/Delivery order amounts.
- **`exception`** — human-review categories only; still include `extracted_payment` when any amounts are known.

Stable ids: `{gmail_msg_id}:{gmail_msg_id}:claim-row-{n}`, `…:do-row-1`, `…:mailbox-1`.

---

## 5. After each batch

1. `dotGetClaimReconState` for affected `match_key`.
2. Report: created / duplicate / failures per message id.
3. If Recovery shows gaps but ledger already posted, **do not** add conflicting postable advisories — use duplicate enrich on existing capture/exception rows.

---

## 6. Ingest reliability, automatic retry, and recovery order (DBL-0204 — permanent)

**Platform (automatic, no Dot action):**

- Mailbox ingest skips inline ledger sync (matcher/KPI refresh still runs). Linked repair cards are queued in `insurance_recon_deferred_card_sync_queue`.
- **pg_cron** `insurance-recon-deferred-card-sync-ist` runs **`1-58/3`** (~every 3 minutes, offset from `:00/:15`), draining up to **10** deferred cards per run (~**200/hour** when the queue is busy). **Empty deferred queue → fast exit** (milliseconds; no auto-apply work). Concurrent drains → second runner **skips** (advisory lock **883422/7**).
- **pg_cron** `insurance-recon-auto-apply-maintenance-ist` runs at **`2,17,32,47 * * * *`** (`insurance_recon_auto_apply_maintenance_sweep(4, 90000)` per **DBL-0273**): time-budgeted **POST_MISSING** (priority), **DO capture**, and **DO reconcile** batches with **cursors** (advisory lock **883422/8**). Deferred drain schedule **`1-58/3`** avoids minute pile-ups. Preserves automatic posting / backlog recovery without paying ~45s on every deferred drain tick.
- Failed ledger sync rows **stay queued** (`attempt_count`, `last_error`); the next cron pass **retries**. New mailbox activity on the same card **re-queues** and resets attempts. Nothing is deleted until sync succeeds.

**Dot (mandatory behaviour):**

| Situation | Action |
|-----------|--------|
| **HTTP 5xx / timeout / network error** on `dotIngestEvent` | **Retry the same payload** with the **same** `source_event_id` until **201** or **409**. Do not mint new ids. |
| **409 duplicate** | Success. Enrich with duplicate resubmit if `extracted_payment` improved. |
| **Live mail** (received within **72 hours**, India business context) | Ingest **before** older historical months in the same run; within a run process **newest mail date first**. |
| **Historical backfill** (Mar 2026 → present) | After live catch-up, one **calendar month per phase**, **newest mail first** inside the month (see historical recovery doc). **Throttle:** max **~1–2 ingest calls per second**, **≤25 events** before a short pause if errors appear. |
| **After any failed ingest then success** | `dotVerifyEventReadback` or `dotGetClaimReconState` for the `match_key`. Ledger catch-up is async (≤3 min); gaps at readback time may clear on the next cron cycle. |

**Operator checkpoint:** retain last accepted `event_id` / `source_event_id`; resume on the next scheduled run without manual DB intervention.

---

## 7. References

- Integration detail: `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` (§3.3c production schedule)
- Historical recovery: `BODYSHOP-INS-RECON-001_HISTORICAL_MAILBOX_RECOVERY_DBL_0179.md`
- Completion report: `BODYSHOP-INS-RECON-001_DBL_0179_COMPLETION_REPORT.md`