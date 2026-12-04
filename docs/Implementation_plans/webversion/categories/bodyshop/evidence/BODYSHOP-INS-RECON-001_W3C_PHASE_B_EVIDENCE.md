# W3c Phase B — 72h unattended reliability (template)

**W3c resolved:** No — only after this checklist passes from **Filter Insurance Emails** Dot on the **15-minute schedule**.

## Start criteria

- [ ] Operator completed one-time MCP reconnect (`offline_access` + PKCE S256).
- [ ] Authenticated `dotIngestEvent` from Dot (not health-only).
- [ ] Record **start time (IST):** _______________

## Ingestion policy (unchanged)

Every scheduled run: **realtime first**, then historical backfill (Dec 2026 → Nov → … → Mar 2026), newest-first within month, **both** Gmail accounts. Continue realtime after backfill completes.

## Acceptance (72h from start)

| # | Criterion | Pass? | Evidence |
|---|-----------|-------|----------|
| B1 | ≥3 automatic token renewals in 24h (`token_refreshed` in audit) | | |
| B2 | Forced access expiry → Dot ingest succeeds without manual reconnect | | |
| B3 | Authenticated `dotIngestEvent` after renewal | | |
| B4 | 72h unattended — no routine manual reconnect | | |
| B5 | Historical checkpoint advances when validated pending mail remains | | |
| B6 | Pending records preserved through transient failures | | |

## Monitoring (admin / SQL)

**OAuth refreshes (24h):**

```sql
SELECT created_at, event, grant_type, error_code, meta
FROM public.insurance_recon_oauth_audit
WHERE created_at > now() - interval '24 hours'
ORDER BY created_at DESC;
```

**Ingest progress:**

```sql
SELECT count(*) AS total_events,
       max(id) AS latest_id,
       max(ingested_at) AS last_ingest
FROM public.insurance_recon_events
WHERE source_event_id NOT LIKE 'mcp-smoke%'
  AND source_event_id NOT LIKE 'w3c-%';
```

**UI:** Bodyshop Recovery → Mailbox recon → **Ingestion health** (stall banner if open exceptions + no ingest 30m).

## End

- **End time (IST):** _______________
- **Declared by:** _______________