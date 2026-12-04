# BODYSHOP-INS-RECON-001 — End-to-End Data Integrity & Bidirectional MCP

**Status:** E0 read-only SQL complete — see [BODYSHOP-INS-RECON-001_E0_READ_ONLY_ASSESSMENT_RESULTS.md](BODYSHOP-INS-RECON-001_E0_READ_ONLY_ASSESSMENT_RESULTS.md). No production deploy authorized.  
**Date:** 2026-12-04  
**Relates to:** Operator spec “Techwheels Insurance Reconciliation — E2E Data Integrity and Bidirectional MCP Integration”  
**In-flight work:** W3c Phase B (72h OAuth) — **do not interrupt** Dot schedule, Gmail connections, or historical backfill.

---

## 1. Executive summary

Today’s stack is a **one-way, append-only ingest** path (Dot → MCP `dotIngestEvent` → Edge ingest secret → `ingest_insurance_recon_event` → `insurance_recon_events` → matcher → Recovery UI). It **does not** implement versioned corrections, liability supersession, GST-only component typing, closed-loop read-back verification, or bidirectional MCP read/correct tools.

**Primary discrepancy root causes (identified):**

| Area | Gap |
|------|-----|
| **Financial aggregation** | Matcher **sums all** `payment_advisory.net_inr/gst_inr/tds_inr` per `match_key` with no component tag, no supersession, no GST-only exclusion → **double-count / wrong MAIN** risk (Tests 1–3, 121 GST-only audit). |
| **Corrections** | Duplicate `source_event_id` → 409 only; **no update/replace**; doc §3.5 `parent_source_event_id` **not in schema** → corrections become extra rows or manual SQL. |
| **Liability / DO** | `insurance_do` vs `payment_advisory` split; liability revisions not modeled as effective vs historical. |
| **Verification** | Ingest returns 201/409; **no mandatory read-back**, matcher compare, or dashboard reconciliation gate. |
| **Mail date** | `email_date_ist` column exists; Dot/MCP schema **does not require** it; UI fell back to ingest time until app fix. |
| **MCP surface** | Only `dotIngestHealth` + `dotIngestEvent`; no claim bundle read, dedupe check, correction, or effective-totals read. |

Recommended path: **Phase E0 (design sign-off) → E1 (schema + effective-view layer) → E2 (MCP tools + Dot verifier) → E3 (integrity panel + regression harness)** without replacing the MCP plugin or exposing secrets to Dot.

---

## 2. Current architecture (as-built)

```
Gmail ──► Dot (parse, 15m schedule, checkpoints in Dot memory)
           │
           ▼
    ChatGPT MCP OAuth (Bearer) ──► insurance-recon-mcp
           │                         dotIngestHealth | dotIngestEvent
           ▼
    insurance-recon-ingest (DOT_INGEST_SECRET only on edge)
           │
           ▼
    ingest_insurance_recon_event (immutable insert, idempotent source_event_id)
           │
           ├──► insurance_recon_events (append-only)
           └──► refresh_insurance_recon_match → insurance_recon_claim_status
                      │
                      ▼
              Bodyshop Recovery — InsuranceReconGapPanel (human post via settlement RPCs)
```

**Protected (per spec A):** Production ingest, dual Gmail, Dot schedule/backfill, W3c OAuth test, no ledger auto-post from staging.

**Authority:** Staging = evidence; `bodyshop_settlement_lines` = posted money (unchanged).

---

## 3. Root cause — discrepancy classes

### 3.1 Matcher sums naive totals

`refresh_insurance_recon_match` aggregates:

```sql
sum(net_inr), sum(gst_inr), sum(tds_inr)
FROM insurance_recon_events
WHERE match_key = ? AND excluded_from_post = false AND event_type = 'payment_advisory'
```

Implications:

- **GST-only advisories** with `net_inr > 0` inflate **MAIN** suggested amounts (Test 3, ICICI MOT18182634).
- **Multiple advisories** for one claim (partial payments, revisions) **add** rather than pick **effective** liability.
- **Revised liability** (Test 2: event 644 vs revised 64,111.50) — both remain in sum unless manually excluded.
- **gross_inr** stored but **not used** in matcher; no rule “GST included in gross → do not add GST twice.”

### 3.2 No correction / supersession model

- `ingest_insurance_recon_event`: insert only; duplicate `source_event_id` → `status: duplicate`.
- No `record_version`, `supersedes_event_id`, `effective_status`, `correction_of`.
- Dot doc suggests `parent_source_event_id` — **not implemented** in RPC or MCP tool schema.

### 3.3 Component and evidence typing gaps

Stored columns: `net_inr`, `gst_inr`, `tds_inr`, `gross_inr`, `do_amount_inr`, `evidence_type`, `excluded_from_post`.

