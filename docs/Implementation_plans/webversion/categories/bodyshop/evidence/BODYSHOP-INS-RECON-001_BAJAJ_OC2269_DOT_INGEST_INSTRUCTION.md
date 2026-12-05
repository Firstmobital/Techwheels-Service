# Dot execution — Bajaj OC2269 October insurer advisories (authorized)

**Send this to the existing Filter Insurance Emails Dot** (do not create a new Dot or worker).

**Authorization:** Accounts explicit approval 2026-12-05 — **evidence ingest only** for three rows below. **Not** ledger posting, corrections, or settlement.

**Release case-specific dry-run hold** for these three `source_event_id`s only.

---

## Instruction (paste to Dot)

```text
AUTHORIZED PRODUCTION INGEST — case-specific hold released for exactly three events.

Claim OC-27-1401-1870-00002269 (norm OC271401187000002269), vehicle RJ60CB5762, invoice EMBTAI2627007502.
Source Gmail 1a148d0f40e49908 (already verified). October UTR SCBLN52026101600760025.

For each payload below, call dotIngestEvent once with the exact JSON fields (do not change amounts).
If status is duplicate, call dotVerifyEventReadback for the returned event_id and stop retries for that row.
After all three, call dotGetClaimReconState for match_key "Bajaj General|OC271401187000002269" and report effective Main, GST, TDS.

Do NOT re-ingest or modify existing events 237–239 (Nov GST_ONLY) or 597–599 (excluded bank advice).
Do NOT post ledger, job card, or settlement.

Payload 1 — approval 101456820:
(paste proposed_ingest_payload from appendix for 101456820)

Payload 2 — approval 101456821:
(paste proposed_ingest_payload from appendix for 101456821)

Payload 3 — approval 101456822:
(paste proposed_ingest_payload from appendix for 101456822)

Expected effective totals after refresh: Main 20659, GST 3794, TDS 423.
```

**Machine payloads:** `BODYSHOP-INS-RECON-001_DOT_APPENDIX_BAJAJ_OC2269_OCT_ADVISORIES.json` → `proposed_october_payment_advisories[].proposed_ingest_payload`.

**Canonical IDs:**

- `1a148d0f40e49908:1a148d0f40e49908:approval-101456820`
- `1a148d0f40e49908:1a148d0f40e49908:approval-101456821`
- `1a148d0f40e49908:1a148d0f40e49908:approval-101456822`