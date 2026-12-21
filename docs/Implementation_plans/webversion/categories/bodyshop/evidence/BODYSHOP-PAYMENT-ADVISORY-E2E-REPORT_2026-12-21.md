# Payment Advisory — E2E Reconciliation Report (updated)

**Date:** 2026-12-21  
**Engine revision:** `20261221-dbl-0248`  
**Status:** In progress — MAIN underpost on matched cohort **closed**; Gmail OAuth **open** (final E2E blocker).

**Amount note:** Total Outstanding moved **−₹56,498.66** (~**₹56.5 thousand**, not lakh) when the eight-card MAIN gap closed.

---

## 1. Total Outstanding (operational AR — demonstrated)

| Snapshot | Sum `bodyshop_settlements.outstanding_amount` (invoiced, non–cash/FOC, active) |
|----------|--------------------------------------------------------------------------------|
| Before DBL-0247 MAIN gap closes (pre–8-card sync) | **₹53,86,299.66** |
| After 8-card MAIN posted (same day) | **₹53,29,801.00** |
| **Change** | **−₹56,498.66** (matches closed MAIN shortfall) |

This is direct production settlement AR, not a KPI estimate.

---

## 2. Why `ledger_aligned: true` on 11 cards but “8 underposted” remained

These are **different cohorts and moments in time**, not contradictory engine signals.

| Set | What it was |
|-----|-------------|
| **11 cards** (145-deep audit) | Underposted because sync was blocked by **`mail_claim_mismatch`** (JC intimation vs mail). After **DBL-0247**, live sync returned `ledger_aligned: true` with **zero component gaps** for all 11. **Zero overlap** with the next set. |
| **8 cards** (617 matched gap audit) | Different keys: partial **TDS/GST posted, MAIN = 0** while matcher KPI showed **effective MAIN = 0** (before MAIN tranche floor) → **`action_code = OK`** → **cron never ran** `post_missing`. Not a false `ledger_aligned`; they were **never synced** until manual pass. |

After manual live sync of those **8**, matched cohort shows **`underposted_any_component: 0`**, **`ledger_aligned: 480`** (+8), **`sum_under_main: ₹1.70`** (rounding).

`sync_bodyshop_insurance_recon_for_card` **`ledger_aligned`** means posted vs **`bodyshop_recon_scoped_advice_target`** at sync time. The gap audit uses the same scoped targets on **`pick_sync`** identity rows — aligned after sync.

---

## 3. MAIN underposting — matched cohort

| Metric | Pre-0247 | Post-0247b + 8-card sync | After 0248 cron sample |
|--------|----------|---------------------------|-------------------------|
| Cards underposted (any component) | 11 → 8 | **0** | Cron posted 6/10 in one `post_missing` pass |
| Sum under MAIN | ₹3,16,834 | **~₹0** | Engine-eligible blocked by mismatch: **0** |
| POST_MISSING actions | >0 | **0** (then OK with gaps — **0248** fixes drain) | Drains scoped underpost |

**DBL-0248:** Matcher KPI from `bodyshop_recon_advised_components`; `insurance_recon_auto_apply_post_missing_batch` also picks cards with **`_bodyshop_insurance_recon_has_scoped_component_underpost`** (fixes TDS-only partial posts with `action_code = OK`).

---

## 4. GST “₹3.48 lakh underposting” — corrected interpretation

The rollup **`sum_under_gst: ₹3,48,189`** in the matched gap audit **sums GST shortfall across all gap classes**, not “GST-only underpost” work queue.

From **`by_gap_class`** (same audit):

| Gap class | Cards | GST shortfall (component) |
|-----------|-------|---------------------------|
| **underposted_component** | 8 → 0 | **₹0** |
| **overposted_main** | 116 | **₹3,43,796** |
| overposted_tds | 16 | ₹4,394 |
| aligned | 472 | ₹0 |