**Missing for spec D:**

- `policy_number`, `invoice_number` (on events), `payment_component` (MAIN | GST_ONLY | TDS_ONLY | …), `liability_kind` (original | revised), `bank_confirmed` flag.
- No distinction **insurer remittance advice** vs **confirmed bank credit** (batch/bank excluded by evidence type only).

### 3.4 Closed-loop verification absent

Current success = HTTP 201 + JSON from RPC. No:

- Post-write SELECT compare
- Matcher effective totals check
- Dashboard KPI cross-check
- `verification_status` on operations

Smoke scripts (`insurance-recon-mcp-smoke.sh`) use `client_credentials` — **not** Dot path (documented).

### 3.5 Dashboard vs API consistency

- UI loads audit RPC + client enrichment (`loadInsuranceReconGapRows`); KPI counts can use **client-side** rules (e.g. DO missing) ahead of DB `exception_codes` backfill.
- **Single source of “effective” amounts** does not exist — matcher DB vs UI filters can diverge until backfill.

---

## 4. Proposed MCP API contracts (bidirectional, Dot-safe)

**Keep:** `dotIngestHealth`, `dotIngestEvent` (backward compatible).

**Add tools** (all `insurance_recon:ingest` or split read scope `insurance_recon:read`):

| Tool | Purpose | Auth |
|------|---------|------|
| `dotGetEvent` | Read one event by `source_event_id` | Bearer |
| `dotListClaimEvidence` | All events + corrections for `match_key` or claim_norm | Bearer |
| `dotCheckSourceProcessed` | By `gmail_references` / attachment hash / subject+date | Bearer |
| `dotSubmitCorrection` | Versioned correction (new `source_event_id`, links `corrects_event_id`) | Bearer |
| `dotSupersedeLiability` | Mark prior liability event superseded; set effective liability row | Bearer |
| `dotListExceptions` | Unresolved `exception` events + claim_status exceptions | Bearer |
| `dotGetClaimReconState` | Effective totals + exception_codes + mail snapshot | Bearer |
| `dotGetIngestStats` | Superset of `get_insurance_recon_ingest_health` + integrity counters | Health: no auth / Stats: Bearer |

**`dotSubmitCorrection` payload (sketch):**

```json
{
  "idempotency_key": "uuid",
  "corrects_source_event_id": "original-id",
  "correction_reason": "claim_norm typo",
  "expected_record_version": 3,
  "patch": { "claim_norm": "...", "net_inr": null },
  "supporting_gmail_references": "...",
  "schema_version": 2
}
```

**Response must include:** `stored_event_id`, `read_back` object, `verification`: `{ payload_match, matcher_effective, warnings[] }`.

**Dot must not receive:** `DOT_INGEST_SECRET`, service role, or direct Postgres.

---

## 5. Database migration requirements (proposed DBL-0120+)

**E1 — Evidence versioning (no delete of historical rows)**

- `insurance_recon_events`: add `record_version`, `effective_status` (active | superseded | corrected), `supersedes_event_id` FK self, `corrects_event_id`, `idempotency_key` UNIQUE, `payment_component`, `policy_number`, `invoice_number`, `liability_amount_inr`, `liability_revision_no`, `parent_source_event_id` (alias of corrects), `verified_at`, `verification_json`.
- `insurance_recon_corrections` audit table (append-only) OR use `event_type = 'correction'` with strict RPC.
- `insurance_recon_source_dedup` (`gmail_message_id`, `attachment_sha`, `row_fingerprint`) UNIQUE for processed check.

**E2 — Effective totals (matcher v3)**

- Replace naive `sum(net_inr)` with `sum_effective_component(match_key, 'MAIN'|'GST'|'TDS')` respecting supersession + `payment_component`.
- Store on `insurance_recon_claim_status`: `effective_main`, `effective_gst`, `effective_tds`, `effective_liability`, `original_liability`, `computation_version`.
- Function `get_insurance_recon_effective_claim(p_match_key)` — **single authority** for MCP + dashboard.

**E3 — Integrity ops**

- `insurance_recon_operation_log` (insert/correction/supersede, actor, idempotency, verify steps, mismatch flags).
- Extend `get_insurance_recon_ingest_health` → `get_insurance_recon_data_integrity` with counters in spec H.

**E4 — RPCs**

- `ingest_insurance_recon_correction`
- `supersede_insurance_recon_liability`
- `verify_insurance_recon_event(p_event_id)` — read-back compare

All writes: **SECURITY DEFINER**, transaction boundaries, `expected_version` optimistic lock.

**Rollback:** New columns nullable; matcher v2 path flag until regression pass; no DROP of `insurance_recon_events` rows.

---

## 6. Security controls

