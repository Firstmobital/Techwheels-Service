# Techwheels Insurance Reconciliation — Comprehensive Audit & Solution Proposal

**Audit date:** 2026-12-05 (read-only)  
**Production project:** `jmdndcphkmaljhwgzqxq`  
**Evidence window:** ingest ≥ **1 Mar 2026 IST** through event **#3193** (~05 Dec 2026 06:45 IST)  
**Authority:** Supersedes Dot-led investigation of 436 diffs. **Accepted 2026-12-05** as canonical baseline; Internal Phase 1 implementation tracked in [INTERNAL_PHASE1_REPORT](./BODYSHOP-INS-RECON-001_INTERNAL_PHASE1_REPORT.md).

**Methods:** Production read-only queries (service role), repository review, deployed vs repo comparison, prior internal classification (refreshed where noted). **No** migrations, deploys, OAuth changes, Dot instruction changes, or live corrections during audit.

---

## A. Executive Summary

### Current system health

| Area | Assessment |
|------|------------|
| **Dot → MCP ingest** | **Healthy** — ~3,185 operational events; `source_event_id` uniqueness holds (**0** duplicate keys); read-back path exercised in production |
| **OAuth / schedule** | **Healthy** — automatic refresh; W3c ongoing; 15m ingest uninterrupted |
| **Source preservation** | **Strong** — immutable `insurance_recon_events` rows; exceptions/exclusions stored, not deleted |
| **Financial engine (backend)** | **Partial** — E1 effective/shadow logic exists; **matcher v2** drives KPIs; systematic gaps in **payment_component** population and **insurer alias** application on `match_key` |
| **Reconciliation accuracy** | **Mixed** — **803 / 1,335** claims `NO_CARD`; many v2 vs shadow deltas correlate with **exceptions**, not confirmed financial error |
| **Dashboard** | **Improving** — mailbox KPI **Bad Request** was **frontend** PostgREST URL limit (fix in Vercel **4b72b710+**); not Dot data loss |

### Major findings

1. **Responsibility split is mostly already implemented in architecture** — Dot supplies evidence; Postgres functions + matcher own reconciliation. Gaps are **backend normalization and aggregation**, not lack of MCP tools.
2. **~67% of material v2/shadow deltas (291/436 preliminary)** align with **open exception codes** (`NO_CARD`, `POST_MISSING`, etc.) — these are **reconciliation state**, not proof that v3 shadow is “correct.”
3. **Matcher v2 systematically double-counts GST into `suggested_main`** when `payment_component` is null but `net_inr ≈ gst_inr` (~**129** strict GST-only-shaped advisories in DB).
4. **Insurer alias defect:** `normalize_insurer_for_recon` maps `sbi general` → `SBI General`, but ingests as **`SBI General Insurance`** produce a **second `match_key`** for the same claim (events **75** vs **2806**).
5. **134 events lack `match_key`** — backend mapping/matcher, not missing Dot payload category alone.
6. **Supersession / revised liability** is modeled (exceptions + `supersede_liability` corrections) but **0** `effective_status = superseded` rows in prod — revised liabilities (e.g. TP **765**) remain **exception-only**, not effective DO.
7. **DBL-0127** live-apply `accounts_approved` is a **caller-supplied boolean**, not integration with an Accounts authority store — adequate for MCP gate, **not** true enterprise approval.
8. **Deployment skew:** Production **DB** includes DBL-0120–**0127**; **Edge** `insurance-recon-mcp` last workflow deploy **2026-12-04** on SHA **99baeda** vs repo **83b3e44c** (MCP JSON schema for 0127 fields not on edge). **Vercel** SPA at **4b72b710+** (mailbox chunk).

### Financial risks

- Treating **v3 shadow** as ground truth without component fixes would **mis-state Main/GST** on hundreds of claims.
- **Duplicate match_keys** (SBI) can **double-count** advice in insurer-level rollups.
- **`NO_CARD` at scale** blocks trustworthy outstanding calculations even when mail evidence exists.
- Live **`dotApplyCorrection`** without backend rule fixes risks **patching symptoms** per claim.

### Recommended direction (headline)

**Keep Dot on ingest + read-back only.** Investigate and fix **internally**: alias table, matcher refresh inference, exception-driven reconciliation, effective totals as **single dashboard truth**. **Defer** matcher v3 activation, Dot `insurance_recon:correct`, and Dot work-queue until backend fixes are approved and measured. **Do not** run `DOT_436_WORK_QUEUE`.