**Conclusion:** There is **no large standalone GST underpost queue** on matched cards. The ₹3.48L figure is mostly **compound** on cards already classified as **`overposted_main`** (ledger MAIN above mail authority while GST line may still sit below mail GST target on multi-tranche keys). Fixing that requires **MAIN excess policy** (business / accounts review), not another GST gap-fill pass — **no auto down-post** by design.

---

## 5. MAIN overposting ~₹30.2L — financial correctness

| Nature | Engine behaviour | Correctness |
|--------|-------------------|-------------|
| Posted MAIN **>** scoped mail MAIN | `structural_component_excess` — sync **flags**, does **not** reverse | Protects **bank receipts** and duplicate rules |
| Mail MAIN target **= 0**, ledger MAIN **> 0** | Common after **GST-only / revised** advisories (0247 floor reduces but does not auto-reverse legacy MAIN) | Ledger may reflect **earlier valid tranche**; mail authority no longer demands that MAIN |
| Posted MAIN **>** mail with mail MAIN **> 0** | Flagged excess | Needs **per-card** mail vs receipt proof (not bulk auto) |

15-day matched cohort: most “not aligned” rows are **overposted MAIN** (e.g. Royal Sundaram **2× MAIN** on PT01049472), not missing posts. **Underpost in 15d window: 0** after sync.

---

## 6. Last 15 days (email received)

| Metric | Value |
|--------|--------|
| Advice events in DB | 29 |
| Matched cards | 18 |
| **Underposted MAIN/GST/TDS** | **0** |
| **Component-aligned** | All cards with **only underpost** — yes |
| **Fully target-aligned** | Subset; **11** dry-sync **`structural_component_excess`** (overpost — not auto-fixable) |
| 1 | `multiple_financial_match_keys` |

**Target “100% financially correct”** for **valid matched advisories** is met for **auto-applicable underpost**; **overpost** cases need accounts review, not engine gap fill.

---

## 7. Gmail / OAuth / unattended verification

| Item | State |
|------|--------|
| `mcp_oauth_session_state` | **`authorization_required`** |
| Last ingest | ~2026-12-19 15:32 IST |
| **Operator** | Re-authorize Dot MCP (Bodyshop → Insurance Recon ingest health / W3c plan). |
| **After reconnect** | Ingest + `insurance_recon_drain_deferred_card_sync` + **0248** `post_missing` pass = unattended path for new advisories on **existing** matched cards. |
| **Gold test** | One **new** Gmail advice → Email Recon → match → auto post — **blocked until OAuth**; engine side **ready** at revision **0248**. |

---

## 8. Migrations (repo)

| ID | Files |
|----|--------|
| DBL-0247 / 0247b | Identity + MAIN tranche + perf |
| DBL-0248 | Matcher KPI + scoped underpost cron drain |

Applied production via `apply-sql-files.mjs`. **Commit + `npm run publish:safe`** for Vercel (ingest health UI unchanged unless web files in commit).

---

## 9. Workstream status

| Workstream | Status |
|------------|--------|
| Matcher/sync identity | **Fixed** (0247) |
| GST-only superseding MAIN | **Fixed** (0247) |
| Historical MAIN underpost (matched) | **Closed** (−₹2.6L gap; outstanding −₹56.5k) |
| GST-only underpost queue | **None material** (rollup was mixed with overpost class) |
| 15d underpost | **Closed** |
| 15d / history MAIN overpost | **Open** — review, not auto-reverse |
| Gmail OAuth | **Operator** |
| Unattended E2E on **new** mail | **Pending OAuth** |
| **Overall E2E** | **In progress** until OAuth + one live advice proof |

---

## Evidence

- `BODYSHOP-MATCHED-ADVICE-LEDGER-GAP-AUDIT_2026-12-21.json`
- `BODYSHOP-PAYMENT-ADVISORY-E2E_2026-12-21.json`
- `DB_CHANGE_LEDGER.md` DBL-0247 / 0248