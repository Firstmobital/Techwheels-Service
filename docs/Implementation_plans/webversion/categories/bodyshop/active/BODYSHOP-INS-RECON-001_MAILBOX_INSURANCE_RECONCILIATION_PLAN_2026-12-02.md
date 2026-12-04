# BODYSHOP-INS-RECON-001: Mailbox insurance reconciliation → settlement references

**Plan ID:** BODYSHOP-INS-RECON-001  
**Created:** 2026-12-02  
**Last Updated:** 2026-12-02 (prod-only controlled waves + activity tracker discipline)  
**Status:** Planned → **In progress (Wave 0)** — no staging env; apply on **production** only, wave by wave  
**Tracker authority:** Activity tracker § below is updated on **every** completed wave/task; mirror summary in `IMPLEMENTATION_TRACKER.md` same day  
**Priority:** HIGH  
**Owner:** Bodyshop Team + Platform Team + Accounts  
**Status:** In progress — **Wave W0** (prod-only); implementation authorized wave-by-wave per activity tracker  
**Platform:** webversion  
**Category:** bodyshop  
**Ledger (proposed):** DBL-0107 (staging + ingest), DBL-0108 (read-only audit RPCs/views). Assign timestamps at apply; do not reuse DBL-0106.  
**DB authority:** `supabase/backups/full_metadata.sql` (refreshed metadata snapshot; row facts from live prod when testing)  
**Evidence workbook (pilot):** `Techwheels_Insurance_Reconciliation_November_2026.xlsx` (6 sheets: Dashboard, Payment Advisories, Insurance DO, Claim Reconciliation, Insurer Summary, Exceptions)  
**Route (proposed):** `/bodyshop-recovery` (extend) and/or `/reports` read-only audit export — see Phase 3  
**Module:** `bodyshop_recovery` (extend) + optional `reports` registration  
**Depends on:** BODYSHOP-SETTLEMENT-001 (`bodyshop_settlements`, `bodyshop_settlement_lines`, `add_bodyshop_settlement_line`)  
**Related:** BODYSHOP-RECOVERY-001 (payment import template + bulk post); BODYSHOP-INSURER-001 (insurer alias master — Phase 4 may reuse); ACCOUNTS-002 (external control reconciliation intent); BUSY-001 (Busy remains accounting authority — this plan is insurance evidence only)  
**Evidence:** `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_TEST_MATRIX.md`  
**Dot integration (realtime):** `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md`  
**Ingest paths:** **Path B (primary)** — ChatGPT Dot pushes **per-mail events** via API; **Path A (fallback)** — monthly XLSX upload in Recovery UI  
**Golden cases:**  
- `OC-27-1401-1801-00004240` / `RJ45CX8884` / invoice `IMBTAI2627009997` (batch UTR vs claim-line split — audit trap)  
- `JC-MBTPLT-JP1-2627-005071` / `RJ52UA9900` (settlement ledger contract — BODYSHOP-SETTLEMENT-001)

---

## Executive Summary

Accounts receives insurer **payment advisories** and **DO / liability** mail; Stage 18 posts **Main / GST / TDS** with optional **Reference / Remark** on `bodyshop_settlement_lines`. Today there is no durable link between mailbox evidence, claim numbers on repair cards, and posted ledger lines. Operators bulk-post from Recovery using `src/lib/bodyshopRecoveryPaymentImport.ts`, but that template is built from **live settlement state**, not from the November reconciliation workbook.

This plan adds a **read-only evidence layer** (staging ingest), a **claim-level matcher** (insurer + normalized claim + vehicle + invoice), and a **human-in-the-loop posting assistant** that fills Recovery import rows with suggested Main/GST/TDS, UTR reference, and txn date — without auto-posting from advice alone (workbook: **Confirmed claim credit = 0**).

**Ingest authority (v1 target):** **Path B — realtime Dot → API** whenever Dot parses a new in-scope Gmail message; staging updates continuously; Recovery shows “needs action” without waiting for month-end. **Path A — XLSX upload** remains backup, catch-up, and Accounts export.

**Risk Level:** MEDIUM (wrong match or batch-UTR misallocation can post incorrect amounts — preview gate mandatory)  
**Estimated Duration:** 12–18 working days across phases 0–4 + **Phase 1.5 (Dot API)**  
**Rollback:** Drop staging tables/RPCs; remove UI panels. Ledger stays append-only; reverse incorrect lines manually.

