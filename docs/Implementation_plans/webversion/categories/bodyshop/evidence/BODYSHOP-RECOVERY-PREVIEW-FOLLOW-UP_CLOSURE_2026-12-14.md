# Recovery Preview — Follow-Up correction & closure

**Date:** 2026-12-14  
**Route:** `/bodyshop-recovery/preview` → **Issues** → **Follow-Up**  
**Prior audit:** `BODYSHOP-RECOVERY-PREVIEW-FOLLOW-UP_AUDIT_2026-12-14.json`

## Audit findings resolved

| ID | Resolution |
|----|------------|
| FU-001 | Restored `isAdvisoryActionDrill` import; `npm run build` passes |
| FU-003 | `mailbox_load` on dataset (`ok` / `empty` / `failed`); no silent `.catch`; Follow-Up withheld when `failed` |
| FU-004 | Per-`dms_id` eligible invoices; shared validated advice on multi-invoice cards → `follow_up_shared_advisory` (table only, not KPI) |
| FU-005 | `matchesListFilters` applied to Follow-Up via `listFilters` on Issues panel |
| FU-006 | Settlement lines loaded scoped by repair card IDs (settlements + billed cards + legacy recovery), not full-table scan |

## Code (authorities reused)

- `matchesListFilters`, `aggregateMailboxByCard`, `gapByRepairCard`, `authoritativeInvoiceAmountOnRow`, `bodyshop_recon_has_validated_payment_advice` (DB, via browser RPC path)
- `parseBodyshopBillTo` / insurer identity patches on preview rows

## Validation

- `npx tsx scripts/bodyshop-recovery-preview-follow-up.harness.ts`
- `npx tsx scripts/bodyshop-recovery-preview-issues.harness.ts`
- `npm run build`

## Production SQL comparison (Dec 2026, read-only psql)

Historical audit (per-card dedup, mailbox empty in CLI): 40 eligible, 35 no advice, 1 short @ 10%.

After multi-invoice attribution (invoice rows): expect **more No Advisory rows** when multiple invoices share a card without advice; **Short Payment @ 10%** remains **single-invoice aggregate** only; **shared advisory** rows disclosed separately (not KPI-counted).

Re-run psql and admin browser after deploy for authoritative current counts.

## Deployment

- **Git push:** `a9e3b8e7` on `main` (2026-12-14).
- **Vercel production UI:** Re-verify `preview build` line shows `a9e3b8e7` (or newer) before signing off — at first check after push, production still served `e5b2f3ae` with legacy advisory strip.

## Practical browser verification

- [ ] Issues tab loads without `bodyshop_settlement_lines` timeout
- [ ] Follow-Up group + tolerance control
- [ ] Legacy advisory strips absent on Recovery / Insurance Recon
- [ ] KPI/table consistency; branch + period filters
- [ ] Mailbox failure banner if recon RPC fails (no false No Advisory flood)