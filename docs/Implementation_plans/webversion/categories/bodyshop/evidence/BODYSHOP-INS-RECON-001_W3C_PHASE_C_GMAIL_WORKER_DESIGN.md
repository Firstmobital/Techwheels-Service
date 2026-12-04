# W3c Phase C — Gmail ingestion worker (design only)

**Status:** Conditional on Phase B failure · **Not approved for build**

## Purpose

Independent of ChatGPT Dot OAuth, poll **two Gmail accounts**, ingest via existing `insurance-recon-ingest` → `ingest_insurance_recon_event`.

## Components

| Layer | Choice |
|-------|--------|
| Scheduler | `pg_cron` every **10–15 min** → invoke edge `insurance-recon-gmail-worker` |
| Gmail auth | Google OAuth **refresh tokens** per mailbox (Secret Manager / Supabase vault) |
| Checkpoints | `insurance_recon_gmail_checkpoints` (account_id, mode realtime\|backfill, month_yyyymm, page_token, last_message_id, updated_at) |
| Queue | `insurance_recon_ingest_pending` (idempotency_key, payload jsonb, attempts, last_error) |
| Attachments | Fetch → virus-scan hook → store ref in payload only (no auto-ledger) |

## Processing order (each run)

1. **Realtime** — both accounts, `q: newer_than:1d` insurer filters, newest first.
2. **Backfill** — month queue Dec 2026 → Mar 2026, newest first within month.
3. Drain **pending** queue retries (exponential backoff, max 5).

## Estimate

**10–14 dev days** including MIME parsers, dual-account secrets UI, Phase D dashboard wiring.

## Exit criteria to start Phase C

Phase B 72h Dot test **fails** OR explicit operator approval to dual-path ingest.