# Stage 4 — matcher v3 activation & rollback

**matcher_version today:** `v2` (do not flip without approval).

## Pre-activation checklist

- [ ] Dot work queue **phase 1** (291 exception cases) materially reduced or waived
- [ ] Insurer alias policy (e.g. SBI `SBI General` vs `SBI General Insurance`) documented
- [ ] Accounts sign-off on [STAGE3_MATCHER_DIFF_SUMMARY.json](./BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json)
- [ ] Golden claims re-verified with Gmail: MOT18182634, TP20038298, 3001672209
- [ ] Correction safety **PASS** ([CORRECTION_SAFETY_RESULTS](./BODYSHOP-INS-RECON-001_CORRECTION_SAFETY_RESULTS.json))

## Activation (controlled window)

1. `UPDATE insurance_recon_settings SET value = 'v3' WHERE key = 'matcher_version';`
2. `SELECT refresh_insurance_recon_match_all('2026-03-01T00:00:00+05:30'::timestamptz);` (via admin path)
3. Monitor dashboard KPIs + `dotCompareMatcherShadow` sample set
4. **No** ledger / job-card writes

## Rollback

1. `UPDATE insurance_recon_settings SET value = 'v2' WHERE key = 'matcher_version';`
2. `refresh_insurance_recon_match_all` same since
3. If edge regression: redeploy prior MCP per GO/NO-GO §6
4. **No DROP** migrations

## Financial validation dimensions

Main · GST · TDS · DO · net advised · liability · duplicates · superseded DO · excluded evidence · TDS on DO rows.