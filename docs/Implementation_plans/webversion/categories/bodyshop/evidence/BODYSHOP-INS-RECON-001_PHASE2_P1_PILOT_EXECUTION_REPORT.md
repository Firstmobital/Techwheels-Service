# Phase 2 P1 — Production pilot execution report

**Date:** 2026-12-05 (IST)  
**Commits:** `0e8b5042` (code + DBL migrations), `2d1b6d67` (pilot manifest)  
**Pilot outcome:** **PASS**

---

## 1. Commit and deployment

| Item | Status |
|------|--------|
| Push to `main` | **Done** |
| DBL-0130 / DBL-0131 on production | **Applied** (psql) |
| Vercel | Git-linked; `https://techwheels-service.vercel.app/` live — confirm deployment commit in Vercel UI |
| Excluded from git | Full recovery JSON payloads, credentials |

---

## 2. Operational health (post-pilot)

| Check | Result |
|--------|--------|
| Last ingest | 2026-12-05 **10:00 IST** |
| Latest event id | **3199** |
| OAuth | Refresh **~09:57 IST** OK |
| Ingestion | **Dot → MCP** |
| Gmail worker | **`not_required`** |
| Stall warning | **False positive fixed** in production UI after Vercel deploy |
| Matcher | **v2** |

---

## 3. Duplicate rule safety

Dedup is scoped to **one `match_key`** (canonical insurer + claim). Fingerprint: **UTR + net + gst + payment_component**; null UTR → no dedup. Payment date excluded so SBI schedule + advice rows dedupe correctly. Representative row = **lowest event `id`**. All source events retained; `DUPLICATE_FINANCIAL_EVIDENCE` remains where duplicate slices exist.

---

## 4. Recovery

- **Manifest:** [BODYSHOP-INS-RECON-001_P1_PILOT_RECOVERY_MANIFEST.json](./BODYSHOP-INS-RECON-001_P1_PILOT_RECOVERY_MANIFEST.json) (22 keys, before-state, watermark event **3199**)
- **Rollback:** `node scripts/insurance-recon-phase2-p1-pilot-execute.mjs --apply --rollback` (disables dedup, re-refreshes pilot keys)

---

## 5. Activation

| Setting | Value |
|---------|--------|
| `financial_duplicate_dedup` | **`true`** |
| `financial_duplicate_dedup_revision` | **`20261205-dbl-0130`** |
| Pilot refresh | **22** keys (20 UTR duplicate groups + golden set) |

Non-pilot keys still show **pre-dedup** `claim_status` until batched refresh — expect **mixed revision** on aggregate KPIs.

---

## 6. Pilot results

### SBI MVO4114047

| | Before | After |
|---|--------|-------|
| Main | ₹5,39,751.62 | **₹2,69,875.81** |
| TDS | ₹9,306 | **₹4,653** |
| Liability | ₹2,74,528.81 | **₹2,74,528.81** |
| Events 75 / 2806 / 319 | active | **active** |

### Controls

- **ICICI MOT18182634** — GST ₹2,089.24; Main not double-counted  
- **Tata AIG** golden keys — unchanged legitimate totals  
- **Bajaj** pilot keys — refreshed; Main/GST splits preserved on sample  

All **20** shadow UTR duplicate groups covered by the 22-key refresh list.

---

## 7. Dashboard / posting

Pilot keys use deduped `suggested_*` / `effective_*`; `integrity_flags.financial_duplicate_dedup: true`. Posting prefill blocked on duplicate exception. **No ledger posting.**

---

## 8. Recommendation

| Action | GO / NO-GO |
|--------|------------|
| Keep pilot activation (`dedup=true` + 22 refreshed keys) | **GO** |
| Controlled **batched** refresh for remaining keys | **GO for approval** (not executed) |
| Unrestricted `refresh_all` | **NO-GO** |

---

## 9. Next Phase 2 sequence

Batched refresh → historical GST labeling → DO revision/supersession → centralized outstanding → partial/supplementary payments → auto recalc on ingest → Accounts server approval → exception automation.

---

## 10. Dot

Unchanged — ingest only; register **not** issued.