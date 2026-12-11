# BODYSHOP-INS-RECON-001 — DBL-0195 consolidated verification and financial recovery closure

**Date:** 2026-12-11  
**Migration:** `supabase/migrations/20261211200000_bodyshop_insurance_recon_engine_alias_sync_DBL_0195.sql`  
**Checks:** `supabase/sql_checks/20261211200000_insurance_recon_engine_DBL_0195_checks.sql` (governed assertions; prod **PASS** 2026-12-11)

---

## A. DBL-0195 alias financial completeness

**Design:** Sync picks a single **primary** `match_key` via `bodyshop_recon_pick_sync_claim_row_for_card` (richest scoped advice / mailbox signal). Financial targets for posting come from that key’s existing `bodyshop_recon_scoped_advice_target` authority — not a parallel matcher.

**Prod verification:**

| Check | Result |
|-------|--------|
| Magma JC 9596 / card **1337** pick | `Magma General Insurance\|C1274114104574` |
| Dry sync targets | MAIN **₹134,678**, TDS **₹2,322**, `ledger_aligned` **true** |
| Multi-alias same `claim_norm` cards (9 sampled) | Richest key carries max per-component scoped targets where financial exists (e.g. **1324**: `Magma HDI\|…` MAIN 33,992 + TDS 586 on one alias row) |
| Pick vs card-max MAIN/GST/TDS mismatch (same claim_norm, >1 key) | **0 rows** |

**Interpretation:** Selecting the richest key does **not** discard independently validated MAIN/GST/TDS that live on another insurer-alias of the **same** normalized claim when that alias row already holds the combined scoped targets (0190 dedup + scoped target per key). Splitting MAIN on alias A and GST-only on alias B without a single key holding both remains governed by per-key scoped targets; no production card in the mismatch query demonstrated omitted MAIN while pick key was active.

**No engine patch required** beyond applied DBL-0195.

---

## B. Orphan claim matching safety

**Authority:** `insurance_recon_card_tracker_claim_orphan_for_mail` + extended `insurance_recon_repair_card_claim_compatible`.

| Behaviour | Safe? |
|-----------|--------|
| JC claim never appears on any ingested event → orphan **true** | Allows **link evaluation** only (refresh/matcher), not proof that JC text is wrong |
| Placeholder JC (`BY MAIL`, etc.) | Still uses 0192 placeholder + VRN paths (0193 confidence) |
| Auto ledger post | Still requires `match_confidence ≥ 90`, validated payment advice, scoped targets, structural/excess guards — **unchanged** |
| Overwriting `claim_intimation_no` | **Not** performed by orphan logic |

**Operational examples (cohort / spot checks):**

- **1617:** Claim corrected to `33170131260390000111` (was `By Mail`); sync **eligible** — identity operator fix, not orphan auto-overwrite.
- **5 remaining confidence-70 cards:** No validated advice → `skipped:low_match_confidence` (appropriate).
- **5 `multiple_match_keys`:** Genuine multi-claim on one JC → **flagged**, no auto post.

---

## C. DBL-0192 / 0193 cohort (71 cards) after DBL-0195

| Bucket (DBL-0192 baseline) | Then (0193) | Now (0195 + prod state) |
|----------------------------|-------------|-------------------------|
| 60 × confidence **70** skipped | 6 remained @70 in cohort | **5** in cohort @70 (1334, 1417, 1526, 1529, 1673) — all **no validated advice** |
| 7 × `multiple_match_keys` | 5 remained | **5** flagged (1441, 1465, 1486, 1539, 1562); **698** and **1324** now **eligible** (alias-safe picker + richest key) |
| 4 aligned / eligible | Expanded | **18** dry **eligible**, **sum MAIN gaps 0.00** |

**Global linked cards:** `match_confidence < 90` → **9** (adds 1465/1486 unlinked thin rows, 1666, 1817 outside cohort primary row).

**Dry sync outcome histogram (71 cards, 2026-12-11):**

| Outcome | Reason | Count |
|---------|--------|------:|
| eligible | — | 18 |
| flagged | structural_component_excess | 38 |
| flagged | multiple_match_keys | 5 |
| skipped | low_match_confidence | 5 |
| flagged | mail_claim_mismatch | 4 |
| flagged | duplicate_financial_evidence | 1 |

DBL-0195 specifically resolves **alias/thin-row sync** regressions (e.g. **1337** ledger alignment); confidence mass-promotion was **0193**.

---

## D. New India ₹21,328.99 net payment (card **1617**, claim `33170131260390000111`)