**Deploy:** **Production only** — controlled waves (§ Production rollout). No settlement ledger writes from recon until Wave 6 posting assist. Each wave: update activity tracker + DB ledger row before starting the next wave.

---

## Objectives

1. **Audit:** For a reconciliation month, list every claim with match status vs `bodyshop_repair_cards` / `bodyshop_settlements` / active `bodyshop_settlement_lines`.
2. **Match:** Relate workbook rows to repair cards using the same `Match key` semantics as the XLSX (`Insurer|normalized_claim`), with fallbacks (reg, invoice).
3. **Reference completeness:** Surface cards where advice exists but reference is missing, amount ≠ advice (per component), or posted total equals a **batch control** UTR instead of claim-level lines.
4. **Posting assist:** Export or pre-fill Recovery payment import with suggested amounts and UTR; commit only through existing `previewPaymentImport` + `add_bodyshop_settlement_line`.
5. **Realtime evidence:** Dot appends events as mail arrives; matcher and audit refresh on a debounced schedule (≤15 min) and on demand in Recovery.
6. **Repeat monthly:** Optional period-close summary from Dot + workbook export for Accounts; event table remains source of truth for matcher.

---

## Authoritative audit (`full_metadata.sql`)

| Object | Role |
|--------|------|
| `bodyshop_repair_cards.claim_intimation_no` | Primary claim id on card (Survey) |
| `bodyshop_repair_cards.reg_number`, `insurance_company` | Secondary match |
| `bodyshop_settlements` | Invoice, DO, released/due cache |
| `bodyshop_settlement_lines` | Posted Main/GST/TDS; `reference`, `import_row_token` |
| `busy_insurance_master` | DMS bill-to insurer prefix (`_bodyshop_dms_bill_to_is_insurer`) |
| `psf_revenue_dms` | Invoice authority when header empty |
| `add_bodyshop_settlement_line` | Only legal write path for insurance posts (DBL-0026+) |

**Finding A — Two templates:** Recovery import (`PAYMENT_TEMPLATE_VISIBLE_HEADERS`) vs mailbox workbook (insurer advisories). This plan bridges them; it does not replace either.

**Finding B — Advice ≠ cash:** Pilot workbook Dashboard marks status **Incomplete** and **Confirmed claim credit = 0**. Automation must treat advisories as **suggestions** until bank confirmation is recorded (future column or separate feed).

**Finding C — Batch UTR hazard:** One UTR can cover many claims. Posting the batch total on one card inflates `do_released_amount` (see golden case 4240: batch ₹34,060 vs claim advice sum ₹22,426).

**Finding D — DO evidence split:** Workbook `Insurance DO` distinguishes `Internal DO reference` vs insurer `Delivery order` / `Liability authorization`. Card `do_amount` may come from DMS/internal register while mailbox has no insurer DO — flag `Unmatched advisory` is expected, not a bug.

---

## Locked business rules (v1)

1. **Ledger remains source of truth for money posted.** Staging tables store evidence only; they never update `bodyshop_settlements` or cards directly.
2. **No auto-post from staging.** Every commit goes through existing RPC + import preview (idempotent `import_row_token`).
3. **Exclude non-claim rows from posting suggestions:** `Evidence type` / `Source type` in `{Batch control, Bank advice only}` and undated unallocated batches (per workbook rules).
4. **Insurance post components:** MAIN / GST / TDS amounts come from **Insurer advice** rows (`Net/base`, `GST`, `TDS`), aggregated per claim + payment date + UTR when multiple lines exist for one claim.
5. **Reference field:** Store **UTR / NEFT reference** on each insurance line (same UTR on all three components). Remarks hold insurer notes (`GST HOLD`, etc.).
6. **Match priority:** (A) `busy_insurer_alias` + normalized `claim_intimation_no` → (B) `reg_number` + insurer within invoice month → (C) `invoice_number` on settlement → (D) DMS row by VRN. UTR is **never** primary match key.
7. **Normalize claim numbers** like the workbook: uppercase, strip punctuation → `OC271401180100004240`.
8. **Do not lower Stage 18 or Recovery scopes.** EDP billing capture rules (DBL-0098) unchanged; posting still requires `bodyshop_settlement_can_post_do` or Accounts path (DBL-0055).
9. **Org-wide Recovery list** stays insurance-due focused (BODYSHOP-RECOVERY-001 v1 lock). Recon UI is filter/audit overlay, not a second ledger.
10. **Mobile out of v1** unless Recovery import is already parity-required elsewhere.
11. **Realtime idempotency:** Unique `source_event_id` per Dot row (`gmail_message_id` + row index or attachment hash + row). Duplicates return success-without-insert; Dot must not retry forever.
12. **Out-of-order mail:** Batch-control messages may arrive before claim lines; posting suggestions stay suppressed until claim-level **Insurer advice** rows exist for that `match_key` + UTR (or user override).
13. **Dot boundary:** Dot parses Gmail and calls ingest API only; Techwheels owns match, audit, and ledger posts.
14. **Claim reconciliation sheet** in Excel is a **computed view** over events in v1 target state — not a separate manual source unless batch backfill.