---

## B. Existing System Architecture

### Actual data flow

```
Gmail (2 accounts) → Dot extraction → MCP dotIngestEvent
  → insurance_recon_events (immutable source + flags)
  → refresh_insurance_recon_match → insurance_recon_claim_status (matcher v2 KPIs)
  → optional: insurance_recon_corrections (pending/finalized) → event field updates / revision DO rows
  → effective_* on claim_status + sum_insurance_recon_effective_component (v3 shadow, read-only)
  → Admin UI: Ingestion health, Mailbox recon (audit RPC + chunked event enrich), Integrity panel
```

### Responsibility matrix (intended vs actual)

| Responsibility | Intended owner | Actual today |
|----------------|----------------|--------------|
| Read Gmail, extract fields | **Dot** | Dot |
| Stable `source_event_id`, ingest | **Dot + MCP** | Working |
| Insurer canonicalization | **Techwheels** | **Partial** (`normalize_insurer_for_recon` at ingest; alias gaps) |
| Claim / card matching | **Techwheels** | **Partial** (high `NO_CARD`) |
| Payment component classification | **Techwheels** | **Partial** (column often null; infer only in shadow) |
| Effective Main/GST/TDS/liability | **Techwheels** | Shadow functions exist; **v2 KPIs live** |
| Exceptions | **Techwheels** | Working (`exception_codes`, `action_code`) |
| Financial corrections | **Techwheels** (authorized) | RPC + MCP; **not required on Dot** if rules + re-ingest suffice |
| Dashboard truth | **Techwheels** | Split: v2 `suggested_*` vs `effective_*` vs ledger lines |

### Components (implemented)

- **MCP (8 tools):** ingest, health, read state, shadow compare, lookup, exceptions, verify readback, apply correction.
- **Migrations DBL-0120–0127:** components, corrections, effective sums, ingest v2 fields, integrity RPCs, liability revision, finalize guards, apply gates.
- **Frontend:** `loadInsuranceReconGapRows` + chunk fix; integrity alerts RPC.

### Deployment status (verified)

| Layer | Version / note |
|-------|----------------|
| `matcher_version` | **v2** |
| Production DB | Through **DBL-0127** applied |
| Edge MCP | **Behind** repo (last deploy **99baeda**; repo **83b3e44c**) |
| Vercel SPA | **4b72b710+** (mailbox chunk) |
| Full row backup | **Deferred** per management |

---

## C. Data Quality Assessment

### Volume (operational events, since Mar 2026)

| Metric | Value |
|--------|------:|
| Operational events | **3,185** |
| Unique `match_key` | **1,335** |
| `claim_status` rows | **1,335** |
| Payment advisories | **1,798** |
| Insurance DO | **896** |
| Exception rows | **491** |
| Excluded / exception-class (broad) | **1,026** event rows |
| Events missing `match_key` | **134** |
| `superseded` effective_status | **0** |
| Duplicate `source_event_id` | **0** |

**Month note:** All ingested rows show **2026-12** — reflects **December backfill/replay**, not absence of March–November mail in scope.

### Insurer concentration (event counts)

ICICI Lombard **1,135** · Tata AIG **696** · New India **180** · Bajaj **165** · Royal Sundaram **141** · (see audit queries for full top-15).

### Reconciliation status (`action_code` distribution)

| Code | Claims |
|------|-------:|
| **NO_CARD** | **803** |
| OK | 261 |
| AMOUNT_MISMATCH | 155 |
| POST_MISSING | 63 |
| REF_MISSING | 43 |
| DO_AMOUNT_MISMATCH | 4 |
| DO_CAPTURE_MISSING | 5 |
| BATCH_LEAK | 1 |

### Financial field completeness

- Payment advisories with **both** `net_inr` and `gst_inr` null: **0** (amounts usually present).
- **payment_component** populated on ingest: **minority**; **129** advisories match **strict GST-only shape** (component null).
- **GST-only vs Dot 121:** DB **strict heuristic 129**; Dot cited **121** — **unreconciled without Dot CSV** ([E0_DOT_121_RECONCILIATION](./BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md)). Difference is plausibly **filter/timing**, not proof of 8% extraction failure.

### Sufficiency of data for reconciliation

**Yes for engine development** — evidence density is enough to validate rules. **No for auto-posting** — card linking, liability revision application, and bank-credit confirmation are incomplete by design.