- **Dot:** OAuth Bearer only; PKCE + refresh (W3c); scopes `insurance_recon:ingest` + optional `insurance_recon:read`.
- **Edge:** MCP verifies JWT; ingest still uses `DOT_INGEST_SECRET` server-side only.
- **Corrections:** Allowed limits in RPC (field whitelist, no negative effective liability without exception); ambiguous conflicts → `exception` queue only.
- **No auto-post:** Matcher/UI cannot call `add_bodyshop_settlement_line` from ingest/correction RPCs (enforce in code review + DB grants).
- **RLS:** Read via `insurance_recon_can_view`; write corrections via new `insurance_recon_can_correct` (admin + accounts modify + service_role).
- **Audit:** All corrections in `insurance_recon_operation_log`; compensating correction for rollback.

---

## 7. Implementation plan (phased, production-safe)

| Phase | Scope | Dot / prod impact |
|-------|--------|-------------------|
| **E0** | Sign-off this doc + API schemas + DBL ledger entries | None |
| **E1** | DB migrations E1–E2 behind feature flag; backfill `payment_component` heuristics **read-only report** for 121 GST-only (no mass rewrite) | Ingest unchanged |
| **E2** | Matcher v3 effective totals; backfill `refresh_insurance_recon_match_all`; align dashboard to `get_effective_*` only | Matcher output may change KPIs — UAT window |
| **E3** | MCP tools + `dotIngestEvent` v2 optional fields (`email_date_ist`, `payment_component`, `liability_*`); Dot closed-loop verifier in instructions | Dot software update after Platform E3 deploy |
| **E4** | `dotSubmitCorrection` / supersede; operator UI read-only correction history | Corrections enabled per insurer canary |
| **E5** | Data Integrity panel (spec H) + drill-down | UI only |
| **E6** | Regression automation (Tests 1–4 + chaos cases) in CI + operator checklist | None on prod until green |

**Parallel:** Complete **W3c Phase B**; do not reset OAuth or delete events.

**Deploy gate:** Accounts + Platform sign E0/E2 UAT on golden tests before enabling matcher v3 on prod.

---

## 8. Regression test plan (maps to spec G)

| Test | Current expected failure | Pass criteria after E2/E4 |
|------|------------------------|---------------------------|
| **1** Tata AIG 3001672209 / DEUTH00633610586X | GST may be folded into MAIN sum | Effective MAIN/GST/TDS match source; dashboard = MCP read_back; no GST double-count |
| **2** TP20038298 / events 644, 636, 765 | All advisories summed | Effective liability 64,111.50; 644 superseded in totals not in sum; 636 not duplicated |
| **3** MOT18182634 / GST events 511, 483 | GST-only in MAIN sum | `payment_component=GST_ONLY` excluded from MAIN; disputed MAIN excluded from post suggestions |
| **4** 121 GST-only audit | Manual SQL only | Per-event report + dashboard chip; no bulk auto-correct without operator confirm |

**Chaos:** duplicate idempotency_key, concurrent correction, timeout after 201 (read-back job), stale version, OAuth mid-ingest — scripted in `scripts/insurance-recon-e2e-*.mjs` (new).

**Evidence:** Extend `BODYSHOP-INS-RECON-001_TEST_MATRIX.md` with section **E2E Integrity**.

---

## 9. Dashboard integrity (spec F)

- **Single calculator:** `get_insurance_recon_effective_claim` used by MCP `dotGetClaimReconState`, audit RPC, and React panel.
- **Separate columns in UI:** remittance advised vs posted ledger vs outstanding (already partially split; add liability original/revised).
- **Invalidate:** After ingest/correction RPC success, `refresh_insurance_recon_match` + optional realtime subscription later.
- **Exclude:** `insurance_recon_event_is_operational`, superseded rows, smoke ids, batch-only controls.

---

## 10. Acceptance checklist (operator spec I)

- [ ] E0 approved (this document + OpenAPI/MCP schema PR)
- [ ] No production DDL until E0 signed
- [ ] W3c Phase B complete or explicitly parallel-tracked
- [ ] Tests 1–4 pass on staging clone with prod snapshot
- [ ] 121 GST-only individually reviewed (report export)
- [ ] Bidirectional MCP tools documented in `DOT_PLUGIN_SETUP.md`
- [ ] Integrity panel live with mismatch counters = 0 during canary week
- [ ] Audit trail queryable for every correction
- [ ] No unauthorized ledger/card writes from new RPCs (security review)

---

## 11. Immediate read-only actions (no deploy)

1. Run prod SQL snapshots: events for Tests 1–3 claim keys; export 121 GST-only list with `net_inr`, `gst_inr`, `evidence_type`.
2. Compare matcher `suggested_*` vs raw events for discrepancy quantification.
3. Confirm Dot payloads populate `email_date_ist` and `gross_inr` on sample of last 50 events.
4. Finish W3c Phase B evidence template.