---

## Operator workflows (after go-live)

### Path B — realtime (primary)

1. Dot runs on **new mail** (poll or automation) using custom instructions in `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` §2–3.
2. Each parsed row → `POST .../event` → `insurance_recon_events` (and typed child columns).
3. Accounts / Recovery: filter **Updated last 7 days** or **Needs action** → review audit → preview import → commit posts.
4. Optional month-end: Dot `period-close` + Excel for presentation only.

### Path A — fallback

1. Recovery → **Upload reconciliation workbook** (same six sheets as November pilot).
2. Same matcher and audit as Path B; use for Dot outage, backfill, or external audit.

---

## Production rollout (no staging — controlled waves)

| Wave | Ships | User-visible | Dot | Stop if |
|------|--------|--------------|-----|---------|
| **W0** | Sign-offs + Dot config | None | Setup §2–3.1 done; **automation paused** until W2 curl | Accounts has not signed batch-control rule |
| **W1** | DBL-0107 tables + ingest RPCs only | None | Off | sql_checks fail |
| **W2** | Edge `insurance-recon-ingest` + secret | None | Off; **curl 201/409** | 401 or validation errors |
| **W3** | Dot canary (new mail or 1-day catch-up) | None | On limited | Bad payloads / dup storms |
| **W4** | DBL-0108 matcher + audit RPCs | None (SQL audit OK) | On canary | Matcher wrong on 4240 sample |
| **W5** | Recovery read-only recon filters | Queue only, no import assist | On | UI bugs / wrong cards linked |
| **W6** | Import suggestions + full Dot | Preview → commit posts | On full | Skip until W4 Accounts OK |

**Rollback:** W1–W4: disable Dot; drop module only if unused. W5–W6: revert web deploy; ledger reverses stay manual.

---

## Tracker maintenance (no drift)

On **every** wave completion or material task finish, update **all** of the following in the **same commit or same day**:

1. **This plan** — checkboxes under Implementation tasks + Activity tracker rows (status, dates, operator).
2. **`IMPLEMENTATION_TRACKER.md`** — one-line status for BODYSHOP-INS-RECON-001 (wave + blocker).
3. **`DB_CHANGE_LEDGER.md`** — when a DBL wave applies (PROPOSED → APPLIED → VERIFIED).
4. **`CHANGE_LOG.md`** — when behaviour or deploy changes (docs-only OK for tracker-only updates).

**Rules:**

- Activity tracker row **must** reference a wave (W0–W6) or task id (e.g. `1.2`).
- Do not mark ✅ without evidence (sql_checks output, curl result, or UAT note in tracker Remark column).
- If blocked, use 🚫 and state blocker; do not leave ⏳ silently.
- Agent / implementer updates tracker **before** ending the implementation session.

**Current wave:** **W0** (Dot configured; DB not started; Dot automation should stay off until W2).

---

## Scope

### In scope (v1)

- [ ] Phase 0: Contract + golden case sign-off (Accounts + Bodyshop Ops)
- [ ] Phase 1 (DBL-0107): Staging schema + event grain + workbook/batch ingest (UI upload fallback)
- [ ] Phase 1.5: Dot realtime ingest — Edge Function `insurance-recon-ingest`, secrets, Dot custom instructions + operator prompts (evidence doc)
- [ ] Phase 2 (DBL-0108): Matcher + debounced refresh + `list_bodyshop_insurance_recon_audit` / per-card status RPC
- [ ] Phase 3: Recovery UI — “Recon suggestions”, **last 7 days**, realtime flags + enriched payment template export
- [ ] Phase 4: Insurer alias table + Dot/Accounts runbook (continuous ops; monthly close optional)
- [ ] Evidence test matrix + Dot integration spec + November pilot audit report (CSV)