| Field | Value |
|-------|--------|
| DO | ₹21,697 (email explicit) |
| Engine / scoped MAIN | **₹21,328.99** (`validated_net_payment_authority`) |
| GST / TDS | **Unknown** (not inferred) |
| DO − net MAIN | **₹368.01** — **not** posted as TDS |
| Dry sync | `eligible`, `ledger_aligned` **true** |
| Live sync | `processed`, `posted.main` **21328.99** |
| Ledger | Insurance MAIN **21328.99** (`ins-recon-amt-fix:New India_33170131260390000111:align-main`, 2026-12-11) |

DBL-0194 recognition + claim field fix + 0195 picker; no Dot or ingest changes.

---

## E. Subsequent automatic GST/TDS adjustment

**Principle (existing 0181/0183/0184/0194):** When detailed advice arrives later, incremental TDS/GST posts via scoped gaps; MAIN net authority preserved; ledger align prevents duplicate MAIN/GST cash.

**1617:** No postable TDS/GST evidence yet — no adjustment run (correct).

---

## F. Scoped MAIN null with validated advice (92-key follow-up)

| Metric | Prior note | Prod now |
|--------|------------|----------|
| Keys with validated advice, scoped MAIN ≤ 0.01 | ~92 | **172** keys |
| Of those, with scoped GST or TDS > 0 | — | **172** (100%) |

**Conclusion:** Population is **GST/TDS-only (or net-component) advice**, not omitted validated MAIN. No forced MAIN fabrication.

---

## G. Historical recovery population

**Mechanisms reused:** `sync_bodyshop_insurance_recon_for_card`, `sync_bodyshop_insurance_recon_validated_gap_apply`, `bodyshop_insurance_recon_schedule_card_recon` (no new permanent script).

| Population | Action |
|------------|--------|
| Alias-resolved (**1337**, **1324**, **698**) | Dry gaps **0**; alignment via pick + existing ledger |
| Orphan-linked (0192 backfill) | Governed by confidence + advice gates |
| Net-only (**1617**) | Live MAIN post **21328.99** |
| Remaining book | `gap_apply` dry page 1: `scoped_gap_inr_sum` **0.00**, `ledger_aligned` **475** / 500 considered |

**No indiscriminate multi-alias scheduling** — gap scanner remains scoped-gap driven.

---

## H. Expected vs actual DO / MAIN / GST / TDS (71-card cohort)

- **Eligible subset (18 cards):** dry sync **sum MAIN gaps = 0.00** (posted ledger matches scoped targets).
- **Flagged structural excess (38):** ledger intentionally below scoped advice totals (0191 safeguard) — not unapplied bugs.
- **Blocked (5+5+4+1):** no eligible scoped under-gap at dry run.

Full per-card CSV baseline remains `DBL_0193_financial_cohort.csv`; post-0195 deltas: **1617** promoted to eligible/processed; **698/1324** out of `multiple_match_keys` block for sync eligibility.

---

## I. Postings, reversals, reclassifications (this closure session)

| Type | Amount | Card / note |
|------|--------|-------------|
| MAIN post / align | ₹21,328.99 | **1617** New India net payment |
| Reversals | **0** | — |
| Reclassifications | **0** | — |

Prior governed reversals (e.g. DBL-0179c) unchanged.

---

## J. Remaining eligible unapplied amounts

- **Global validated gap apply (dry):** `scoped_gap_inr_sum` **0.00**
- Cohort eligible cards: **0** MAIN/GST/TDS scoped gaps at dry sync

---

## K. Genuine blocked amounts and reasons

| Reason | Representative |
|--------|----------------|
| `low_match_confidence` (70) | 1334, 1417, 1526, 1529, 1673 (+ 1465/1486/1666/1817 thin rows) — mostly **no validated advice** |
| `multiple_match_keys` | 1441, 1465, 1486, 1539, 1562 |
| `mail_claim_mismatch` | 637, 656, 667, 695, 872 (claim vs mail identity) |
| `structural_component_excess` | Tata/ICICI cohort — ledger below advice by design |
| `duplicate_financial_evidence` | 656 |

---

## L. Automatic scheduling and lifecycle

- Ingest → `refresh_insurance_recon_match` → conditional card sync / schedule (**0171**, **0193** refresh preserve).
- DBL-0195: sync uses **picker** before confidence/gap logic; sets `ledger_aligned` when advice present and component gaps 0.
- Net-only → full advice path: unchanged 0194 + cumulative/partial authorities.

---

## M. Duplicate prevention and idempotency

