# BODYSHOP-INS-RECON-001 — E0 Read-Only Production Assessment Results

**Authorized:** E0 conditional approval (2026-12-04)  
**Executed:** Read-only SQL via Management API (`scripts/apply-sql-files.mjs` → `supabase/sql_checks/e0/*`)  
**Not done:** Schema changes, matcher changes, MCP deploy, Dot interruption, Gmail/MCP payload log review (not retained in DB)

**Evidence chain available in production:** `insurance_recon_events` (+ `payload` jsonb), `insurance_recon_claim_status`, `bodyshop_settlement_lines`.  
**Stages not verifiable from DB:** Original Gmail body, Dot chat extraction transcript, HTTP MCP request bodies (unless duplicated in `payload`).

---

## Executive summary

| Finding | Severity | Primary failure stage |
|---------|----------|------------------------|
| Matcher sums **all** non-excluded `payment_advisory` `net_inr`/`gst_inr` per claim | High | **Matcher calculation** (design) |
| GST-only remittances stored with `net_inr = gst_inr` | High | **Dot → DB ingest mapping** |
| `insurance_do` liabilities stored in `net_inr` not `do_amount_inr` | Medium | **Dot → DB ingest mapping** |
| Liability **supersession** recorded as `exception` rows only; matcher ignores | High | **Classification + matcher** |
| Disputed main advice stored but `excluded_from_post=true` not summed | Partial mitigation | **Dot ingest** (correct flag) |
| `email_date_ist` null on most recent ingests | Low | **MCP payload / Dot** |
| Multi-advisory claims common (ICICI 44, Bajaj 20) | High | **Aggregation risk** |

**GST-only candidate counts (reconciled 2026-12-04):**

| Bucket | Total | ICICI | Bajaj | Tata AIG |
|--------|------:|------:|------:|---------:|
| **Strict** (`\|net−gst\| ≤ ₹0.02`) | **129** | 93 | 31 | 5 |
| **Broad** (+ net≤0.01 or net&lt;gst) | **137** | 101 | 31 | 5 |
| **Broad-only (not strict)** | **8** | 8 | 0 | 0 |

Earlier draft incorrectly paired headline **129** with insurer split **101+31+5** (that sum is **137**, the **broad** ICICI count). Dot audit **121** — see [`BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md`](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md). **Heuristic candidates ≠ confirmed errors** without source mail.

---

## Test 1 — Tata AIG `3001672209`, UTR `DEUTH00633610586X`

### Expected (operator spec)

| Field | Expected |
|-------|----------|
| Liability (DO) | ₹20,061.03 |
| GST disclosed | ₹3,060.18 |
| TDS | ₹336.97 |
| Net advised | ₹19,724.07 |

### Stored events (production)

| id | type | net_inr | gst_inr | tds_inr | do_amount_inr | utr | excluded |
|----|------|---------|---------|---------|---------------|-----|----------|
| 60 | insurance_do | — | **2,191.20** | 336.97 | **20,061.03** | — | no |
| 116 | payment_advisory | **19,724.07** | **3,060.18** | — | — | DEUTH00633610586X | no |
| 117 | exception | — | — | — | — | — | yes (TDS discrepancy) |

### Claim status / dashboard (matcher)

| Field | Actual |
|-------|--------|
| `suggested_main` | 19,724.07 |
| `suggested_gst` | 3,060.18 |
| `suggested_tds` | null |
| `mail_do_inr` | 20,061.03 |
| `internal_do_inr` | 18,128.00 |
| `exception_codes` | DO_AMOUNT_MISMATCH, POST_MISSING |

### Posted ledger (card 1603)

No insurance `do_component` lines posted (POST_MISSING consistent).

### Stage-by-stage verification (DB + matcher)

| Stage | GST | TDS | Liability | Net advised | UTR |
|-------|-----|-----|-----------|-------------|-----|
| Event 60 (`insurance_do`) | **2,191.20** | **336.97** | **20,061.03** (`do_amount_inr`) | — | — |
| Event 116 (`payment_advisory`) | **3,060.18** | null | — | **19,724.07** | **DEUTH00633610586X** |
| `claim_status` (matcher v2) | **3,060.18** | null | `mail_do_inr` **20,061.03** | **19,724.07** (`suggested_main`) | on row |
| Operator expected (payment mail) | **3,060.18** | **336.97** (on DO) | **20,061.03** | **19,724.07** | **DEUTH00633610586X** |

**Payment advisory row matches operator expected net/GST/UTR.** TDS **336.97** appears on **DO event 60**, not event 116. **19,724.07 = 20,061.03 − 336.97** (₹0.01 rounding).

**DO GST 2,191.20 vs payment GST 3,060.18:** **Different Gmail messages** — liability `1a22be3c17c43a28` (Assessment_Sheet.pdf) vs settlement complete `1a237211f722cb24`. Payloads agree with stored columns. **Not classified as ingestion error** without comparing both source documents (assessment GST line vs remittance GST disclosure).