### Out of scope (v1)

- Techwheels-owned Gmail API watch (Dot remains mailbox parser; we only expose ingest API)
- Bank statement auto-confirm (`Confirmed claim credit` automation)
- Replacing Busy or DMS as invoice authority
- Customer diff / CP posting from mailbox (stay Stage 18 / existing import CP columns)
- Writing `claim_intimation_no` from staging without explicit “link claim” admin action
- ACCOUNTS-002 Busy reconciliation (PD-11) — complementary, not merged

---

## Proposed database changes

### DBL-0107 — Staging tables (evidence ingest)

**Timestamp:** assign at apply (e.g. `20261202120000`). **Requires:** nothing new on settlement ledger.

**Tables (indicative — lock in migration):**

| Table | Grain | Key columns |
|-------|-------|-------------|
| `insurance_recon_events` | **Primary** — one Dot/API row | `source_event_id` UNIQUE, `source_system`, `event_type`, `ingested_at`, insurer/claim/match_key, amounts, UTR, `evidence_type`, `excluded_from_post`, gmail refs, optional `batch_id`, optional `period_month` |
| `insurance_recon_batches` | Path A upload or Dot `period-close` | `period_start`, `period_end`, `source_filename`, `source_system`, `sha256`, `closing_status` |
| `insurance_recon_payment_advisories` | Typed view or partition of events | Same columns as November **Payment Advisories** sheet (may be view over `event_type=payment_advisory`) |
| `insurance_recon_do_rows` | Typed view or partition | `event_type=insurance_do` |
| `insurance_recon_claim_status` | Matcher cache (per `match_key`) | `repair_card_id`, `match_confidence`, `last_event_at`, `action_code`, `suggested_main/gst/tds`, `messages` jsonb |
| `insurance_recon_exceptions` | Typed view or partition | `event_type=exception` |

**Rules:** RLS — `bodyshop_recovery` / `accounts` view **read**; **insert** only via Edge Function (Dot secret) or authenticated batch upload RPC. No anon. No FK to `repair_card_id` on events (match lives on `claim_status`).

**Functions:** `ingest_insurance_recon_event(jsonb)` (idempotent); `ingest_insurance_recon_batch(jsonb)` (XLSX parity); `refresh_insurance_recon_match(p_match_key)` (debounced worker or called from Edge after insert).

### DBL-0108 — Audit read model

**Timestamp:** next unused after DBL-0107.

**Deliverables:**

- `normalize_insurance_claim_no(text) RETURNS text` (immutable)
- `resolve_bodyshop_card_for_recon(p_insurer text, p_claim_norm text, p_reg text, p_invoice text) RETURNS integer` (SECURITY DEFINER, stable)
- `list_bodyshop_insurance_recon_audit(p_period daterange, p_since timestamptz, p_insurer text)` — per match_key / card: posted vs advised, `action_code`, suggestions
- `list_bodyshop_insurance_recon_recent(p_since timestamptz)` — Recovery “last 7 days” feed

**Indexes:** UNIQUE `(source_event_id)`; `(match_key, ingested_at DESC)` on events; `(repair_card_id)` on claim_status.

### Phase 1.5 — Dot realtime ingest (no new DBL if folded into 0107 Edge deploy)

**Deliverables:**

- Supabase Edge Function `insurance-recon-ingest` — routes `/event`, `/period-close`, `/batch` (contract: Dot evidence doc §4)
- Secret `DOT_INGEST_SECRET` — Techwheels backend only (Supabase Edge + gitignored `.env.local`); **never in Dot**; Dot uses OAuth Action (W3)
- Debounced matcher invoke (pg_net or scheduled `refresh_insurance_recon_match_all` every 5–15 min)
- **Dot configuration:** paste §2 custom instructions; run §3 setup prompts after staging URL live
- curl smoke tests in `supabase/evidence/` or sql_checks companion (optional)

---

## Implementation tasks

### Phase 0 — Contract freeze (no schema)

- [ ] **Task 0.1:** Accounts sign: advice rows may suggest posts; bank confirm optional in v1; batch control rows never post.
- [ ] **Task 0.2:** Bodyshop Ops sign: claim 4240 reverse/repost playbook if audit finds batch amount on card.
- [x] **Task 0.3:** Publish test matrix (evidence file).
- [ ] **Task 0.4:** Lock November XLSX as pilot `batch_id=1` reference hash in evidence folder (optional committed sample CSV sans Gmail secrets).