### Five-way distinction (patterns)

| Layer | Example |
|-------|---------|
| **1. Not received** | Cannot verify from DB alone; use Dot gap reports |
| **2. Extracted wrong** | Possible on **121 vs 129**; needs source mail spot-check |
| **3. Mapped wrong** | **SBI** dual keys; **134** null `match_key` |
| **4. Stored OK, processed wrong** | GST-only advisories → v2 **MAIN=GST** |
| **5. Processed OK, displayed wrong** | Mailbox **400** before chunk deploy |

---

## D. Root-Cause Analysis — Matcher v2 vs v3 Shadow

### Fresh comparison note

Queue grew **1,328 → 1,335** keys (event **#3068 → #3193**). Prior automated pass: **436** material diffs ([STAGE3_MATCHER_DIFF_SUMMARY](./BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json), **2026-12-05**). **Re-run internally** after backend changes; **do not assign to Dot.**

### Preliminary taxonomy (436) — **not confirmed financial errors**

| Bucket | Count | Interpretation |
|--------|------:|----------------|
| EXCEPTION_QUEUE | 291 | KPI/exception interaction; fix card/posting/identity first |
| LIABILITY_DO_VS_MAIN_ADVISORY_SPLIT | 71 | DO vs remittance semantics; often needs **supersession**, not new mail |
| MISSING_PAYMENT_COMPONENT_ON_INGEST | 48 | **Internal** — infer/set `payment_component` on refresh |
| TDS_COMPONENT_DELTA | 13 | Review DO vs advisory TDS mapping |
| Other | 13 | Manual |

### Root-cause categories (audit mapping)

| Category | Applies to |
|----------|------------|
| Incorrect payment component classification | GST-only ICICI, many ICICI diffs |
| Insurer normalization / claim identity | SBI **75/2806** |
| Incorrect financial business logic (v2) | `suggested_main` GST double-count |
| Incorrect liability supersession | TP **644/765** |
| Dashboard display defect | PostgREST chunk (fixed SPA) |
| Missing source evidence | **Not assumed** for dashboard gaps |
| Genuine financial ambiguity | TP revised liability vs remittance; MOT excluded main **705** |

### Financial impact (shadow exposure, not approved adjustment)

Insurer rollups in summary JSON (e.g. ICICI Σ Δ ~**6.18M INR** on diff claims) — **indicative** only.

### Internal resolution vs Dot vs Accounts

| Case | Internal | Dot | Accounts |
|------|----------|-----|----------|
| GST-only classification | **Yes** | Re-ingest with `payment_component` only if infer wrong | If policy dispute |
| SBI alias split | **Yes** (alias + key merge policy) | Optional re-ingest after alias fix | No |
| NO_CARD bulk | **Yes** (matcher/candidates) | Only for missing claim fields in mail | No |
| TP revised liability | **Yes** (supersede workflow) | Exception mail already ingested | If liability dispute |
| POST_MISSING | **Yes** (posting workflow) | No | If write-off |

---

## E. Mandatory Case Studies

### ICICI Lombard — MOT18182634

| Evidence (DB) | Amount (INR) |
|---------------|-------------|
| DO (655) | 13,696 liability |
| GST advisories (483, 511) | 1,698.56 + 390.68 GST |
| Main advisory (705) | 11,606.76 **excluded** |
| Exception (656) | deferred GST conflict |

**v2:** `suggested_main` = `suggested_gst` = **2,089.24**; `integrity_flags.gst_double_count_risk` = **true**.  
**v3 shadow:** MAIN **11,606.76**, GST **2,089.24**, liability **13,696**.  
**Assessment:** Source is largely **sufficient**. v2 defect is **classification/aggregation**. Correct treatment: **GST_ONLY** on 483/511; treat **705** per exclusion/exception policy; **not** confirmed bank credit. **Internal** classification + matcher refresh — **not** Dot 436 queue.

### Tata AIG — TP20038298

| Event | Role |
|-------|------|
| 644 | DO liability **46,895.70** + TDS |
| 636 | Remittance advice **63,027.92** + GST |
| 765 | Exception superseding liability **644** |

**Status:** `AMOUNT_MISMATCH`; `internal_do_inr` **64,111** vs effective liability **46,895.7**. Shadow matches v2 on components; **revised liability not applied** to effective DO. **Internal** `supersede_liability` correction (Accounts-gated) — evidence already in DB.

### Tata AIG — 3001672209

DO **20,061.03** (TDS **336.97** on DO); advice net **19,724.07** + GST **3,060.18**; `DO_AMOUNT_MISMATCH` + `POST_MISSING`. Shadow shows TDS on effective (**336.97**) where v2 `suggested_tds` null — **component mapping** issue. **Internal** TDS + DO vs net rules; verify against mail (UTR cited in DB).

### SBI — events 75 and 2806

- **75:** `SBI General|MVO4114047` — advice + DO **274,528.81** on key A.  
- **2806:** `SBI General Insurance|MVO4114047` — duplicate advice path, **no** DO on key B.  
**Cause:** **Insurer string variant** not collapsing to one canonical before `match_key`. **Internal** alias + merge policy; **not** duplicate financial evidence requiring Dot re-extraction if amounts agree.

### GST-only (129 strict vs Dot 121)

DB strict population **129**; **48** heuristic “likely v3” in prior run **requires mail proof**. Bulk issue is **v2 MAIN=GST**, not necessarily missing Dot rows. **Dot assistance:** export **121** list only for **delta reconciliation**, not full 436 investigation.

---

## F. Financial Business Rules Audit

| Rule | Backend handling | Gap |
|------|------------------|-----|
| GST-only payments | `payment_component` + infer in shadow | **Not applied to v2 `suggested_main`** |
| GST not double-counted | Shadow yes; v2 no | **gst_double_count_risk** flag exists |
| Advice ≠ bank credit | Excluded/batch types | Generally respected |
| Revised liability | Exception + supersede RPC | **Not finalized in prod data** |
| TDS | Stored on events | v2 totals omit in some claims |
| Unknown = zero | Risk on null components | Mitigated if infer runs |
| Batch / bank-only | `BATCH_LEAK`, exclusions | Low volume (**1** BATCH_LEAK) |

---

## G. Correction Mechanism & Authorization Audit

### Does Dot need `insurance_recon:correct`?

**Recommendation: No** for steady state. Dot should **ingest complete payloads** (`payment_component`, dates, liability fields). Techwheels should:

- Recompute via **matcher refresh** + business rules  
- Apply **supersede/classification** via **admin-authenticated RPC** (UI or batch), with Accounts workflow  
- Use MCP correction only as **optional operator tool**, not Dot dependency  

### DBL-0126 / 0127

| Control | Verdict |
|---------|---------|
| Rejected → finalize blocked | **Genuine** |
| dry_run pending → no effective change | **Verified** |
| dry_run key → live replay blocked | **Genuine** |
| `accounts_approved` boolean | **Not genuine Accounts integration** — honor system can forge |
| `expected_record_version` | **Genuine** stale check |

### Minimum Dot OAuth scopes (recommended)

```text
insurance_recon:ingest offline_access
```

Optional `insurance_recon:read` for explicit consent only (ingest already allows read tools today). **Do not** add `insurance_recon:correct` to Dot unless management overrides after backend maturity.

---

## H. Proposed Permanent Architecture (reuse-first)

### Logical layers (align to existing tables)

1. **Source evidence** — `insurance_recon_events` (append-only)  
2. **Normalized interpretation** — `payment_component`, exclusions, `effective_status` (derived or corrected, versioned)  
3. **Effective financial totals** — `effective_*` + component sums (**single KPI source**)  
4. **Reconciliation outcome** — `insurance_recon_claim_status` + `exception_codes`  
5. **Correction audit** — `insurance_recon_corrections`  
6. **Dashboard** — read **effective_* + exceptions**; ledger separate  

### Automated reconciliation loop (backend-driven)

On ingest or correction: **normalize insurer → match_key → infer components → refresh effective totals → recompute exceptions**. Dot offline → engine still runs on DB evidence.

**Do not** mutate original Gmail-derived fields in place; use classification columns and supersede rows.

### Exception management (proposed automation)

| Type | System action |
|------|----------------|
| Missing source fields | Generate **targeted Dot request** (claim id, mail ref) — **not** 436 bulk |
| Wrong extraction | Dot re-ingest after Techwheels identifies row |
| Backend defect | Rule fix + `refresh_insurance_recon_match_all` |
| Duplicate evidence | Exclude / link `supersedes_event_id` |
| Identity | Alias + candidate review |
| Ambiguity | Accounts queue |

---

## I. Dashboard Audit

| Symptom | Likely layer |
|---------|----------------|
| Mailbox all zeros + Bad Request | **Frontend query** (fixed **4b72b710**) |
| KPI vs health “claims needing action” mismatch | UI failed load vs DB count |
| Integrity panel vs mailbox | Different RPCs |
| MOT double GST in KPI | **Matcher v2 `suggested_*`** |
| Effective columns | Closer to shadow truth but **not** primary KPI today |

**Single financial truth (proposal):** expose **`effective_main/gst/tds/liability_inr`** + exception list on mailbox; deprecate displaying raw v2 `suggested_*` where they diverge.

---

## J. Existing vs Required Functionality

| Works | Reuse | Fix | Unnecessary |
|-------|-------|-----|-------------|
| Ingest idempotency | MCP + DB | | |
| Read-back | verify RPC | | |
| Shadow engine | compare RPC | | |
| v2 matcher exceptions | `NO_CARD`, etc. | Card linking | |
| E1 corrections schema | audit rows | Approval store | Dot 436 queue |
| Insurer aliases | table + function | **SBI variants** | New MCP server |
| Mailbox enrich | chunk fix | Deploy confirm | |
| Matcher v3 flip | | | **Now** |
| Dot correct OAuth | | | **For Dot** |

---

## K. Implementation Proposal (post-approval only)

### Phase 0 — Freeze (current)

No deploy beyond approved SPA; **no** Dot queue; **no** v3; **no** live correct.

### Phase 1 — Internal engine (highest ROI)

1. Expand **insurer aliases** (SBI General Insurance → SBI General).  
2. **Matcher refresh:** persist `insurance_recon_infer_payment_component` onto events or staged norm table.  
3. **v2 KPI recompute** using effective component rules **without** flipping `matcher_version` to v3.  
4. **NO_CARD** — batch candidate review tooling (internal).  
5. **Accounts approval table** + server validation (replace boolean).  
6. Align **Edge MCP** deploy with repo when change window allows (no functional dependency for Phase 1).

### Phase 2 — Liability & corrections

1. Supersede pipeline for TP-style exceptions → revision DO.  
2. Admin UI / batch for correction promote (not Dot).  
3. Optional: Gmail Phase C worker (future) — **does not replace** Dot short term.

### Phase 3 — Matcher v3 decision

Activate **only** if Phase 1 metrics show shadow ≡ approved effective totals on golden + sample set.

### Testing & acceptance

- Golden claims (MOT, TP, 3001672209, SBI).  
- Regression: GST strict count, `NO_CARD` rate, material diff count drop.  
- Dashboard: mailbox loads **>1k** rows without 400.

### Rollback

`matcher_version` v2; redeploy prior edge; no DROP migrations.

---

## L. Final Recommendation (GO / NO-GO)

| Decision | Recommendation | Basis |
|----------|----------------|-------|
| **Continue matcher v2 as live KPI** | **GO** (short term) | Stable; known defects documented |
| **Activate matcher v3** | **NO-GO** | Exceptions + classification not resolved |
| **Automatic backend reconciliation** | **GO** (after Phase 1 approval) | Data sufficient; defects are systematic |
| **Dot `insurance_recon:correct`** | **NO-GO** | Backend should own corrections |
| **Live financial corrections (MCP)** | **NO-GO** | Approval not enterprise-grade; backup deferred |
| **Historical recalculation** | **CONDITIONAL GO** | After rules fixed; scripted refresh, Accounts sign-off |
| **Dot 436 / phase_1_exception_queue** | **NO-GO** | Superseded by this audit — internal first |
| **Full row backup before live money** | **NO-GO** (live) | Deferred — remains gate for live apply |

---

## M. Assumptions & Limitations

- Audit used **aggregated** production stats; full row exports not committed to git.  
- **436** classification is **2026-12-05**; marginal new Dot events may add keys.  
- Dot **121** GST list not attached — reconciliation **incomplete**.  
- **Bank credit** not confirmed from DB alone.  
- Edge MCP SHA lag **not** re-tested tool-by-tool after 0127.

---

## N. Operational Continuity (unchanged)

Both Gmail accounts, realtime-first ingest, Mar 2026 backfill scope, checkpoints, 15-minute schedule, OAuth renewal, and W3c monitoring **continue** — no audit-induced changes.

---

**Submitted for management review.** No implementation authorized by this document.