| Stage | Finding |
|-------|---------|
| Gmail | URLs in `gmail_references` only; bodies not in DB |
| Dot → DB | Numeric fields on 116 match expected; 60 stores liability + assessment GST component |
| Matcher | Sums **116** for main/GST; **does not** add DO GST into `suggested_gst` |
| Dashboard | `DO_AMOUNT_MISMATCH` (mail 20,061.03 vs tracker 18,128); `POST_MISSING` |

---

## Test 2 — Tata AIG `TP20038298` (events 644, 636, 765)

### Expected (operator spec)

- Earlier liability (644): ₹46,895.70  
- Revised effective liability: ₹64,111.50  
- Remittance 636: ₹63,027.92; TDS ₹1,083.58  
- Exception 765 supersedes prior liability  

### Stored events

| id | type | net_inr | gst_inr | tds_inr | utr | excluded |
|----|------|---------|---------|---------|-----|----------|
| 644 | insurance_do | **46,895.70** | — | 1,083.58 | — | no |
| 636 | payment_advisory | **63,027.92** | 9,932.26 | 1,083.58 | DEUTH00628136174 | no |
| 637 | exception | — | — | — | DEUTH… | yes |
| 765 | exception | — | — | — | DEUTH… | yes (superseding-liability-644) |

### Claim status / dashboard

| Field | Actual |
|-------|--------|
| `suggested_main` | 63,027.92 (= single payment advisory) |
| `suggested_gst` | 9,932.26 |
| `suggested_tds` | 1,083.58 |
| `internal_do_inr` | 64,111.00 (tracker ≈ revised liability) |
| `exception_codes` | AMOUNT_MISMATCH, REF_MISSING |

### Posted ledger (card 957)

| Component | Posted |
|-----------|--------|
| MAIN | 63,028.00 |
| GST | 0 |
| TDS | 1,083.58 |

### Stage-by-stage

| Stage | Finding |
|-------|---------|
| Dot / MCP | **Unverified** for numeric extract |
| DB store | Event **644** stores old liability in **`net_inr` on insurance_do** (no `do_amount_inr`); **765** flags supersession but **excluded**, not a liability revision record |
| Matcher | **Ignores** 644 for advisory sums (type ≠ payment_advisory); **does not** apply supersession → effective liability not computed |
| Dashboard | Posted MAIN ≈ remittance; **GST not posted**; REF_MISSING; old liability **not in suggested** but **remains on row 644** as active non-excluded DO event |

**Remittance duplicated?** **No** in matcher sum (one advisory).  
**Effective revised liability in KPIs?** **No** — supersession not in matcher v2.

### Payload deep-dive (events 644, 636, 765)

Full export: `BODYSHOP-INS-RECON-001_E0_PAYLOAD_DEEP_DIVE_events.json` (`scripts/e0-payload-export.mjs`).

| id | Stored vs `payload` | Notes |
|----|---------------------|-------|
| **644** | `net_inr`/`tds_inr` match payload | `insurance_do`; liability **46,895.70** in `net_inr`; Gmail `1a11a383e2f9c76e` |
| **636** | net/gst/tds/utr match | Payment advice; Dot notes payment exceeds release liability — variance, not duplicate ingest |
| **765** | exception; `excluded_from_post` true in DB | Narrative: revised liability **64,111.50** supersedes 644; UTR ties to 636; **not** applied by matcher v2 |

---

## Test 3 — ICICI Lombard `MOT18182634` (events 511, 483 + context)

### Expected (operator spec)

- Liability ₹13,696; main advice ₹11,606.76 (disputed); GST-only 511 ₹390.68; GST-only 483 ₹1,698.56  

### Stored events (full claim)

| id | type | net_inr | gst_inr | utr | excluded |
|----|------|---------|---------|-----|----------|
| 483 | payment_advisory | **1,698.56** | **1,698.56** | IN22629403047182 | no |
| 511 | payment_advisory | **390.68** | **390.68** | IN22629403047167 | no |
| 655 | insurance_do | **13,696.00** | — | — | no |
| 656 | exception | — | — | IN22627329378122 | yes |
| 705 | payment_advisory | **11,606.76** | — | IN22627329378122 | **yes** |

### Claim status / dashboard

| Field | Actual |
|-------|--------|
| `suggested_main` | **2,089.24** (= 1,698.56 + 390.68) |
| `suggested_gst` | **2,089.24** (same sum) |
| `exception_codes` | POST_MISSING |

### Stage-by-stage

| Stage | Finding |
|-------|---------|
| Dot → DB | GST-only payments stored with **net_inr = gst_inr** → classified as **MAIN** in matcher |
| DB store | Main advice **705** correctly **excluded** (disputed) |
| Matcher | **Sums 483+511 into both main and gst** → **GST-only counted as MAIN** (**confirmed Test 3 failure**) |
| Dashboard | Suggests posting ₹2,089.24 main/GST; **does not** use liability 13,696 from event 655 for posting suggestion |

**Expected effective posting main** (operator): **not** ₹2,089.24 GST-only total without main advice — **dashboard overstated for MAIN** vs business rules.