### Phase 1 — Staging + ingest (DBL-0107)

- [x] **Task 1.1:** Ledger row DBL-0107 PROPOSED in `DB_CHANGE_LEDGER.md`.
- [x] **Task 1.2:** Author migration + paired `supabase/sql_checks/` (`20261202180000`).
- [ ] **Task 1.3:** Ingest script: map XLSX sheets → staging (header row detection row with `'x'` marker column — same layout as pilot file).
- [ ] **Task 1.4:** Operator ingest November workbook on **prod** (Wave 4 or Path A); row counts ≈ Dashboard (229 advisories, 105+26 DO rows, etc.).
- [x] **Task 1.5:** `npm run db:backup:metadata` after apply (2026-12-02).

### Phase 1.5 — Dot realtime API + Dot prompts

- [x] **Task 1.5.1:** Publish Dot evidence doc (`BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md`); Accounts pastes §2 into Dot custom instructions.
- [x] **Task 1.5.2a:** Author Edge Function `insurance-recon-ingest` + `config.toml` + deploy workflow step (2026-12-02).
- [x] **Task 1.5.2b:** `DOT_INGEST_SECRET` in Supabase Edge + smoke (Wave W2); secret rotated if exposed (2026-12-02).
- [x] **Task 1.5.2c:** OAuth gateway + token deployed; **machine** connectivity smoke PASS (2026-12-02).
- [x] **Task 1.5.2d:** MCP plugin `insurance-recon-mcp` + OAuth `authorization_code` (2026-12-02).
- [x] **Task 1.5.2e:** MCP plugin connected (OAuth Primary); tools `dotIngestHealth` / `dotIngestEvent` visible (2026-12-02).
- [x] **Task 1.5.2e.1:** ChatGPT project `dotIngestHealth` returns `production_ingest_configured: true` (2026-12-02) — evidence `BODYSHOP-INS-RECON-001_G2_CONNECTIVITY_EVIDENCE.md`; **not** a substitute for 1.5.2f.
- [ ] **Task 1.5.2f:** Dot runs `dotIngestHealth` in Filter Insurance Emails chat (G2 sign-off).
- [x] **Task 1.5.2w-A:** Phase A OAuth (DBL-0114 + edge deploy 2026-12-04) — refresh tokens, PKCE, audit, ingest health RPC/panel stub.
- [ ] **Task 1.5.2w-B:** Phase B — operator plugin reconnect + 72h unattended Dot verification (G2/backfill gate).
- [x] **Task 1.5.3:** Dot operator runs §3.1 setup prompt; confirm in-scope senders (operator 2026-12-02).
- [ ] **Task 1.5.4:** Enable Dot automation §3.2 (Wave 3 canary) **after 1.5.2f**; `dotIngestEvent` with operator approval only.
- [ ] **Task 1.5.5:** Run §3.3 catch-up once on **prod** after W2; compare event count to November workbook sample.
- [ ] **Task 1.5.6:** Prod secret rotation runbook; Excel remains fallback only (no separate staging cutover).

### Phase 2 — Matcher + audit RPC (DBL-0108)

- [x] **Task 2.1:** Ledger row DBL-0108 PROPOSED → APPROVED → apply (2026-12-02 prod).
- [x] **Task 2.2:** Implement normalize + resolve + audit list RPC (`20261202190000`).
- [x] **Task 2.3:** Interim insurer alias seed (`DBL-0109` / `20261202193000`).
- [x] **Task 2.4:** Prod audit CSV script + sample export (2026-12-02); Accounts review pending.

### Phase 3 — Recovery posting assistant (web)

