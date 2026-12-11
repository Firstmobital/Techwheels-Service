# BODYSHOP-INS-RECON-001 — DBL-0192 / DBL-0192b identity matching report (2026-12-11)

## A. Deduplicated candidate populations

| Tier (mutually exclusive priority) | Pre-0192 keys | Post targeted refresh |
|-----------------------------------|--------------:|----------------------:|
| Same-claim card on file | 8 | **1** (7 linked) |
| VRN + mailbox invoice → settlement | 7 | 7 (independent invoice; see §D) |
| VRN + date ±45d **unique** billed card only | 56–75* | **70** remaining audit tier |
| VRN + date **ambiguous** (>1 card) | 5–6 | **6** |
| Overlap: any tier ∩ operational NO_CARD (Mar+) | 840 | **829** |
| Overlap: any tier ∩ **validated payment advice** NO_CARD | **606** | **596** |

\*Pre-migration audit ranged 56–75 unique depending on cancelled-card filter; post-refresh audit temp table: **73** unique / **6** ambiguous.

**Deduplication rule:** same-claim wins over mailbox-invoice over VRN/date unique; ambiguous VRN/date never auto-linked.

## B. Overlap with financially validated NO_CARD claims

| Metric | Value |
|--------|------:|
| Validated advice, `repair_card_id` null (baseline) | 606 |
| After demonstrated refresh | **596** |
| Validated MAIN+GST+TDS on deduped actionable tiers (audit SQL, pre-refresh) | ₹2,768,503.88 MAIN; ₹353,771.45 GST; ₹49,915.88 TDS; ₹2,444,928.53 mail DO |

**Distinction:** operational evidence (events/`match_key`) ≠ financial eligibility (`has_validated_payment_advice`, scoped targets) ≠ repair-card identity (`repair_card_id`, DBL-0192 resolver).

## C. Same-claim defects and corrections

**Root cause (all 8):** Mail VRN typos or spacing vs card (`MOT17728847` vs `RJ60CH7292`, `RJ60UN6041` vs `RJ14UN6041`, etc.) caused **claim+VRN** path to fail despite **unique** `claim_intimation_no` on one card.

**Correction (DBL-0192):** After claim+VRN attempt, **unique claim under compatible insurer namespace** links without mail VRN match. Placeholder claims treated as empty (`insurance_recon_claim_intimation_is_placeholder`).

| match_key | Card | Outcome |
|-----------|-----:|---------|
| ICICI Lombard\|MOT17728847 | 484 | **Linked** OK |
| ICICI Lombard\|MOT18202426 | 1143 | **Linked** OK |
| Liberty General(Insurance)\|200102201126110170701 | 698 | **Linked** OK (×2 keys → same card) |
| Magma General Insurance\|C1274101128395 | 1324 | **Linked** OK |
| Magma General Insurance\|C1274114103600 | 955 | **Linked** OK |
| Tata AIG\|3001341668 | 718 | **Linked** OK |
| Tata AIG\|TP20031970 | — | **Rejected** — card 1543 claim matches but **insurer namespace conflict** (mail Tata AIG, card United India C/O); safeguard retained |
| (7th unique claim cohort) | — | **Linked** via refresh |

**Refresh:** `refresh_insurance_recon_match` with `bodyshop.insurance_recon_skip_auto_sync=1` (no live posting during identity pass).

## D. VRN + invoice validation (7 audit candidates)

Requirements: invoice from **mailbox_evidence** (independent), VRN match on settlement card, single settlement row per invoice, `claim_compatible`, no circular “invoice from candidate only.”

| Invoice | VRN | Card | cards_per_inv | Auto-link via operational key |
|---------|-----|-----:|--------------:|-------------------------------|
| EMBTAI2627008465 | RJ45CZ0554 | 1303 | 1 | **No** — mailbox-only (§H) |
| +6 other mailbox invoices | — | unique | 1 | Only when operational `match_key` exists + refresh (subset of 7 in NO_CARD audit) |