---

**Next step:** Platform + Accounts review **§4–§7**; approve or amend; then open implementation branch for **E1** migrations only (no prod apply until sql_checks + sign-off).

---

## Appendix A — MCP server extension feasibility (operator confirmation, 2026-12-04)

**Question:** Can read-back, correction, supersession, and reconciliation verification be added to the **existing** Techwheels Insurance Recon MCP server without breaking W3c / Dot backfill?

**Answer: Yes**, as an **additive** edge-function change on the same deployment. **No production change is authorized** until E0 approval; Dot’s historical backfill, self-audit, and OAuth Phase B test must continue undisturbed.

| Requirement | Confirmation |
|-------------|--------------|
| **Same MCP URL & plugin identity** | **Yes.** Single function `insurance-recon-mcp`; URL and display name **Techwheels Insurance Recon** unchanged. New tools extend the in-memory `TOOLS` array; `tools/list` returns the union. |
| **Existing tool names & backward compatibility** | **Yes.** `dotIngestHealth` and `dotIngestEvent` keep names, required fields, and ingest path (`ingestEvent` → `insurance-recon-ingest` + `DOT_INGEST_SECRET`). New tools are **new names** only (e.g. `dotGetClaimReconState`, `dotSubmitCorrection`). Optional: extend health JSON `operations` list — non-breaking. |
| **W3c OAuth refresh-token** | **Yes.** Unchanged `insurance-recon-dot-oauth` + DBL-0114 rotation. New tools call the same `verifyDotBearer()`; no change to PKCE, refresh grant, or token TTL unless separately approved. |
| **MCP tool discovery** | **Yes.** `POST …/insurance-recon-mcp` `tools/list` already advertises all tools. After a **future** edge deploy, operator uses **Retry discovery** on the **existing** plugin entry (documented in `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md`) — **no new plugin URL**. |
| **Dot access with permissions** | **Yes**, with **E0 security amendment:** separate OAuth scopes for **read** vs **correct** vs **ingest**; server-side RPC authorization for corrections. One-time plugin reauthorization after upgrade is acceptable. Ingest scope alone **must not** authorize corrections. |
| **No Dot secrets** | **Yes.** Dot never receives `DOT_INGEST_SECRET`, client secret, or refresh token. New write paths remain **MCP → edge → service RPC** only. |
| **Checkpoints, DB rows, Dot schedule** | **Yes — unaffected by MCP code deploy.** Gmail checkpoints and 15-minute schedule live in **Dot** instructions/memory, not Postgres. Existing `insurance_recon_events` rows are append-only; new features add columns/RPCs, not destructive migration on ingest path. |
| **Staging before production** | **Feasible with current constraints.** Bodyshop recon historically ships **prod-only** waves; there is no separate Dot staging project documented. **Approved test strategy:** (1) extend `insurance-recon-mcp-smoke.sh` + RPC unit sql_checks; (2) Supabase **branch** or snapshot DB + local/branch edge if available; (3) **canary**: deploy MCP tools that are **no-op / dry_run** until DB E1 is applied; (4) Dot **does not** point at test URLs until operator sign-off — prod Dot keeps current plugin URL during backfill/OAuth test. |
| **Additional authorization / tool approval** | See below. |

### Authorization & operator steps (after future deploy, not now)

1. **ChatGPT Plugins:** **Retry discovery** once after edge deploy so tool schemas refresh. **Disconnect/reconnect OAuth** only if new OAuth **scopes** are added (not required if all tools use `insurance_recon:ingest`).
2. **Workspace policy:** Some ChatGPT workspaces prompt users when **new tools** appear; operator may need to **accept** updated tool list once per workspace (OpenAI product behavior — not controlled by Techwheels).
3. **Dot instructions:** Update custom instructions to call new verifier/correction tools **after** Platform UAT; optional during backfill (ingest-only mode).
4. **Techwheels RBAC:** Correction/supersede RPCs should require `insurance_recon_can_correct` (new) in addition to Bearer — MCP token does not replace DB-side limits.
5. **No OpenAI “tool approval” API** on our side; compliance is discovery + OAuth scope + Dot prompt governance.

### Architectural constraint (unchanged)

MCP handler today only authenticates **write** on `dotIngestEvent`. New pattern: **read tools** may use Bearer too; **health** may stay unauthenticated or expose only non-sensitive stats — design choice at E3, default **Bearer for all except dotIngestHealth** to avoid data leak.

### Explicit non-actions (current mandate)

- **No** production edge deploy of MCP changes until E0/E3 approved.
- **No** Dot URL change, plugin delete/recreate, or OAuth mass reconnect during W3c Phase B / historical backfill unless incident-driven.
- **No** moving `DOT_INGEST_SECRET` to Dot or chat.