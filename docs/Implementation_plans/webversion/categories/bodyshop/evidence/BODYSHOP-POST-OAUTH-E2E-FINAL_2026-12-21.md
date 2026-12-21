# Payment Advisory E2E — Production verification (ingest recovered)

**Verified at:** 2026-12-21 ~15:27 IST  
**Engine:** `20261221-dbl-0248` · Ingest health **DBL-0249**

---

## 1. Ingestion recovery — confirmed

| Metric | Pre-gap (19 Dec) | Now |
|--------|------------------|-----|
| `mcp_oauth_session_state` | `authorization_required` | **`refresh_current`** |
| `ingest_execution_state` | `schedule_interrupted` | **`ingesting_recently`** |
| `events_last_24h` | 0 | **47** |
| `latest_event_id` | 9791 | **9839** |
| `last_api_ingest_at` | 19 Dec 15:32 | **21 Dec 15:17 IST** |
| `mcp_oauth_last_refresh_at` | stale | **21 Dec 15:14 IST** |

**Recovery batch (ids > 9791):** **47 × `mailbox_evidence`** — no new `payment_advisory` rows in this ingest window.

---

## 2. 15-day payment advisories — DB completeness (Gmail proxy)

| Measure | Count |
|---------|-------|
| Operational `payment_advisory` with email received in last **15d** | **29** (unchanged vs pre-OAuth baseline) |
| New payment advisories in recovery batch | **0** |
| Matched repair cards (non–NO_CARD) | **18** |
| NO_CARD (out of scope) | **6** |

**Interpretation:** Dot catch-up republished **mailbox evidence**, not additional payment-advice events. For the **15-day advice cohort already in Email Recon**, counts are **stable** — no missed **payment_advisory** rows appeared in DB after reconnect. True Gmail ↔ DB parity is not available without Gmail API; operational evidence is **ingest resumed + stable 15d advice keys**.

**Underposting (15d matched):** MAIN/GST/TDS underpost **₹0**.  
**Auto-applicable gap (dry):** **6** `eligible` · **11** `structural_component_excess` · **1** `multiple_financial_match_keys`.

---

## 3. Unattended pipeline (no manual card sync)

| Step | Result |
|------|--------|
| Deferred queue at start | **1** (`mailbox_ingest_live`) |
| `insurance_recon_drain_deferred_card_sync` pass 1 | **Repair card 506** → **`outcome: processed`** (automatic) |
| Further idle drain passes | `post_missing` / DO batches only; no new deferred items |

This demonstrates **automatic ledger reconciliation** on live mailbox ingest **without** manual `sync_bodyshop_insurance_recon_for_card` in this verification.

**No new payment_advisory** in recovery → **payment-advice auto-post** on a *new* advice email was **not exercised** in this window (nothing new to post).

---

## 4. Dashboard-scoped Total Outstanding

**Authority:** Recovery Preview period **2026-09-11 → 2026-12-21**; `management.total_outstanding`.

| Snapshot | ₹ |
|----------|---|
| Post-OAuth (pre-ingest, ~14:22 IST) | **82,76,555.88** |
| After ingest + auto work (~15:27 IST) | **81,34,003.40** |
| **Change** | **−₹1,42,552.48** |

| Component (after) | ₹ |
|-------------------|---|
| Insurance due | 49,49,801.48 |
| Customer due | 7,38,956.47 |
| Unallocated due | 24,45,245.45 |

Idle drain passes in this run did not move outstanding further (no new ingest during drain).

---

## 5. OAuth reliability — watch item

Ingest health may show an occasional **`refresh_failed`** with meta reason **`revoked`** on a rotated token row while session remains **`refresh_current`** and ingest continues. Monitor **`mcp_oauth_fail_after_last_refresh`** and **`events_last_1h`** over 24–72h unattended (W3c criteria).

**DBL-0249:** Re-authorize no longer permanently blocked by stale Dec 19 `refresh_failed`.

---

## 6. Remaining exceptions

| Exception | Scope |
|-----------|--------|
| `structural_component_excess` | 15d matched · no auto down-post |
| `multiple_financial_match_keys` | Identity safeguard |
| `duplicate_financial_evidence` | Dedup (idle drain) |
| NO_CARD | Excluded |
| New **payment_advisory** auto-post E2E | **Pending next real advice email** |

---

## 7. E2E checklist

| Item | Status |
|------|--------|
| Gmail ingest restored | **Yes** |
| 15d advice DB set stable / underpost closed | **Yes** |
| Mailbox ingest → auto sync | **Yes** (card 506) |
| New payment advice → auto MAIN/GST/TDS | **Not triggered** (0 new advisories) |
| DBL-0249 committed | **See git** |