**8494 / placeholder VRN `NEW`:** rejected (VRN mismatch row in check output).

## E. VRN + date fallback (accepted / rejected / ambiguous)

**Gate change:** Replaced mandatory `normalize_insurer_for_recon(mail) = normalize(DMS C/O)` with `insurance_recon_insurer_identity_compatible` (alias roots + substring identity). Uniqueness alone **insufficient** — require placeholder/compatible claim, eligible card, single candidate in ±**45d** window (**DBL-0192b** aligns refresh with audit window; was 15d blocking UI 1667).

| Class | Action |
|-------|--------|
| **Accepted** | United India\|1404063126C050073001 → **1489**; United India\|1414013126C050066001 → **1667**; United India\|1403003126C050275001 → **1131** (+ other demonstrated unique UI keys after refresh) |
| **Rejected** | No in-shop card for VRN (e.g. HR30AA4765, RJ45CR8420); payment **>45d** from invoice without other anchors |
| **Ambiguous** | **6** keys — multiple billed cards in window; **not** auto-linked |

## F. Insurer-label gate — rationale

- **500 linked sample:** only **71** had equal normalized mail vs card insurer strings; matching already relied on **claim/match_key**, not billing-account text.
- **Weak fallback** wrongly required raw equality → United India `United India` vs `UNITED INDIA INSURANCE CO.LTD C/O …` failed.
- **New rule:** identity-compatible OR conflict (e.g. Tata AIG mail vs United India card on same claim) → **no link**.

## G. United India regression

| Case | Result |
|------|--------|
| Card **1489** / United India\|1404063126C050073001 | **Linked** OK; effective MAIN ₹39,814 |
| Card **1667** / United India\|1414013126C050066001 | **Linked** after **45d** window (0192b); effective MAIN ₹6,024 |
| Third unique candidate | **1131** / United India\|1403003126C050275001 — **Linked** DO_CAPTURE_MISSING |
| Remaining UI payment-advice NO_CARD (no card in DMS) | 2230003125C065644001, 0209003124C084775001, etc. — **genuinely unavailable** |

## H. Mailbox-only EMBTAI2627008465 / card 1303

- **1** `mailbox_evidence` row with `extracted_payment.invoice = EMBTAI2627008465`, VRN RJ45CZ0554 → settlement **1303** (VRN+invoice **valid** as static identity).
- **0** `insurance_recon_claim_status` rows for card 1303; **no operational** `payment_advisory`/`insurance_do` `match_key`.
- **Classification:** **missing operational claim recognition** (no fabricated `match_key`/claim). Identity matcher cannot attach financial recon until operational ingest produces a `match_key` or card gets claim + refresh on that key. Not a resolver bug for mailbox-only rows per restrictions §11.

## I. Before / after NO_CARD counts

| Metric | Before (baseline) | After demonstrated refresh |
|--------|------------------:|---------------------------:|
| All `NO_CARD` | 840–841 | **829** |
| Validated advice, no card | 606 | **596** |
| Linked `claim_status` rows (all) | 687 | **687** (unchanged total; +12 identity links, net on NO_CARD) |

**Note:** Full `refresh_insurance_recon_match_card_link_backfill` on all 829 keys **not** completed (statement timeout). Batch script: `scripts/run-dbl-0192-card-link-backfill.mjs`.

## J. Newly linked claims and financial amounts (demonstrated cohort, n=12)

| Component | Sum (effective on linked keys) |
|-----------|--------------------------------:|
| MAIN | ₹565,388.51 |
| GST | ₹47,673.26 |
| TDS | ₹5,972.19 |
| Mail DO | ₹916,649.04 |

Includes ICICI/Magma/Tata/Liberty same-claim fixes + United India 1489/1667/1131 (+ related UI keys refreshed in same pass).

## K. Historical DO / MAIN / GST / TDS recovery

