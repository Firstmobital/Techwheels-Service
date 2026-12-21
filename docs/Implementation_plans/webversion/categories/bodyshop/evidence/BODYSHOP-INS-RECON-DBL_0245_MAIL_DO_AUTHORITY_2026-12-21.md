# DBL-0245 — Authoritative mail DO reconciliation (21 Dec 2026)

## Root cause

DBL-0221b reintroduced a **sync gate** that excluded `DO_AMOUNT_MISMATCH` from the DO-only confidence path (`sync_bodyshop_insurance_recon_for_card`), and Operations KPIs treated mismatch and confidence &lt; 80 as **Blocked**. That reversed DBL-0173 intent: email DO is liability authority; card DO should reconcile to mail.

## Authority extended

- `sync_bodyshop_insurance_recon_for_card` — mail DO path at confidence ≥ 70 with claim compatibility; mismatch does not block.
- `bodyshop_recon_do_liability` / `_bodyshop_insurance_recon_capture_do` — unchanged; upward/downward via `should_capture`.
- `refresh_insurance_recon_match` — `DO_AMOUNT_MISMATCH` in `exception_codes` only when card linked; `action_code` defaults OK (0245b).
- `insurance_recon_auto_apply_do_reconcile_batch` + deferred drain — automatic execution queue for awaiting reconcile.
- Ops helpers + `_bodyshop_applied_auto_ops_lane` / `_bodyshop_applied_auto_ops_details`.

## Files

- `supabase/migrations/20261221110000_bodyshop_insurance_recon_mail_do_authority_DBL_0245.sql`
- `supabase/migrations/20261221111000_bodyshop_insurance_recon_mail_do_action_hotfix_DBL_0245b.sql`
- `supabase/sql_checks/20261221110000_bodyshop_insurance_recon_mail_do_authority_DBL_0245_checks.sql`
- `src/lib/bodyshopRecoveryPreviewAppliedAutoOps.ts`, `src/pages/BodyshopRecoveryPreviewPage.tsx`

## Engine eligibility (before → after)

| Condition | Before | After |
|-----------|--------|-------|
| DO-only path with `DO_AMOUNT_MISMATCH` in exceptions | Skipped (`low_match_confidence`) | Allowed if confidence ≥ 70 + claim compatible |
| Matcher `action_code` for card + mismatch only | `DO_AMOUNT_MISMATCH` | `OK` (exception retained) |
| Ops **Blocked** (DO) | Mismatch, capture missing, conf &lt; 80 | Identity incompatible / conf &lt; 70 with financial mail |
| Ops **Eligible** | Included `NO_CARD` | Card-linked execution queue only |

## Regression cases (production, automatic batch)

Executed: `SELECT insurance_recon_auto_apply_do_reconcile_batch(20, NULL);` (revision `20261221-dbl-0245`).

| JC | Before settlement DO | Mail DO | After settlement DO | Auto apply |
|----|---------------------:|--------:|--------------------:|------------|
| 2627-004636 Liberty | 11,908 | 44,177 | 44,177 | yes |
| 2627-003963 Oriental | 24,846 | 13,625 | 13,625 | yes |
| 2526-006416 Universal Sompo | 4,29,547 | 4,29,548 | 4,29,548 | yes |
| 2627-002900 Tata AIG | 2,99,630 | 2,99,630.50 | 2,99,630 | within ₹0.50 — aligned |
| 2627-003371 Tata AIG | 3,35,780.57 | 3,35,780.57 | 3,35,780.57 | already aligned |

## Historical dry-run (read-only at apply time)

Remaining `bodyshop_recon_ops_do_awaiting_reconcile`: 5 cases; upward 3 (₹57,427 gross delta), downward 2 (₹6,082). No unrestricted backfill run.

## Validation

```bash
psql … -f supabase/sql_checks/20261221110000_bodyshop_insurance_recon_mail_do_authority_DBL_0245_checks.sql
```

## Deployment

- **Database:** APPLIED production 2026-12-21 (`20261221-dbl-0245` + `0245b`).
- **Web:** label/help copy pending `main` push (Vercel Git integration).

## Remaining blockers

- Population backfill for historical mismatch beyond the reconcile batch capacity — needs governed batch job approval.
- JC 2627-002900: ₹0.50 mail vs card — within precision authority; no capture (by design).