### Payload deep-dive (483, 511, 705)

| id | `payload` vs columns | Dot narrative in `gmail_references` |
|----|----------------------|-------------------------------------|
| **483** | `net_inr` = `gst_inr` = 1,698.56 | GST-only; not additive to base payment |
| **511** | `net_inr` = `gst_inr` = 390.68 | Same mail thread; second GST UTR |
| **705** | excluded true in payload + DB | BASE **11,606.76** disputed; excluded per exception 656; GST not re-counted |

---

## Test 4 — GST-only candidates (all insurers)

**Strict query:** `20261204181200_e0_gst_only_count_strict.sql` / insurer `20261204182500_e0_gst_only_insurer_strict.sql`.

| Insurer | Strict events | Broad events |
|---------|-------------:|-------------:|
| ICICI Lombard | 93 | 101 |
| Bajaj General | 31 | 31 |
| Tata AIG | 5 | 5 |
| **Total** | **129** | **137** |

**CSV exports (read-only, 2026-12-04):**

- `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_strict_prod.csv` (**129** rows)  
- `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_broad_prod.csv` (**137** rows)  
- `node scripts/e0-gst-only-export.mjs`

**Matcher impact (strict rows):** Each contributes **full amount to both `suggested_main` and `suggested_gst`** unless business rules exclude GST_ONLY (E1 `payment_component`).

**Dot 121 vs DB:** Procedure in [`BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md`](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md); run `node scripts/e0-dot-audit-diff.mjs` when Dot CSV supplied.

---

## Systematic issues — other insurers

### Multiple payment advisories per claim

| Insurer | Claims with &gt;1 advisory | Total advisory rows on those claims |
|---------|---------------------------|-------------------------------------|
| ICICI Lombard | 44 | 98 |
| Bajaj General | 20 | 86 |
| Tata AIG | 1 | 2 |

**Failure stage:** Matcher **aggregation** (no effective/supersede logic).

### `insurance_do` rows using `net_inr` for liability

**Count:** 15+ shown in sample query; widespread pattern (`net_inr` populated, `do_amount_inr` null).

**Failure stage:** **Dot field mapping → MCP `dotIngestEvent` schema usage** (liability should use `do_amount_inr` / separate liability fields).

### `email_date_ist`

Null on golden events ingested 4 Dec 2026 except event 60 (2026-11-30). **Mail received date on dashboard** falls back to ingest time — **MCP payload gap**.

---

## Security amendment (E0 → E1 design note)

Per operator §3: implement **`insurance_recon:read`** and **`insurance_recon:correct`** (names TBD) in OAuth metadata; MCP tools gated by scope; correction RPCs require `insurance_recon_can_correct` **in addition to** Bearer. **Ingest token alone must not correct.**

---

## SQL artifact index

All under `supabase/sql_checks/e0/`:

- `20261204180600_e0_events_3001672209.sql`
- `20261204180700_e0_events_TP20038298_all.sql`
- `20261204180800_e0_events_MOT18182634_all.sql`
- `20261204180900_e0_gst_only_totals.sql` (broad insurer totals)
- `20261204181200_e0_gst_only_count_strict.sql`
- `20261204182000_e0_gst_only_reconcile_counts.sql`
- `20261204182100_e0_gst_only_export.sql` / `20261204182110_e0_gst_only_strict_export.sql`
- `20261204182400_e0_gst_only_broad_only_events.sql` (8 ICICI rows)
- `20261204182500_e0_gst_only_insurer_strict.sql`
- `20261204182600_e0_event_60_116_gmail.sql`
- `20261204181000_e0_insurer_multi_advisory.sql`
- `20261204181400_e0_posted_three_cards.sql`

---

## E1 deliverables (`main`, not deployed to production)

| Document | Path |
|----------|------|
| Technical contracts | `BODYSHOP-INS-RECON-001_E1_TECHNICAL_CONTRACTS.md` |
| Security design | `BODYSHOP-INS-RECON-001_E1_SECURITY_DESIGN.md` |
| Historical correction strategy | `BODYSHOP-INS-RECON-001_E1_HISTORICAL_CORRECTION_STRATEGY.md` |
| Matcher v3 shadow plan | `BODYSHOP-INS-RECON-001_E1_MATCHER_V3_SHADOW_PLAN.md` |
| Regression test plan | `BODYSHOP-INS-RECON-001_E1_REGRESSION_TEST_PLAN.md` |
| Proposed migrations | `supabase/migrations/_proposed_e1/` (DBL-0120–0122 drafts) |

## E0 gate — what happens next (not executed now)

1. **Accounts review** this document + E1 drafts.  
2. Attach Dot **121** CSV and run dot/db diff.  
3. **Matcher v3 shadow** on branch DB before any prod matcher deploy.  
4. **Production deploy** only after Dot audit complete, W3c Phase B, UAT, regression, shadow, Accounts sign-off, explicit final approval.

**Dot / production:** No migrations, MCP deploy, OAuth scope changes, matcher changes, or historical writes during E0/E1 design work.