- [x] **Task 3.1:** `src/lib/insuranceReconAudit.ts` — types + RPC wrappers (2026-12-02); UI wiring in 3.2.
- [x] **Task 3.2:** Recovery page `InsuranceReconGapPanel` — Needs action / Last 7 days / action_code; read-only gaps + mail evidence (2026-12-02).
- [x] **Task 3.2b:** DBL-0110 match candidate RPCs + admin mailbox hint cards (invoice+15d, manual verify, `refresh_bodyshop_insurance_recon_match_admin`) (2026-12-02).
- [x] **Task 3.2c:** DBL-0111 DMS (`psf_revenue_dms` + `busy_insurance_master`) + settlement UTR hints in candidate bundle (2026-12-02).
- [ ] **Task 3.2d:** DBL-0113 W6 multi-exception matcher + auto-refresh + Mailbox UI (DO missing/mismatch, post/ref missing, Capture DO) — migration PROPOSED 2026-12-03; apply + `refresh_insurance_recon_backfill` pending.
- [ ] **Task 3.3:** Extend payment template export (`bodyshopRecoveryPaymentImport.ts`) with optional columns: `_suggested_main`, `_suggested_gst`, `_suggested_tds`, `_suggested_reference`, `_recon_match_key`, `_recon_action` (hidden headers).
- [ ] **Task 3.4:** Preview merges suggestions into valid import rows only when `identitiesMatch` passes.
- [ ] **Task 3.5:** Billing tab (optional v1.1): read-only “Mailbox recon” strip when card has match_key hit.

### Phase 4 — Insurer aliases + monthly ops

- [ ] **Task 4.1:** Align with BODYSHOP-INSURER-001 Phase 0 collapse sheet OR ship `insurance_recon_insurer_aliases` until catalog lands.
- [ ] **Task 4.2:** Runbook: continuous — Recovery **Needs action** queue; optional month-start Dot §3.4 period-close + Excel for Accounts presentation.
- [ ] **Task 4.3:** Report registration (ACCOUNTS-002 catalogue) — optional `insurance-recon-audit` performance report id.

---

## Activity tracker

Legend: ✅ done · ⏳ active · 🚫 blocked · — not started  
**Wave gate:** do not start next wave until this wave’s rows are ✅ or explicitly waived in Remark.

| Status | Wave | Task | Owner | Start | Done | Remark |
|--------|------|------|-------|-------|------|--------|
| ⏳ | W0 | 0.1 Accounts sign batch-control / no auto-post | Accounts | — | — | Blocks W1 apply |
| ⏳ | W0 | 0.2 Golden case 4240 playbook | Bodyshop Ops | — | — | |
| ✅ | W0 | 0.3 Test matrix + Dot integration spec | Eng | 2026-12-02 | 2026-12-02 | Evidence files in repo |
| ✅ | W0 | 1.5.3 Dot §3.1 setup prompt | Operator | 2026-12-02 | 2026-12-02 | Gmail + monitor on |
| ⏳ | W0 | Dot §3.2 automation | Accounts | 2026-12-02 | — | After Dot `dotIngestHealth` (1.5.2f) |
| ✅ | W1 | 1.1 DBL-0107 PROPOSED in ledger | Eng | 2026-12-02 | 2026-12-02 | DB_CHANGE_LEDGER |
| ✅ | W1 | 1.2 Migration + sql_checks | Eng | 2026-12-02 | 2026-12-02 | `20261202180000` |
| ✅ | W1 | Operator apply on prod | Operator | 2026-12-02 | 2026-12-02 | apply-sql-files.mjs |
| ✅ | W1 | sql_checks + practical smoke | Operator | 2026-12-02 | 2026-12-02 | duplicate + batch exclude OK |
| ✅ | W1 | Metadata snapshot refresh | Operator | 2026-12-02 | 2026-12-02 | full_metadata.sql |
| ⏳ | W1 | Ledger DBL-0107 → VERIFIED (formal) | Techwheels Admin | — | — | APPLIED with check evidence |
| — | W1 | 1.3 XLSX → batch RPC (Path A) | Eng | — | — | Can trail W1 or W4 |
| ✅ | W2 | 1.5.2 Edge function + DOT_INGEST_SECRET (prod) | Eng | 2026-12-02 | 2026-12-02 | CLI deploy + `supabase secrets set` (agent) |
| ✅ | W2 | curl smoke D1/D2/D3 | Eng | 2026-12-02 | 2026-12-02 | `insurance-recon-edge-smoke.sh` |
| ✅ | W3 | 1.5.2 MCP plugin + OAuth (mcp, oauth, oauth discovery) | Eng | 2026-12-02 | 2026-12-02 | `DOT_PLUGIN_SETUP.md` |
| ✅ | W3 | 1.5.2e Plugin connected (Primary) | Operator | 2026-12-02 | 2026-12-02 | App `asdk_app_6b0ff63f13d08191ba0393bb0fc207c3` |
| ✅ | W3 | 1.5.2e.1 ChatGPT `dotIngestHealth` ok | Operator | 2026-12-02 | 2026-12-02 | `G2_CONNECTIVITY_EVIDENCE.md` — plugin path only |
| ⏳ | W3 | 1.5.2f Dot `dotIngestHealth` in chat | Operator | 2026-12-02 | — | G2 gate (Dot execution) |
| — | W3 | 1.5.4 Dot canary §3.2 | Accounts | — | — | After 1.5.2f |
| — | W3 | 1.5.5 Event count sanity vs mail sample | Operator | — | — | |
| ✅ | W4 | 2.1–2.2 DBL-0108 matcher + audit RPCs (prod) | Eng | 2026-12-02 | 2026-12-02 | `20261202190000` applied + checks |
| ✅ | W4 | 2.3 Insurer alias DBL-0109 | Eng | 2026-12-02 | 2026-12-02 | `20261202193000` |
| ⏳ | W4 | 2.4 Audit CSV + Accounts review | Accounts | 2026-12-02 | — | `insurance-recon-audit-export.mjs` |
| ✅ | W5 | 3.1–3.2 Recovery read-only recon UI | Eng | 2026-12-02 | 2026-12-02 | `InsuranceReconGapPanel` on Recovery page |
| — | W6 | 3.3–3.4 Payment template suggestions + preview | Eng + Accounts | — | — | Golden 4240 UAT |
| — | W6 | 3.5 Billing strip (optional v1.1) | Eng | — | — | |
| — | W6 | 4.1–4.3 Aliases + runbook + report id | Eng + Accounts | — | — | BODYSHOP-INSURER-001 |

