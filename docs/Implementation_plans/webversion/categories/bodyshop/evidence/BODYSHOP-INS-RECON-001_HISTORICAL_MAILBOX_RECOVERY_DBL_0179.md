# Historical mailbox evidence recovery (DBL-0179)

**Purpose:** Backfill **all** relevant insurance communications from Gmail into Supabase **without duplicate ledger postings**. Dot executes; Platform runs matcher refresh after large batches.

**Scope:** March 2026 → present (India time), all insurers — not limited to ICICI deferred-GST.

---

## 1. Principles

| Do | Do not |
|----|--------|
| Create missing `mailbox_evidence` per Gmail message id | Create second `payment_advisory` with new `source_event_id` when MAIN/TDS already posted |
| Duplicate-enrich existing rows with `extracted_payment` | Call settlement post APIs from Dot |
| Use `gst_payment_status` for deferred-GST ICICI pattern | Put deferred GST in `gst_payment_inr` |
| Verify with `dotGetClaimReconState` + dry-run sync | Assume exception-only rows are sufficient |

**Ledger safety:** `sync_bodyshop_insurance_recon_for_card(repair_card_id, dry_run=true)` must show **gaps = 0** when posted equals engine targets before any live sync.

---

## 2. Per-message procedure

For each Gmail message `{id}` (newest first within each month):

1. **Lookup:** `dotLookupSourceEvent` with ids:
   - `{id}:{id}:mailbox-1`
   - `{id}:{id}:do-row-1`
   - `{id}:{id}:claim-row-1`
   - `{id}:{id}:exception-deferred-gst-1`
2. **If no `mailbox-1`:** `dotIngestEvent` mailbox_evidence (§3 DOT_OPERATING_INSTRUCTIONS).
3. **If legacy exception/deferred row exists:** duplicate ingest **same** `source_event_id` with full `extracted_payment` + `source_email_received_at` (409 merge).
4. **If consolidated report:** one ingest per **claim line** in spreadsheet (`claim-row-{n}`) **and** one `mailbox_evidence` on the message id.
5. **Refresh check:** `dotGetClaimReconState` — `has_validated_payment_advice`, effective MAIN/TDS/GST, integrity flags.

---

## 3. Phase order (operator)

Same as Dot integration §3.3b, with **§3 recovery** on every message:

1. Realtime catch-up (since last successful sync)
2. December 2026 → November → … → March 2026 (one month per prompt)

After each **500+** enriched keys, Platform **matcher refresh** (updates `insurance_recon_claim_status`; **does not** run ledger auto-sync since DBL-0179d):

```sql
SELECT public.sync_bodyshop_insurance_recon_interpreted_keys(500);
```

Returns `auto_sync: skipped`. For ledger gap review use per-card `sync_bodyshop_insurance_recon_for_card(repair_card_id, true, true)` only.

---

## 4. Cohort priorities (production-backed)

| Cohort | Signal | Recovery action |
|--------|--------|-----------------|
| **A. Missing capture** | Gmail id absent from `insurance_recon_events.source_event_id` | `mailbox_evidence` |
| **B. Deferred-GST exception-only** | `exception-deferred-gst` without postable advice (6 linked ICICI cards; 73 events) | Duplicate enrich `extracted_payment` |
| **C. Posted, no advice** | 79 cards with insurance lines, no validated advice | Enrich or postable advisory only if gaps > 0 on dry-run |
| **D. Missing timestamps** | Operational rows without `source_email_received_at` | Duplicate enrich with instant |
| **E. REF_MISSING** | MAIN posted, no UTR on lines | Enrich UTR; ledger reference update via Accounts (not Dot post) |

---

## 5. Acceptance exemplar — card #1344 (MOT18359544)

| Gmail id | Recovery |
|----------|----------|
| `1a202b1bdbb655e4` | DO present (event 142); optional mailbox enrich timestamp |
| `1a20340c6e3b7c39` | **Ingest mailbox_evidence** |
| `1a208ac5fbff8cd9` | Duplicate enrich exception 219 with `extracted_payment` + `gst_payment_status: confirmed_zero` |
| `1a23c0027c2d18ae` | **Ingest** (consolidated; per-claim rows if multi-claim) |
| `1a23f933a60a2265` | **Ingest** forwarded copy |

**Verified engine targets:** MAIN 65148, TDS 1330, GST payment 0, deferred liability 11966; auto-apply dry-run gaps 0.

---

## 6. Completion criteria for a month

- Every in-scope message id in Dot log has at least one successful ingest (201 or 409).
- No open Dot API failures without logged payload.
- Accounts spot-check: Recovery Preview advised MAIN vs posted for sample cards.

---

## 7. References

- `BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md`
- `BODYSHOP-INS-RECON-001_DBL_0179_COMPLETION_REPORT.md`