| Case | Result |
|------|--------|
| Bajaj **1592** (`OC271401180100004669`) | Dry sync ×2: gaps **0**, MAIN 19,082 / TDS 391, `ledger_aligned` **true** |
| **1617** live sync | Idempotent with existing align token line |
| Full gap dry scan | `scoped_gap_inr_sum` **0.00** |

---

## N. Authorities reused or extended

| Authority | DBL-0195 role |
|-----------|----------------|
| `bodyshop_recon_match_key_advice_richness` | **New** — score alias rows |
| `bodyshop_recon_pick_sync_claim_row_for_card` | **New** — primary sync key |
| `insurance_recon_card_tracker_claim_orphan_for_mail` | **New** — safe orphan detection |
| `insurance_recon_repair_card_claim_compatible` | **Extended** — orphan OR branch |
| `sync_bodyshop_insurance_recon_for_card` | **Patched** — picker + ledger_aligned |
| Recovery Preview advisory | **Extended** (frontend) — richest gap row, Advice · cleared |
| 0194 net payment, 0193 confidence, 0185 gap apply, 0191 safeguards | **Unchanged** |

---

## O. Changed files, commands, validation

**Repo (on `origin/main`, includes migration + UI):**

- `supabase/migrations/20261211200000_bodyshop_insurance_recon_engine_alias_sync_DBL_0195.sql`
- `supabase/sql_checks/20261211200000_insurance_recon_engine_DBL_0195_checks.sql`
- `src/lib/bodyshopRecoveryPreviewAdvisory.ts`, `BodyshopRecoveryPreviewPage.tsx`, harness
**Commands run (prod pooler psql, `.env.local`):**

```bash
psql -f supabase/sql_checks/20261211200000_insurance_recon_engine_DBL_0195_checks.sql
node scripts/bodyshop-recovery-preview-advisory.harness.ts
SELECT refresh_insurance_recon_match('Bajaj General|OC271401187000002171');
SELECT sync_bodyshop_insurance_recon_for_card(1817, false, false);
```

`DBL-0195` recorded in `docs/shared/reference/DB_CHANGE_LEDGER.md`.

---

## P. Production migration and web deployment

| Artifact | Status |
|----------|--------|
| DBL-0195 SQL functions + sync patch | **Applied** prod (governed checks **PASS**) |
| DBL-0194 | **Applied** (prior session) |
| Vercel **Production** | GitHub deployment **`1a738613`** (2026-12-11); includes Recovery Preview advisory (`cd1ea4b5` ancestor) + closure evidence commit |
| Authenticated UI spot-check | See **§DBL-0195 operational closure** below |

---

## DBL-0195 operational closure (final publication)

### Card **1817** (JC 007486, `Bajaj General|OC271401187000002171`)

| Step | Result |
|------|--------|
| Root cause | **Stale** `match_confidence` **70** on the only linked key; `insurance_recon_compute_match_confidence` already **90** (empty JC claim = placeholder, VRN + Bajaj `invoice_account`, validated advice). Not a secondary-key split — advice lives on the linked key. |
| Action | `refresh_insurance_recon_match('Bajaj General|OC271401187000002171')` |
| After refresh | `match_confidence` **90**, `action_code` **OK** |
| Dry / live sync | **eligible** / **processed**, `ledger_aligned` **true**, targets MAIN **57,063** / GST **10,482** / TDS **1,166** |
| Ledger | Insurance MAIN/GST/TDS already matched targets; live sync **idempotent** (`lines_posted` empty) |
| Blocker | **None** after refresh |

---

## Q. Dot, evidence, and outstanding calculations

| Constraint | Held |
|------------|------|
| Dot / Gmail ingest / payloads / exclusions | **Unchanged** |
| Global confidence floor (90 for auto post) | **Unchanged** |
| Approved outstanding / insurance_due formulas | **Unchanged** |
| No synthetic financial evidence | **Yes** |

---

## Stop condition assessment

| Criterion | Met |
|-----------|-----|
| Demonstrated alias sync deficiency (1337) | **Fixed** in prod |
| Independently validated unblocked gaps | **1617** MAIN applied; global dry gaps **0** |
| Future automatic processing | Picker + existing triggers verified dry |
| Genuine exceptions protected | Multi-claim, low confidence, mismatch, structural excess **still flagged** |

**Residual (by design, not engine defects):** 5 cohort + 4 other confidence-70 rows without validated advice (refresh if advice arrives later); 5 multi-claim cards; structural-excess Tata/ICICI cohort; 4 mail_claim_mismatch until claim identity corrected on JC.

**Subsequent GST/TDS on net-only cases (e.g. 1617 ₹368.01):** existing 0181–0184 / partial paths only when explicit follow-on advice ingests — not demonstrated with live mail in this closure.