**Last tracker sync:** 2026-12-02 — **W3:** ChatGPT plugin `dotIngestHealth` verified (1.5.2e.1); Dot chat G2 (1.5.2f) still open. **W5:** Recovery recon gap panel shipped (3.2). **Next:** Dot `dotIngestHealth` in Filter Insurance Emails (1.5.2f) → §3.2 canary (no November backfill). See `G2_CONNECTIVITY_EVIDENCE.md`.

---

## Acceptance criteria

1. November pilot: ≥90% of **Insurer advice** rows with `claim_norm` present match a billed card at confidence ≥90%, or appear in `NO_CARD` queue with reason.
2. Zero posting suggestions generated from excluded evidence types (batch control, bank-only).
3. All committed posts still pass existing `previewPaymentImport` (job card + vehicle + invoice triple match).
4. Audit CSV lists every open Recovery row (`insurance_due_amount > 0`) with recon status for the batch month.
5. Golden case 4240 documented outcome: either corrected component split + UTR on all lines, or signed exception with remark.
6. Dot realtime: duplicate `source_event_id` does not double-count; new mail visible in Recovery within 15 minutes of successful ingest (prod SLA after W5).
7. Dot configured with evidence doc §2; operator completed §3.1 checklist.
8. Activity tracker and `IMPLEMENTATION_TRACKER` reflect current wave before each prod apply (no drift).

---

## Related files (existing)

| Path | Role |
|------|------|
| `src/lib/bodyshopRecoveryPaymentImport.ts` | Bulk post contract |
| `src/pages/BodyshopRecoveryPage.tsx` | Import UI |
| `src/lib/api/bodyshopSettlement.ts` | Settlement RPCs |
| `docs/.../BODYSHOP-SETTLEMENT-001_*.md` | Ledger rules |
| `docs/.../BODYSHOP-RECOVERY-001_*.md` | Recovery v1 lock |
| `docs/.../evidence/BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md` | Dot prompts + API contract |
| `docs/.../evidence/BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md` | MCP plugin connect (Dot) |
| `docs/.../evidence/BODYSHOP-INS-RECON-001_DOT_CAPABILITY_VERIFICATION.md` | Dot vs GPT Actions vs MCP |
| `src/lib/insuranceReconAudit.ts` | Recovery audit RPC wrappers |
| `scripts/insurance-recon-audit-export.mjs` | Accounts CSV from prod |

---

## Approval

**Ready for Wave W1 after W0 sign-offs (0.1 minimum).** All DB applies are **production** per `DB_CHANGE_PROTOCOL.md`; one wave per ledger change set; update activity tracker when each wave completes.

| Role | Sign-off | Date |
|------|----------|------|
| Accounts lead | | |
| Bodyshop Ops lead | | |
| Techwheels Admin | | |