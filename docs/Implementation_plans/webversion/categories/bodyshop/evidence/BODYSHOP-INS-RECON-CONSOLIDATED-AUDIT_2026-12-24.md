# BODYSHOP INSURANCE RECON — Consolidated evidence, liability and auto-apply audit

**Date:** 2026-12-24 (IST)  
**Phase:** Read-only audit (no financial corrections, no migrations, no Dot contract changes)  
**Production snapshot:** `BODYSHOP-INS-RECON-CONSOLIDATED-AUDIT_2026-12-24_reference_cases.json`  
**Auto-apply revision (live):** `20261221-dbl-0248`

## 1. Executive summary

Two reference cases expose a **common class of failure**: mailbox evidence exists (DO, settlement approval, payment/bank advice, supersession markers), but the **canonical authority layer** that feeds auto-apply does not consistently promote that evidence into **postable DO liability** and **validated payment components**. Safeguards (liability bridge, bank-only exclusion, `excluded_from_post`) are largely working; the weakness is **upstream evidence resolution and promotion**, not the absence of brakes.

| Theme | United India card **821** | Tata AIG card **957** |
|--------|---------------------------|------------------------|
| Mailbox richness | High (settlement approval, bank advice, liability authorization, surveyor mail) | High (Oct 8 liability, Oct 9 advice, Oct 15 liability mailbox twin, supersession exception) |
| Postable payment authority (`has_validated_payment_advice`) | **false** (effective MAIN/GST null) | **true** (MAIN/GST/TDS effective) |
| Mail DO authority | ₹3,09,415 (from **excluded** `insurance_do` #2927) | ₹46,895.70 (**active** `insurance_do` #644; supersede #765 not applied) |
| Settlement ledger | Manual MAIN + TDS (₹3,12,838 released); TDS ≠ recon TDS | Auto + manual mix; **released ₹64,111.50** vs **DO header ₹46,895.70** |
| Auto-apply today | DO captured once (Dec 12); **no** recon-driven advice posting | DO capture + ledger align (Dec 8); **stale DO** retained |
| First failure point | **Evidence promotion / classification** (bank-only & excluded rows; settlement approval not promoted to components) | **Supersession / revised liability not becoming effective mail DO** |

**Insurer-wise population (linked cards, production 2026-12-24):** advice-bridge excess **13** (ICICI 8, Tata AIG 4, HDFC ERGO 1); `AMOUNT_MISMATCH` **27**; `DO_AMOUNT_MISMATCH` **7**; `POST_MISSING` **3**; mail DO without internal DO **1**.

**Insurance reconciliation closure:** **Not ready.** Safeguards **retain.** Fix the **evidence → authority** layer class-wide before card-level corrections.

## 2. Source verification status

| Source | Status |
|--------|--------|
| Production DB (read-only SQL + dry-run `sync_bodyshop_insurance_recon_for_card`) | **Completed** |
| Repository authorities, migrations, closure reports | **Completed** |
| Original insurer Gmail / PDF attachments | **Blocked in this session** (no mailbox tool access) |
| Dot re-read of `source_facts` on mailbox rows | **Not run** (would require authorized Dot/Gmail workflow) |

Amounts labelled **verified** below are from **production `insurance_recon_events` and settlement tables** only. Gross ₹3,20,298, revised liability ₹64,111.50 from manual mail review are **reported by owner** and must be confirmed against attachments before any posting decision.

## 3. Financial breakdown — Case A (United India, card 821)

**Identity:** JC `JC-MBTPLT-JP1-2627-005835`, claim `1406003126C050201001`, match key `United India|1406003126C050201001`, recon confidence **70**. Card `claim_intimation_no` = **`BY MAIL`** (card insurer field shows IFFCO Tokio; invoice account United India — identity drift).

### Stored recon events (material)

| ID | Type | Evidence | net_inr | tds_inr | UTR | excluded_from_post |
|----|------|----------|---------|---------|-----|-------------------|
| 425 | payment_advisory | Bank advice only | 3,09,415 | — | AXISCN1513858350 | **true** |
| 2927 | insurance_do | Liability authorization | 3,09,415 | **5,423** | — | **true** |
| 769 | exception | prior conditional variance | — | — | AXISCN1513858350 | **true** |
| 5555+ | mailbox_evidence | settlement_approval, bank_advice, … | *no promoted amounts* | | | **true** |

### Derived authority (engine)

- `_insurance_recon_effective_mail_do`: **₹3,09,415**
- `sum_insurance_recon_effective_component` MAIN / GST: **null / null**
- `insurance_recon_effective_tds_inr`: **₹5,423** (from excluded DO row; not equal to ledger)
- `bodyshop_recon_has_validated_payment_advice`: **false**
- `insurance_recon_partial_do_bridge_excess_inr`: **negative** (no scoped MAIN+GST vs DO conflict in guard sense)

### Settlement / ledger (production)

| Field | Value |
|-------|-------|
| Invoice | ₹3,29,436 |
| DO (`do_amount`) | ₹3,09,415 |
| Released (`do_released_amount`) | ₹3,12,838 |
| Insurance due | ₹0 |
| Needs accounts review | **true** |
| Ledger MAIN | ₹3,09,415 (manual, Nov 2025) |
| Ledger TDS | ₹3,423 (manual) — **₹2,000 below** recon TDS **5,423** on event 2927 |
| Ledger GST | none |

### Owner-reported figures (unverified in mailbox this audit)

Gross ₹3,20,298; IT TDS ₹5,423; GST TDS ₹5,460; net ₹3,09,415 — arithmetic consistent with **net = gross − IT TDS − GST TDS**. Engine currently treats **net bank credit (425)** and **DO liability (2927)** as **excluded from post**, and does **not** surface GST TDS as a ledger component.

### Dry-run sync (2026-12-24)

`outcome: eligible`, `has_payment_advice: false`, `do_captured: false` (DO already equals mail DO). **No auto path to post or realign advice.**

### First point of failure (Case A)

**Evidence promotion / classification:** Shaped financial rows are **`excluded_from_post`** (bank-only advisory, liability on excluded `insurance_do`). Rich **`mailbox_evidence`** rows (settlement approval 2026-10-27, bank advice 2026-10-28/29) carry **timestamps but no promoted MAIN/GST/TDS/UTR** into postable authority. Operational reality was filled by **manual ledger** (MAIN = net), not by validated auto-apply.

**Classification:** ARCHITECTURE CANDIDATE (United India combined settlement + bank corroboration); ACTION REQUIRED (TDS/GST TDS semantics vs ledger); OBSERVATION (identity `BY MAIL` / insurer label).

## 4. Financial breakdown — Case B (Tata AIG, card 957)

**Identity:** JC `JC-MBTPLT-JP1-2627-006963`, claim `TP20038298`, confidence **100**, UTR **DEUTH00628136174** on active advice.

### Stored recon events (material)

| ID | Type | Evidence | net_inr | gst | tds | email | excluded |
|----|------|----------|---------|-----|-----|-------|----------|
| 644 | insurance_do | Liability authorization | **46,895.70** | — | 1,083.58 | 2026-10-08 | **false** (active) |
| 636 | payment_advisory | Insurer advice | 63,027.92 | 9,932.26 | 1,083.58 | 2026-10-09 | false |
| 765 | exception | superseding liability **644** | — | — | — | — | **true** |
| 6226 | mailbox_evidence | liability_authorization | — | — | — | **2026-10-15** | true |
| 637 | exception | liability/payment variance | — | — | — | — | true |

**Note:** 63,027.92 + 1,083.58 = **64,111.50** (owner-reported revised liability aligns with **released** total, not with active mail DO).

### Derived authority (engine)

- Mail DO: **₹46,895.70** (#644 wins; #765 does not supersede)
- Effective MAIN / GST / TDS: **₹53,095.66 / ₹9,932.26 / ₹1,083.58** (scoped/partial vs raw advice 63,027.92 MAIN)
- Bridge excess (MAIN+GST − mail DO): **₹16,132.22** → **governed auto-apply batch blocked**
- `has_validated_payment_advice`: **true**

### Settlement / ledger (production)

| Field | Value |
|-------|-------|
| Invoice | ₹66,872 |
| DO header | **₹46,895.70** |
| Released | **₹64,111.50** (= MAIN + GST + TDS on ledger) |
| Customer remaining | ₹19,976.30 (= invoice − **stale DO header**) |
| Ledger MAIN / GST / TDS | 53,095.66 / 9,932.26 / 1,083.58 (mix auto + manual) |

### Repair Tracker banner

`bodyshop_mailbox_do` → event **644**, ₹46,895.70, Oct 8. UI **“Matches the saved DO”** compares **mailbox row #644** to **saved `do_amount`** only — **not** to revised Oct 15 liability or `do_released_amount`. **ACTION REQUIRED** if stale #644 is confirmed wrong in source mail.

### Event 644 interpretation (DB-only)

- Timestamp and mailbox twin **6644** tie #644 to **Oct 8 liability authorization** email — consistent with **earlier DO row**, not necessarily a parse error.
- **Oct 15** `mailbox_evidence` (**6226**) suggests **revised liability** in mailbox **without** a new active `insurance_do` or applied `supersede_liability` correction.
- Event **765** documents supersession intent for **644** but remains **excluded**; production **effective liability unchanged**.

### Dry-run sync (2026-12-24)

`outcome: eligible`, `ledger_aligned: true`, gaps 0, **`target_do: 46,895.70`**, `do_captured: false`. Engine considers components aligned to **scoped** targets while **DO authority remains stale**.

### First point of failure (Case B)

**Revised DO / supersession (P3 tracked, not operationalized in prod data):** Valid supersession signal (#765 + Oct 15 mailbox) never promotes **₹64,111.50** to `_insurance_recon_effective_mail_do`. Downstream: bridge excess, wrong short-payment UX, misleading “matches” banner.

**Classification:** TRACKED WORK (P3); ACTION REQUIRED (stale DO authority, banner semantics); PASS (bridge guard given stale DO).

## 5. Expected vs actual lifecycle

```mermaid
flowchart LR
  subgraph mailbox [Mailbox]
    M1[DO / approval / advice]
  end
  subgraph dot [Dot ingest]
    D1[Shaped events + mailbox_evidence]
  end
  subgraph authority [Canonical authority]
    A1[Effective mail DO]
    A2[Validated advice components]
  end
  subgraph guards [Safeguards]
    G1[Bridge / exclude / identity]
  end
  subgraph post [Auto-apply]
    P1[Settlement DO + ledger lines]
  end
  M1 --> D1 --> authority --> guards --> post
```

| Stage | Expected (policy) | Case A observed | Case B observed |
|-------|-------------------|-----------------|-----------------|
| Promote settlement + bank to components | When rules allow claim-level payment authority | **Not promoted** | Advice promoted; DO not revised |
| Effective mail DO | Latest verified liability | Net from **excluded** DO | **Stale** #644 |
| Auto advice post | When validated + not flagged | **Skipped** (`has_validated_payment_advice` false) | Partial align; header DO wrong |
| Tracker | Reflect canonical DO | Shows excluded-derived DO | **Misleading match** vs source |

## 6. Insurer-wise population (production counts)

| Pattern | Linked cards |
|---------|----------------|
| Advice MAIN+GST > mail DO + ₹0.05 (bridge excess) | **13** |
| `action_code = AMOUNT_MISMATCH` | **27** |
| `DO_AMOUNT_MISMATCH` in `exception_codes` | **7** |
| `POST_MISSING` | **3** |
| Mail DO present, internal DO empty | **1** |

Bridge excess by insurer: ICICI Lombard **8**, Tata AIG **4**, HDFC ERGO **1**. Many bridge cases may be **stale DO** (957 pattern) or **genuine** multi-tranche conflicts — requires insurer-pattern triage, not blanket unblock.

## 7. Financial safeguard verification

| Safeguard | Verdict |
|-----------|---------|
| Liability bridge (DBL-0184) | **PASS** — blocks blind post when MAIN+GST ≫ mail DO (957) |
| Bank-only exclusion (425) | **PASS** — does not auto-treat UTR credit as validated advice |
| `excluded_from_post` on shaped rows | **PASS** for safety; **side effect:** DO #2927 still feeds mail DO per DBL-0186 fallback |
| Duplicate / identity guards | **PASS** on 957; **OBSERVATION** on 821 (`BY MAIL`, insurer label) |
| Tracker “matches saved DO” | **ACTION REQUIRED** — UX false comfort |

No safeguard was disabled in this audit.

## 8. Existing authorities and tracked work

| Mechanism | State |
|-----------|--------|
| `sync_bodyshop_insurance_recon_for_card` (DO capture + ledger gaps) | Deployed (`dbl-0248`) |
| `insurance_recon_partial_do_bridge_excess_inr` | Deployed |
| `supersede_liability` / DBL-0125 corrections | Deployed **RPC**; **P3 version selection OFF** in prod activation plan |
| `insurance_recon_derive_mailbox_extract_semantics` / DBL-0274 source_facts | Deployed — **821 settlement approval rows still without promoted amounts** |
| Deferred drain + maintenance sweep | Deployed (SUPABASE-001 / DBL-0270) |
| United India combined-document authority | **ARCHITECTURE CANDIDATE** — not a separate engine; extend promotion rules |

Do **not** duplicate: finish **P3 supersession + mailbox promotion** before new posting engines.

## 9. Dry-run blocking reasons (reference cards)

| Card | Dry outcome | Effective blockers |
|------|-------------|-------------------|
| 821 | eligible | **No validated advice**; manual ledger already holds net as MAIN; accounts review flagged |
| 957 | eligible / ledger_aligned | **Bridge excess 16,132** for batch apply; **DO authority 46,895.7**; supersession not applied |

## 10. Tracker / settlement / dashboard consistency

| Check | 821 | 957 |
|-------|-----|-----|
| `do_amount` vs `do_released_amount` | Aligned to manual story | **Split:** header 46,895.7 vs released 64,111.5 |
| Recovery `action_code` | OK | OK (exceptions cleared in matcher) |
| Applied Auto | DO capture event | DO capture + ledger align |
| Shortfall UX | Customer due per settlement | **₹19,976** driven by stale DO, not released |

## 11. Finding register

| ID | Finding | Class | Authority |
|----|---------|-------|-----------|
| F1 | Liability bridge prevents conflicting auto-post | PASS | DBL-0184 |
| F2 | Stale / excluded-derived mail DO drives capture & banner | ACTION REQUIRED | DO selection + UI |
| F3 | P3 supersession not effective in prod (957, class) | TRACKED WORK | Phase 2 plan S4 NO-GO |
| F4 | United India settlement+bank: mailbox rich, postable advice empty | ARCHITECTURE CANDIDATE | DBL-0274 promotion |
| F5 | TDS / GST TDS not aligned to ledger (821) | OBSERVATION | Accounts + semantics |
| F6 | “Matches saved DO” ≠ source correctness | ACTION REQUIRED | `CarMoney.tsx` / product |
| F7 | Manual ledger ahead of recon (821) | OBSERVATION | Historical posting |
| F8 | Bridge excess cohort (13 cards) needs stale-DO vs genuine split | TECHNICAL DEBT | Audit follow-up |

## 12. Commands and artifacts

- Read-only SQL → `BODYSHOP-INS-RECON-CONSOLIDATED-AUDIT_2026-12-24_reference_cases.json`
- Functions invoked: `_insurance_recon_effective_mail_do`, `sum_insurance_recon_effective_component`, `insurance_recon_partial_do_bridge_excess_inr`, `bodyshop_recon_has_validated_payment_advice`, `bodyshop_mailbox_do`, `sync_bodyshop_insurance_recon_for_card(..., true, false)`
- Prior evidence cross-check: `BODYSHOP-INS-RECON-001_CUMULATIVE_CLOSURE_REPORT.md`, `BODYSHOP-INS-RECON-001_PHASE2_DEVELOPMENT_READINESS.md`, `BODYSHOP-INS-RECON-001_DOT_436_WORK_QUEUE.json`

## 13. Confirmation

**No production financial records were modified.** Dry-run sync only. No migrations, Dot changes, reclassifications, or corrections applied.

## 14. Remaining blockers / next audit steps (no implementation)

1. **Gmail/Dot source verification** for 821 (gross, GST TDS, settlement PDF) and 957 (Oct 8 vs Oct 15 liability).
2. Inspect **`source_facts`** on events 5555, 6226, 6644 for promoted numerics.
3. Insurer-pattern report: bridge excess **13** — classify stale DO vs true tranche (scripted dry-run per key).
4. Product decision: banner should cite **canonical liability** + supersession state, not pairwise DB equality.

---

*Audit aligns with owner directive: fix the **class** of evidence-to-authority failure; do not manually patch cards 821/957 until source verification and P3/promotion path are decided.*