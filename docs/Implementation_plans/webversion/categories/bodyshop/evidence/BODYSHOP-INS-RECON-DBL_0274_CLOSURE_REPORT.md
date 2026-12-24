# DBL-0274 — Insurance payment auto-posting regression closure

**Date:** 2026-12-23 (IST)  
**Production:** `jmdndcphkmaljhwgzqxq`  
**Authority:** `insurance_recon_mailbox_capture_semantics_revision()` → `20261223-dbl-0274`

---

## 1. Root cause

| Layer | Finding |
|-------|---------|
| **Enabler (not rollback)** | **DBL-0179** (`ee2cad3b`, 9 Dec 2026, Vinod Bijarnia) — mailbox-first Dot capture (`mailbox_evidence`, `extracted_payment.source_facts`) without breaking legacy column-based advisories. |
| **Regression (~10 Dec+)** | Dot ingest shifted to nested **`source_facts`** (`claim_line_inr`, `net_printed_inr`, `advised_inr`, `remittance_amount_inr`, …) while events stayed `excluded_from_post` with empty `net_inr` / engine columns. |
| **Engine gap** | **`insurance_recon_derive_mailbox_extract_semantics`** (0217-era) did not promote those facts → **`bodyshop_recon_has_validated_payment_advice()` false** → **`sync_bodyshop_insurance_recon_for_card`** saw `has_payment_advice: false` → no gap auto-post. |
| **Monitoring** | Matcher could show **`action_code = OK`** while KPI main was zero despite mailbox money in `source_facts` (DBL-0245b OK default + no `MAILBOX_ADVICE_UNVALIDATED`). |
| **Why 0179 validation missed it** | Closure tested legacy promoted advisories and mailbox **rows / source_report_rows** paths; production Dot then shipped a third shape (**source_facts-only**) not in the operating contract or derive table. |

**Attribution:** DBL-0179 commit author **Vinod Bijarnia**; contract drift is operational Dot extraction (~10 Dec), not a broken sync cron. No single agent session ID in repo; alignment fix is **`BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md`** + engine revision **`20261223-dbl-0274`**.

---

## 2. Changes shipped

### Database (APPLIED production)

- **`20261223190000_bodyshop_insurance_recon_source_facts_DBL_0274.sql`**
  - `insurance_recon_apply_source_facts_semantics_dbl0274` — maps bank payee, insurer PDF, generic payment advisory `source_facts` → `main_inr` / GST / TDS.
  - `insurance_recon_match_has_mailbox_advice_money_facts` — matcher integrity probe.
  - Patched **`insurance_recon_derive_mailbox_extract_semantics`** — calls apply helper on `source_facts` branch; preserves DBL-0179 rows/report_rows paths.
  - Patched **`refresh_insurance_recon_match`** — exception **`MAILBOX_ADVICE_UNVALIDATED`** → **`POST_MISSING`** when money facts exist but not validated.
  - **`insurance_recon_mailbox_capture_semantics_revision()`** — `20261223-dbl-0274`.
- **`supabase/sql_checks/20261223190000_bodyshop_insurance_recon_source_facts_DBL_0274_checks.sql`** — smoke (Royal bank payee, Digit insurer PDF).
- **`20261223193000_insurance_recon_ingest_health_mailbox_advice_DBL_0274b.sql`**
  - Ingest health: `mailbox_advice_unvalidated_linked`, `mailbox_advice_ok_but_unvalidated`; marks ingest **`schedule_interrupted`** when unvalidated linked cards exist.

### Dot contract

- **`BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md`** — canonical **`source_facts`** keys documented; engine owns posting interpretation.

### Web (built locally; **publish via `git push origin main` / `npm run publish:safe` when authorized**)

- **`bodyshopRecoveryPreviewAppliedAutoOps.ts`** — friendly RPC errors; admin message for `permission denied` (fixes Operations **`[object Object]`**).
- **`BodyshopRecoveryPreviewPage.tsx`** — error message extraction.
- **`InsuranceReconIngestHealthPanel.tsx`** + **`insuranceReconIngestHealth.ts`** — surface mailbox unvalidated counters.

### Recovery tooling

- **`scripts/run-dbl-0274-source-facts-recovery.mjs`** — enqueue + deferred drain (DBL-0273/0218 pattern).

---

## 3. Affected population & financial recovery

**Audit cohort (Dec 10+ mailbox `source_facts` advice events):**

