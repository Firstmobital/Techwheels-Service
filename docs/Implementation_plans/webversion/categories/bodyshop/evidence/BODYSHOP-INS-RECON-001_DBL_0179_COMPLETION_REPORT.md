# DBL-0179 — Completion report (Dot / engine boundary)

**Status:** COMPLETE  
**Date:** 2026-12-09  
**Ledger:** DBL-0179 (**VERIFIED**) + 0179b GST semantics  
**MCP:** `insurance-recon-mcp` deployed prod 2026-12-09 (`sbp_…` CLI)  
**Web:** `npm run build` pass — deploy via `git push origin main` → Vercel (project linked to repo)

## Executive summary

Dot must capture **all** relevant insurance emails; Techwheels reconciles multi-mail evidence, duplicate detection, revisions, and posting eligibility. Historical recovery uses **duplicate enrich** on stable `source_event_id` values so mailbox evidence can be restored **without duplicate ledger postings**.

## Deliverables

| Deliverable | Location |
|-------------|----------|
| DB migration 0179 | `supabase/migrations/20261209183000_bodyshop_insurance_recon_dot_engine_boundary_DBL_0179.sql` |
| DB migration 0179b | `supabase/migrations/20261209190000_bodyshop_insurance_recon_extracted_gst_semantics_DBL_0179b.sql` |
| sql_checks | `supabase/sql_checks/20261209183000_bodyshop_insurance_recon_DBL_0179_dot_engine_boundary_checks.sql` |
| Dot operating instructions | `BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md` |
| Historical recovery | `BODYSHOP-INS-RECON-001_HISTORICAL_MAILBOX_RECOVERY_DBL_0179.md` |
| Integration (updated) | `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` |
| MCP | `supabase/functions/insurance-recon-mcp/index.ts` |
| Web | `src/lib/insuranceReconAudit.ts` |

## Engine behaviour (verified design)

| Scenario | Authority | Posting safeguard |
|----------|-----------|-------------------|
| Multiple emails / one claim | Multiple events / `match_key`; `sum_insurance_recon_effective_component` + dedup fingerprints | Auto-sync: `gap = greatest(target − posted, 0)` |
| Multiple claims / consolidated mail | One `source_event_id` per claim row | Same |
| Duplicate mailbox + typed advisory | Financial fingerprint dedup; extracted sums skipped when advisory fp matches | No second post |
| Revised advisory | `supersedes_event_id` / newer ingest | Matcher refresh |
| Ambiguous amounts | `mailbox_evidence` + `extracted_payment`; engine interprets | excluded_from_post on capture |
| Unknown vs zero GST | `gst_payment_status` / `insurance_recon_extracted_gst_effective_inr`; integrity `gst_payment_unknown` | Deferred GST never in GST sum |

## Production verification (2026-12-09)

| Check | Result |
|-------|--------|
| Migrations 0179 + 0179b applied | Pass |
| MCP `insurance-recon-mcp` deploy | Pass |
| Card #1344 validated advice MAIN/TDS | 65148 / 1330 |
| GST effective / unknown flag | 0 / not set (`confirmed_zero`) |
| `sync_bodyshop_insurance_recon_for_card(1344, dry_run)` | gaps 0, `lines_posted` [] |
| Multi-email keys (distinct Gmail ids / match_key) | **940** |
| Mailbox + postable advisory same MAIN dedup | smoke **100** (not 200) |
| `insurance_recon_extracted_gst_effective_inr` | unknown NULL; confirmed_zero = 0 |

## Remaining operator work

1. Dot historical recovery per `BODYSHOP-INS-RECON-001_HISTORICAL_MAILBOX_RECOVERY_DBL_0179.md` (Gmail ids not in DB).
2. Accounts: align ledger **reference** for REF_MISSING where UTR known (no amount repost).

## Dot paste pointer

Use **`BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md`** as the standalone Dot system prompt attachment.