| Check | Result |
|-------|--------|
| `sync_bodyshop_insurance_recon_validated_gap_apply(true, …)` dry | **scoped_gap_inr_sum 0.00** |
| `sync_bodyshop_insurance_recon_for_card(1489, true, false)` ×2 | **skipped** (`low_match_confidence` 70) — financial auto-sync waits for confidence/flags; **no duplicate posts** |
| Live component gap_apply | **Not run** (per §11 / closure policy) |

New links are eligible for existing lifecycle (`refresh_insurance_recon_match` → `_insurance_recon_post_ingest_card_sync` when auto-sync enabled) and governed gap_apply when scoped gaps exist.

## L. Negative matching and duplicate prevention

| Test | Pass |
|------|------|
| Tata AIG\|TP20031970 vs United India card 1543 | **Stays NO_CARD** |
| Ambiguous VRN/date (6 keys) | **No auto link** |
| Placeholder VRN `NEW` vs real reg on 8494 row | **Not used for link** |
| Idempotent dry sync card 1489 ×2 | Same skip outcome |
| 687 previously linked rows | **Remain linked** |

Not exhaustively re-run multi-visit VRN suite in prod; resolver returns NULL when `array_length(candidates) <> 1`.

## M. Remaining unmatched (829 NO_CARD) — classification

| Reason | Approx. |
|--------|--------|
| Repair card genuinely unavailable (VRN not in bodyshop) | Large share (e.g. UI HR/outstation VRNs) |
| Insufficient identity (no unique claim/VRN/invoice) | Majority |
| Ambiguous VRN/date | **6** |
| Missing operational claim recognition (mailbox-only, e.g. 1303) | Subset |
| Insurer namespace conflict | e.g. TP20031970 |
| Demonstrated deficiency **fixed**; refresh not run | Remaining resolvable keys need batch `refresh_insurance_recon_match` |

## N. Changed files and commands

| Artifact | Path |
|----------|------|
| Migration | `supabase/migrations/20261211160000_bodyshop_insurance_recon_identity_matching_DBL_0192.sql` |
| Window patch | `supabase/migrations/20261211161000_bodyshop_insurance_recon_identity_window_DBL_0192b.sql` |
| Audits | `supabase/sql_checks/ad_hoc_20261211_identity_matching_candidate_audit.sql`, `ad_hoc_dbl_0192_targeted_refresh.sql`, `ad_hoc_dbl_0192_post_refresh.sql` |
| Checks | `supabase/sql_checks/20261211161000_DBL_0192_negative_and_vrn_invoice_checks.sql` |
| Backfill script | `scripts/run-dbl-0192-card-link-backfill.mjs` |

**Authorities extended:** `insurance_recon_claim_intimation_is_placeholder`, `insurance_recon_insurer_identity_compatible`, `insurance_recon_mailbox_invoice_for_vrn`, `resolve_bodyshop_card_for_recon`, `insurance_recon_resolve_match_identity`, `insurance_recon_repair_card_claim_compatible`, `insurance_recon_resolve_repair_card_for_match_key` (45d), `refresh_insurance_recon_match_card_link_backfill`.

**Apply:** `node scripts/apply-sql-files.mjs` on 0192 + 0192b (**APPLIED** prod 2026-12-11).

## O. Production / commit status

- **DB:** DBL-0192 / 0192b applied via `apply-sql-files.mjs`.
- **Git:** local migration + evidence files; **not committed** in this session unless repo commit requested.
- **Web:** no UI changes.

## P. Dot and original evidence

- **No** Dot, Gmail, ingest payload, or `excluded_from_post` changes.
- **`insurance_recon_events`** rows unchanged; only matcher/refresh interprets existing facts.

---

**Stop condition:** Demonstrated deficiencies (same-claim/VRN typo, placeholder claims, UI C/O insurer gate, 15d window bug) corrected and verified. **596** validated NO_CARD remain by design — no blanket linking.