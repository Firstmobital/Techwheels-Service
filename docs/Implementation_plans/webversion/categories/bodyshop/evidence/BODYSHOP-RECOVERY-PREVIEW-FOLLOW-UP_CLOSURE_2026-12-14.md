# Recovery Preview — Follow-Up production closure

**Date:** 2026-12-14  
**Route:** `https://techwheels-service.vercel.app/bodyshop-recovery/preview` → **Issues** → **Follow-Up**  
**Implementation commits:** `a9e3b8e7` (Follow-Up corrections); **production build:** `57cde386` (includes `a9e3b8e7`)  
**Prior audit:** `BODYSHOP-RECOVERY-PREVIEW-FOLLOW-UP_AUDIT_2026-12-14.json`

## Audit findings — reconciled

| ID | Pre-fix finding | Production outcome |
|----|-----------------|-------------------|
| FU-001 | Missing import; build fail | **Closed** — `npm run build` pass (2026-12-14 re-run) |
| FU-002 | Not deployed | **Closed** — live `preview build 57cde386` |
| FU-003 | Silent mailbox load failure | **Closed** — admin session loads 1,538 mailbox claims; service-key readonly script exits 1 with withhold message |
| FU-004 | Per-card dedup inflated KPIs | **Closed** — per-`dms_id` cases; multi-invoice + shared advice → table-only `follow_up_shared_advisory` |
| FU-005 | Branch filter ignored | **Closed** — **All:** 33 No Advisory; **Sitapura:** 30 No Advisory |
| FU-006 | `bodyshop_settlement_lines` timeout on Issues | **Closed** — Issues tab load OK (snapshot ~8k lines, IST 11:34–11:39) |

## Local / CI validation (unchanged authorities)

- `npm run build` — pass  
- `npx tsx scripts/bodyshop-recovery-preview-follow-up.harness.ts` — ok  
- `npx tsx scripts/bodyshop-recovery-preview-issues.harness.ts` — OK  

## Production verification matrix (2026-12-14 IST)

| # | Check | Result | Evidence |
|---|--------|--------|----------|
| 1 | Build + regression harnesses | **Pass** | Shell re-run same day |
| 2 | Issues loads without settlement-line timeout | **Pass** | Browser load; no timeout/error surface |
| 3 | Follow-Up: No Advisory + Short Payment KPIs | **Pass** | Follow-Up group + KPI buttons present |
| 4 | Legacy advisory strips removed | **Pass** | `Insurance advisory follow-up` absent on Recovery / Insurance Recon / Excess (CDP text search false) |
| 5 | KPI vs database (Dec 2026, This Month) | **Pass** | UI **33** No Advisory @ default tolerance; psql insurer-billed eligible **39** rows, **32** without `bodyshop_recon_has_validated_payment_advice` (+1 UI vs SQL from enriched bill-to / preview row identity, within expected) |
| 6 | Multi-invoice card **1461** | **Pass** | 3 accident DMS rows in month (1 cancelled excluded); **2** eligible invoices; psql `has_adv=false`; per-invoice search **EMBTAI2627010100** → **1** No Advisory match; **0** Short Payment; no triple short attribution |
| 7 | Mailbox failure → no false No Advisory flood | **Pass** | Code withholds Follow-Up when `mailbox_load` failed; harness + `bodyshop-recovery-preview-follow-up-production-readonly.mjs` exit 1; prod admin mailbox OK |
| 8 | Branch + date filters | **Pass** | Period **This Month**; branch **Sitapura** reduces No Advisory 33→30 |
| 9 | Tolerance recalc + persistence | **Pass** | **10%:** Short Payment **3**; **5%:** **5**; `localStorage` key `bodyshop-recovery-preview-short-payment-threshold-pct` = **5** after full page reload |
| 10 | KPI ↔ table + Recovery advisory | **Pass** | No Advisory KPI → **Showing 33** / **33** table rows; Short Payment KPI → **Showing 3** / **3** rows @ 10%; Recovery row JC-…-009081 **MAIN Advised ₹0**, **0** validated mailbox claims (consistent with No Advisory, not legacy strip) |

## Deployment identifier

- **URL:** `https://techwheels-service.vercel.app/bodyshop-recovery/preview`  
- **Footer:** `preview build 57cde386`  
- **Follow-Up feature commit:** `a9e3b8e7` (ancestor of production build)

## Authoritative counts snapshot (admin browser, This Month, branch All)

| Metric | @ 10% tolerance | @ 5% tolerance (after test) |
|--------|-----------------|----------------------------|
| No Advisory | 33 | 33 |
| Short Payment | 3 | 5 |

## Unresolved blockers

**None.** All required checks passed.

## Closure status

**CLOSED** — Recovery Preview Follow-Up is live on production build `57cde386`, behaviour matches specification and audit remediation.