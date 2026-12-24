# Insurance recon authority closure (DBL-0275) — 2026-12-24

## Delivered

| Area | Change |
|------|--------|
| **DBL-0275 migration** | Graph supersession (`exception-superseding-liability-*` + corroborating advice), United India bank+settlement corroboration, canonical `_insurance_recon_effective_mail_do` / `bodyshop_mailbox_do`, `refresh_insurance_recon_match` wrapper, **P3 liability versioning enabled** |
| **Production apply** | `node scripts/apply-sql-files.mjs supabase/migrations/20261231210000_bodyshop_insurance_recon_authority_closure_DBL_0275.sql` (2026-12-24) |
| **Backfill** | `node scripts/bodyshop-insurance-recon-authority-closure.mjs` — refresh + live `sync_bodyshop_insurance_recon_for_card` for all keys with positive DO bridge at run time |
| **Tracker UI** | `CarMoney.tsx` — do not show uncritical “Matches the saved DO” when `do_released_amount` differs from saved DO (needs **main** deploy via Git) |
| **Evidence** | `BODYSHOP-INS-RECON-AUTHORITY-CLOSURE_2026-12-24.json` (machine report) |

## Reference case verification (production)

### Tata AIG card 957 (`Tata AIG|TP20038298`)

| Check | Before (audit) | After |
|-------|----------------|-------|
| Active mail DO / liability | ₹46,895.70 (event 644) | **₹64,111.50** (graph DO event 11338; P3 `effective_liability_inr`) |
| Settlement `do_amount` | ₹46,895.70 | **₹64,111.50** (auto sync `insurance-recon-auto@system`) |
| Customer shortfall | ~₹19,976 (stale DO) | **₹2,760.50** |
| Bridge excess (MAIN+GST − mail DO) | ₹16,132.22 | **−₹2,167.16** (no longer blocked as excess) |
| UTR / MAIN / GST / TDS on claim status | Partial | **DEUTH00628136174**; suggested MAIN/GST/TDS populated |

**Note:** `do_released_amount` remains **₹63,027.92** (net paid); **₹1,083.58** TDS still `insurance_due_amount`. Integrity flag `gst_double_count_risk` / `advised_total_mismatch_inr` remains — needs insurer PDF confirmation for GST-in-DO vs additive GST, not auto-overwritten.

Original insurer mail/PDF was **not** re-fetched in this session; supersession used corroborating payment advice (event 636) per graph policy.

### United India card 821 (`United India|1406003126C050201001`)

| Check | Before (audit) | After |
|-------|----------------|-------|
| `bodyshop_recon_has_validated_payment_advice` | false | **true** |
| Bridge excess | non-zero risk | **₹0.00** |
| Mail / effective liability | ₹309,415 | **₹309,415** |

**Unresolved (genuine):** `needs_accounts_review` still **true**. Ledger TDS **₹3,423** vs liability event TDS **₹5,423** on DO event 2927 — safeguards prevented blind TDS replacement; accounts should confirm which figure matches the United India DO/settlement pack.

## Bridge-excess cohort

At backfill run, **37** match keys had `insurance_recon_partial_do_bridge_excess_inr > 0.05` (includes prior audit’s 13 plus additional Royal Sundaram / ICICI / HDFC / Bajaj / Tata keys surfaced by canonical mail DO). All were refreshed and live-synced where a `repair_card_id` exists.

Graph supersession **actions** applied where Dot `superseding-liability-{id}` rows existed with corroborating advice (957 was applied during migration smoke / first key pass).

**Still unresolved patterns** (do not auto-post):

- Positive bridge **after** sync where mail DO is low vs scoped MAIN+GST (e.g. HDFC ERGO `C230026185146` bridge ≈ ₹96,450 in JSON) — conflicting DO mail vs payment components; needs document review.
- Royal Sundaram PT/PV keys with large positive bridge — same class.
- Negative bridge (957) — MAIN+GST sum below liability DO that includes net+TDS semantics; monitor, not a posting trigger.

## Follow-up

1. **Deploy web** (`CarMoney.tsx`) to production via `main` so Tracker shows revised mailbox banner.
2. **821 TDS** — manual accounts alignment after document check.
3. **957 GST** — confirm Tata AIG advice semantics before any GST ledger adjustment.
4. Ledger row **DBL-0275** — APPLIED; VERIFIED pending metadata backup / formal sql_checks run on operator record.