# Permanent closed-loop reconciliation (design baseline)

**Unchanged:** both Gmail accounts, realtime-first, backfill since **1 Mar 2026**, checkpoints, 15m Dot schedule, OAuth auto-refresh.

```
Gmail discovery (Dot / future Phase C worker)
    → stable source_event_id extraction
    → dotLookupSourceEvent (duplicate)
    → dotIngestEvent (insert / duplicate read-back)
    → dotVerifyEventReadback / dotGetClaimReconState
    → matcher v2 KPIs (dashboard) + integrity panel
    → dotCompareMatcherShadow (v3 read-only shadow)
    → dotListUnresolvedExceptions
    → discrepancy / work queue (436 classifier + Dot prompts)
    → dotApplyCorrection dry_run (+ evidence_ref, reason)
    → Accounts approval_reference + promote_from_correction_id
    → dotApplyCorrection live (accounts_approved, expected_record_version, NEW idempotency_key)
    → finalize → supersede / classification on events (not ledger lines)
    → read-back + dashboard mailbox recon verification
```

| Insurer / time | Mechanism |
|----------------|-----------|
| All insurers | Same MCP + matcher + exception_codes |
| Historical ≥ Mar 2026 | `since` on audit RPC + dashboard scope |
| Future realtime | Dot 15m ingest + verify read-back per batch |
| Self-audit | `dotVerifyEventReadback`, W3c monitor, ingestion health panel |

**Gmail worker Phase C:** not deployed; Dot remains ingestion path. Do not reset checkpoints.