| Metric | Production after DBL-0274 + drain |
|--------|-----------------------------------|
| Distinct `match_key` (source_facts advice) | **325** |
| Linked repair cards | **312** |
| Engine-validated advice (`bodyshop_recon_has_validated_payment_advice`) | **309** (+ legacy overlap → **503** linked validated rows in broader Dec10 query) |
| Linked cards with money facts but **not** validated | **0** |
| Sum effective MAIN (linked, source_facts cohort) | **₹1,04,82,185.41** (full event cohort; audit’s **₹6,18,452.65** was a stricter 39-claim proxy undercount) |

**Historical recovery:** Batch matcher refresh + **`insurance_recon_drain_deferred_card_sync`** (DBL-0273, 40×/run) processed **~470+** queued card syncs with **`synced_ok`** counts; no duplicate posting architecture added.

**Remaining posting exceptions (not semantics regression):**

| Case | VRN / key | Reason |
|------|-----------|--------|
| FOC | RJ60CB4112 `Bajaj General\|OC271401187000002314` | `sync` **skipped** `cash_or_foc` — by design |
| Duplicate financial evidence | RJ45CT8177 `Bajaj General\|OC271401180100004283` | **flagged** `duplicate_financial_evidence` |
| Multi match-key card | RJ60CJ1351 `ICICI Lombard\|MOT17945896` | **flagged** `multiple_financial_match_keys` |
| REF_MISSING with ledger aligned | RJ60CH5936, RJ54CB5000 (Royal Sundaram) | **MAIN posted** (₹20,447 / ₹43,482); exception is **UTR/reference** capture only |

**NO_CARD / claim mismatch** (e.g. RJ26CB7116, RJ60CK0879) remain separate from this fix.

---

## 4. Reported vehicles

### Card 1676 — JC 2627-003074 / 23BH2698D

- **Advice auto-apply ran** (23 Dec ~15:02 IST, `verified_live` per prior investigation).
- Ledger: MAIN/GST/TDS net **₹15,255.43**; TDS **₹0.43** auto + **₹263.57** manual = **₹264** target — not a ₹0.43 vs ₹264 defect.
- **`action_code`:** OK; effective MAIN **₹12,624.07**; `do_payment_status` partial (customer leg separate).
- **Advice mail “Unverified”** in gap UI = mailbox touch/provenance display, not “advice not applied.”

### User VRNs (Royal / Digit batch ~17 Dec)

- **RJ60CH5936** — `Royal Sundaram|PT01050863`, effective MAIN **₹20,447**, posted MAIN **₹20,447**, `do_payment_status` **received**.
- **RJ54CB5000** — `Royal Sundaram|PT01050465`, effective MAIN **₹43,482**, posted MAIN **₹43,482**, **received**.

---

## 5. Production verification evidence

1. **Semantics revision:** `insurance_recon_mailbox_capture_semantics_revision()` = **`20261223-dbl-0274`**.
2. **sql_checks:** DBL-0274 smoke **PASS** on apply.
3. **Validation gate:** `mailbox_advice_unvalidated_linked` = **0** via `get_insurance_recon_ingest_health()`.
4. **Auto-post path:** Deferred drain **`synced_ok: 30`** per batch with revision **`20261223-dbl-0273`** (timeout-safe sync preserved).
5. **End-to-end chain (engine):** Ingest → **`refresh_insurance_recon_match`** → derive **`source_facts`** → validated advice → **`_insurance_recon_post_ingest_card_sync`** / deferred queue → **`sync_bodyshop_insurance_recon_for_card`**.

### Not yet closed in this pass

- **Vercel web** deploy for Operations UI + ingest health display (**requires authorized `main` push**).
- **Live Dot ingest** of a **new** mailbox message after deploy — confirm without manual SQL refresh (recommended: watch next payment advice → Recovery preview Applied Auto lane + ledger within one deferred drain cycle).
- **OAuth `offline_access`** fix in `dotReconOAuth.ts` — edge deploy + user reconnect (separate from posting semantics).

---

## 6. Recurrence prevention

1. **Revision token** `insurance_recon_mailbox_capture_semantics_revision()` on every promoted extract.
2. **Dot operating doc** lists accepted `source_facts` keys; engine remains interpretation authority.
3. **Matcher** surfaces **`MAILBOX_ADVICE_UNVALIDATED`** as **`POST_MISSING`**, not silent OK.
4. **Ingest health** exposes unvalidated mailbox advice counts and treats them as **schedule_interrupted**.

---

## 7. Files reference

- Migration: `supabase/migrations/20261223190000_bodyshop_insurance_recon_source_facts_DBL_0274.sql`
- Monitoring: `supabase/migrations/20261223193000_insurance_recon_ingest_health_mailbox_advice_DBL_0274b.sql`
- Dot: `docs/.../BODYSHOP-INS-RECON-001_DOT_OPERATING_INSTRUCTIONS_DBL_0179.md`