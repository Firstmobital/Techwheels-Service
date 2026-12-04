# E0 — Dot 121 vs database GST-only reconciliation

**Status:** Read-only analysis (2026-12-04). **Dot export not in repository** — diff script ready when Accounts/Dot attach CSV.

## Headline count reconciliation (129 vs 137 vs 121)

| Bucket | Count | Definition |
|--------|------:|------------|
| **Strict** | **129** | Operational `payment_advisory`, not excluded, `gst_inr > 0`, `\|net_inr − gst_inr\| ≤ ₹0.02` |
| **Broad** | **137** | Strict **or** `net_inr ≤ 0.01` **or** `net_inr < gst_inr` (rounding / partial net) |
| **Broad-only (not strict)** | **8** | All **ICICI Lombard** — net stored as whole rupees, GST has paise (e.g. net 2,828.00 vs GST 2,828.26) |
| **Dot self-audit** | **121** | Per operator citation; **exact filter not exported to Techwheels** |

### Insurer breakdown (corrected)

| Insurer | Strict (129) | Broad (137) | Δ |
|---------|-------------:|------------:|--:|
| ICICI Lombard | 93 | 101 | 8 (= broad-only set) |
| Bajaj General | 31 | 31 | 0 |
| Tata AIG | 5 | 5 | 0 |

**E0 report error corrected:** An earlier draft stated insurer split **101 + 31 + 5** alongside headline **129**. The **101** figure is the **broad** ICICI count; **strict** ICICI is **93**. SQL: `supabase/sql_checks/e0/20261204182500_e0_gst_only_insurer_strict.sql`.

**Not a confirmed data defect:** Broad-only rows are **heuristic GST-only candidates** where Dot rounded **net** to whole rupees while **gst_inr** retains paise. Classifying them as ingestion errors requires **source mail or attachment** review (not in DB).

### Dot 121 vs DB 129 (hypotheses — not mutually exclusive)

1. **Heuristic alignment:** If Dot applied a filter closer to **broad** but excluded **16** events for other reasons → 137 − 16 = 121 (unverified without Dot export).
2. **Strict + timing:** If Dot used **strict** (129) at an **earlier scan**, **8** events ingested after Dot’s audit → 129 − 8 = **121** (plausible; verify with `ingested_at` on unmatched rows).
3. **Operational id filter:** `insurance_recon_event_is_operational(source_event_id)` may drop rows Dot still lists (or vice versa for W3c/smoke) — compare `source_event_id` on diff.

**Arithmetic note:** **129 − 8 (broad-only) = 121** exactly. That does **not** prove Dot uses “strict minus broad-only”; it is a **lead** to validate with Dot’s CSV and filter description.

## Artifacts

| File | Rows | Purpose |
|------|-----:|---------|
| `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_strict_prod.csv` | 129 | Primary E0 candidate population (strict) |
| `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_broad_prod.csv` | 137 | Full broad heuristic + `e0_heuristic_bucket` |
| `BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_prod.csv` | 137 | Alias of broad export |

Export: `node scripts/e0-gst-only-export.mjs` (read-only SELECT).

### Broad-only event IDs (production)

118, 119, 120, 121, 122, 123, 124, 125 — SQL `20261204182400_e0_gst_only_broad_only_events.sql`.

## Three-way diff procedure (when Dot CSV available)

1. Save Dot audit as `docs/.../evidence/DOT_GST_ONLY_AUDIT_121.csv` (or pass path as argv).
2. Run: `node scripts/e0-dot-audit-diff.mjs <dot.csv> [strict_prod.csv]`
3. Output: `BODYSHOP-INS-RECON-001_E0_DOT_DB_DIFF.json` with `db_only_event_ids`, `dot_only_sample`, `overlap_count`.

**Match keys (in order):** `event_id`, `source_event_id`, `(claim_norm|claim_raw)+utr`, Gmail hex from `#all/<id>` in references.

**Do not** treat `db_only` or `dot_only` as confirmed classification errors without source evidence.

## Scan timestamp / filter checklist

- [ ] Dot audit `generated_at` vs max(`ingested_at`) on DB strict set  
- [ ] Dot excluded `excluded_from_post` or disputed mains?  
- [ ] Dot insurer normalisation vs `match_key`  
- [ ] W3c OAuth smoke events excluded on DB via `insurance_recon_event_is_operational`  
- [ ] Whether Dot counts **rows** vs **distinct claims** (121 may be claims not events)