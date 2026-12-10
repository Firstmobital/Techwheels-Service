# DBL-0180 — Match identity & card-link preservation

**Date:** 2026-12-10  
**Migration:** `supabase/migrations/20261210100000_bodyshop_insurance_recon_match_identity_DBL_0180.sql`  
**Checks:** `supabase/sql_checks/20261210100000_insurance_recon_match_identity_DBL_0180_checks.sql`

## Problem

`refresh_insurance_recon_match` anchored insurer/claim/VRN on the **latest ingested** event only. Late mailbox enrich (e.g. event **4757**, Digit VRO with **Vehicle No: NEW**) overwrote a correct link for claim **202601381392** → repair card **1206** (`NO_CARD`, `repair_card_id` null). Recovery Preview showed **“No mail”** despite ingested VDO/dealer invoice mail.

## Fix (engine only — Dot unchanged)

- `insurance_recon_resolve_match_identity` — accumulated anchor from all active events (DO/advice priority; real VRN over placeholders).
- `insurance_recon_is_placeholder_vehicle_reg` / `insurance_recon_reg_norm_for_card_link` — **NEW**, TBA, etc. do not block claim→JC resolution.
- `insurance_recon_resolve_repair_card_for_match_key` — DBL-0157 resolver + **preserve** prior `repair_card_id` when claim-compatible and fresh resolve would clear it.
- `refresh_insurance_recon_match` — uses accumulated identity (revision `20261210-dbl-0180`).
- Backfill: `refresh_insurance_recon_match_card_link_backfill()` with **`bodyshop.insurance_recon_skip_auto_sync=1`**.

## Production apply (2026-12-10)

| Metric | Value |
|--------|------:|
| NO_CARD keys refreshed | 889 |
| Links restored (`null` → card id) | **72** |
| NO_CARD with mailbox evidence after | 817 |
| Golden claim `Go Digit\|202601381392` | card **1206**, action **OK**, mail DO **358022.96** |
| Re-refresh after golden test | still **1206** / **OK** |

### Demonstrated case

- **JC:** JC-MBTPLT-JP2-2627-007646 · **VRN:** RJ60CK2068 · **Invoice:** EMBTAI2627009561  
- **Root ingest:** VRO event **4757** (`vehicle: NEW`, ingested 2026-12-10) — not financial advice.  
- **After DBL-0180:** linked; dry-run `sync_bodyshop_insurance_recon_for_card(1206, true)` → no advice targets, **lines_posted: []** (no ledger auto-apply from matcher backfill).

### UI (Recovery Preview)

- **Unlinked mail** when JC claim matches mailbox `NO_CARD` row with operational signal (vs **No mail** = no claim-level evidence).

## Remaining NO_CARD (817)

Genuinely missing JC/claim match, conflicting VRN+claim on another card, or no operational mailbox — not placeholder-anchor regressions. Resolver still returns null for those keys.

## Financial safety

- Matcher backfill ran with auto-sync **disabled** (same pattern as DBL-0179d batch refresh).  
- Restored links do not by themselves post payment advice; live sync runs only via existing `_insurance_recon_post_ingest_card_sync` on new ingests or operator sync.