# E1 — Historical correction and migration strategy (draft)

**No blind rewrite of `insurance_recon_events` in production.**

## Record classes

| Class | Detection (heuristic) | Action |
|-------|----------------------|--------|
| **Verified correct** | Golden tests + source mail | No migration row |
| **Confirmed classification error** | Source proves wrong `payment_component` or channel | Correction row + optional `payment_component` on new ingest |
| **Missing financial fields** | Null `do_amount_inr` on DO; null `email_date_ist` | Dot re-extract or correction `financial_field` with evidence_ref |
| **Superseded liabilities** | Exception narrative (644/765 pattern) | `supersede_liability`; mark 644 `effective_status=superseded` |
| **Duplicate evidence** | Same UTR + claim two advisories | Mark duplicate; one active for sums |
| **Unresolved / ambiguous** | DO GST ≠ payment GST, different Gmail ids | Hold; exception; **do not** auto-correct |

## Migration phases (local / branch report first)

1. **Inventory** — Export strict/broad GST CSV (done E0); Matcher v2 vs v3 shadow on all `match_key` with GST-only candidates.  
2. **Classify** — Operator triage per event; no bulk SQL updates.  
3. **Simulate** — Apply corrections in branch DB only; run regression golden tests.  
4. **Pilot** — Single-claim corrections via RPC with idempotency.  
5. **Batch** — Accounts-approved subset; still append-only.

## Preservation

- Original `source_event_id`, `payload`, `gmail_references` never deleted.  
- Superseded rows remain queryable (`effective_status`).  
- Posted ledger (`bodyshop_settlement_lines`) **out of scope** for automated backfill; manual Accounts adjustment if needed.

## E0 populations

- **129 strict** GST-only candidates — **not** confirmed errors.  
- **8** broad-only ICICI rounding rows — prioritize source review before classification.  
- **Dot 121** — reconcile when CSV attached (`BODYSHOP-INS-RECON-001_E0_DOT_121_RECONCILIATION.md`).