# BODYSHOP-INS-RECON-001 — Dot / engine responsibility boundary (DBL-0179)

**Date:** 2026-12-09  
**Ledger:** DBL-0179  
**Migration:** `supabase/migrations/20261209183000_bodyshop_insurance_recon_dot_engine_boundary_DBL_0179.sql`

## Summary

Restores the approved split: **Dot captures all relevant mailbox communications**; **Supabase reconciliation engine** interprets `extracted_payment`, combines multi-mail evidence, and drives posting eligibility. Auto-apply unchanged (`greatest(advised − posted, 0)`); historical recovery via **duplicate enrich** avoids duplicate ledger lines.

## Changes

| Area | Change |
|------|--------|
| Schema | `event_type` + `mailbox_evidence` (always excluded from post) |
| Ingest | `extracted_payment` duplicate merge; UTR enrich on exception/mailbox |
| Engine | `sum_insurance_recon_engine_extracted_component` + layered effective sums |
| Setting | `engine_interpret_extracted_payment` default `true` |
| MCP | `dotIngestEvent` accepts `mailbox_evidence` + `extracted_payment` |
| Dot doc | §2 boundary, §4.1b payload, §3.3d historical recovery |
| UI | Advice mail timeline includes mailbox + deferred-GST exception rows |

## Validation (production, 2026-12-09)

- Migration **DBL-0179** applied via Management API.
- Card **#1344** / `ICICI Lombard|MOT18359544`:
  - Duplicate enrich on `1a208ac5fbff8cd9:…:exception-deferred-gst-1` → `extracted_payment_enrich.enriched=true`, `source_email_received_at` instant 2026-11-23T19:20:43+05:30.
  - `bodyshop_recon_has_validated_payment_advice` = **true**; effective MAIN/TDS **65148 / 1330**; GST **0**.
  - `sync_bodyshop_insurance_recon_for_card(1344, dry_run=true)` → gaps **main/tds/gst = 0**, `lines_posted` **[]** (no duplicate posting).
- sql_checks: `supabase/sql_checks/20261209183000_bodyshop_insurance_recon_DBL_0179_dot_engine_boundary_checks.sql`
- **Note:** `action_code` may remain `REF_MISSING` until UTR is copied to posted ledger references (pre-existing; unrelated to capture boundary).

## Remaining blockers

1. **Dot execution** — ingest missing Gmail messages and `mailbox_evidence` for all five MOT18359544 mails.
2. **Production migration** — apply DBL-0179 + 0179b/c/d. Bulk `sync_bodyshop_insurance_recon_interpreted_keys(n)` refreshes matcher only (0179d; no ledger auto-sync in batch).
3. **MCP deploy** — `supabase functions deploy insurance-recon-mcp` so Dot sees new schema.
4. **Legacy cohort** — 6+ ICICI keys with exception-only deferred GST need §3.3d duplicate enrich (not ledger repost).

## Dot operating instructions (short)

See `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` §2 and §3.3d.