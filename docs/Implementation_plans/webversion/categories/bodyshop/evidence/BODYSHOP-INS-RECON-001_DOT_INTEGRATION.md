# BODYSHOP-INS-RECON-001 — ChatGPT Dot integration (realtime ingest)

**Plan:** `BODYSHOP-INS-RECON-001_MAILBOX_INSURANCE_RECONCILIATION_PLAN_2026-12-02.md`  
**Created:** 2026-12-02  
**Owner:** Bodyshop Team + Accounts (Dot config) + Platform (API)  
**Status:** Ingest + W3 OAuth gateway **live** (machine/client tested). **Dot automation UNVERIFIED** — see `BODYSHOP-INS-RECON-001_DOT_CAPABILITY_VERIFICATION.md` (Dot ≠ Custom GPT Actions; `client_credentials` not documented for Dot).

Dot project context (operator setup): **Techwheels Service** → task name example **Filter Insurance Emails** (Gmail: `bodyshop.techwheels@gmail.com` and any second mailbox Accounts uses).

---

## 1) What Dot must do (summary)

| When | Dot action | Techwheels |
|------|------------|------------|
| New relevant Gmail message | Parse → **POST ingest event** (one or more JSON rows) | Store staging → run matcher → update audit flags |
| Same message seen again | Send same `source_event_id` → API returns **duplicate OK** | No second row |
| End of month (optional) | **POST period close** summary (counts only) | Dashboard view; does not replace events |
| Operator asks | May still build **Excel** for human audit | UI upload remains backup |

Dot must **never** call `add_bodyshop_settlement_line`, update repair cards, or post amounts without human preview in Techwheels Recovery.

---

## 2) Dot project — custom instructions (paste into Dot)

Use this as the Dot’s standing instructions. Dot **does not** store Techwheels ingest secrets ([Dot FAQs](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs)). **Do not assume** OpenAPI Custom GPT Actions apply to Dot — Dot uses **ChatGPT Plugins** (e.g. custom MCP). After Platform confirms plugin/tool wiring (verification memo §G2), instruct Dot to call that plugin/tool after parsing mail.

```text
You are the insurance mailbox agent for First Mobital / Techwheels bodyshop (Jaipur).

MAILBOXES
- Monitor bodyshop insurance inboxes connected to this Dot (e.g. bodyshop.techwheels@gmail.com).
- Process only messages that are insurer payment advisories, NEFT/RTGS notices, claim payment detail spreadsheets/PDFs, delivery orders, liability letters, or workshop paid data from insurers.

REALTIME PUSH (PRIMARY)
- After you extract structured data from a NEW message or attachment, call the **Techwheels insurance ingest Action** for EACH logical row (OAuth — Platform registers the Action on the Dot project; you never hold the server secret).
  Operation: POST ingest event (`?route=event`)
  Body: JSON per section 4 of BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md (event_type, source_event_id, insurer, claim, amounts, utr, evidence_type, gmail_ref, excluded_from_post).
- Use a stable source_event_id = gmail_thread_id + ":" + gmail_message_id + ":" + row_index (or attachment hash + row_index for Excel rows).
- If the API returns 409 or "duplicate", stop retries for that event.
- On API failure, log the payload in the Dot output and retry at most 3 times with 5-minute backoff; do not lose the parse result.

EVIDENCE RULES (MATCH NOVEMBER WORKBOOK)
- evidence_type / source_type values you may send:
  Payment advisory: "Insurer advice" | "Batch control" | "Bank advice only"
  DO: "Delivery order" | "Liability authorization" | "Internal DO reference"
- Set excluded_from_post=true when evidence_type is "Batch control" or "Bank advice only", or when claim number is missing on a payment line.
- match_key = insurer_display + "|" + claim_norm where claim_norm is uppercase alphanumeric only (no hyphens/spaces).
- Insurer display names: use workbook-style short names (e.g. "Bajaj General", "Go Digit", "ICICI Lombard") — Techwheels maps aliases server-side.

DO NOT
- Post money, change job cards, or confirm bank credit unless Techwheels adds a separate confirmed_credit API later.
- Aggregate batch UTR totals as a single claim post suggestion.
- Invent claim numbers or amounts when PDF is locked; create an exception event instead.

EXCEPTIONS
- For protected PDFs, missing amounts, or unparseable DO: POST event_type "exception" with category matching workbook (e.g. "Protected attachment not unlocked").

MONTHLY EXCEL (BACKUP)
- If asked, you may still produce Techwheels_Insurance_Reconciliation_{Month}_{Year}.xlsx with the same six sheets for upload in Recovery.
- Realtime API rows remain authoritative; Excel is a snapshot for Accounts review.
```

---

## 3) Dot prompts — operator playbook

### 3.1 One-time setup (human in ChatGPT Dot UI)

Prompt to Dot:

```text
Read BODYSHOP-INS-RECON-001 Dot integration spec in our Techwheels repo evidence file (or paste custom instructions from section 2).
Confirm Gmail accounts are connected. Acknowledge you will call the **Techwheels insurance ingest Action** (OAuth) for each new row — you do not need and must not receive the raw ingest secret.
List which insurer senders and subject patterns you will treat as in-scope.
```

Expected Dot reply: sender list, polling vs push note, confirmation it will not post ledger entries.

### 3.2 Daily / continuous (automation trigger)

If Dot supports scheduled or “on new mail” automation, use:

```text
For every new in-scope insurance email since your last successful sync:
1. Open attachments; recover embedded files from forwards if needed.
2. Extract claim-level payment lines (net, GST, TDS, UTR, payment date) OR DO/liability rows OR exception metadata.
3. Call Techwheels ingest API once per row with stable source_event_id.
4. Reply with a short summary: N events pushed, M duplicates skipped, K exceptions.
Do not wait until month-end to push.
```

### 3.3 Manual catch-up (after API outage)

```text
Scan Gmail for insurance payment and DO messages from {start_date} to {end_date} that may not have been pushed to Techwheels.
For each message, compute source_event_id; attempt ingest; report duplicates vs newly created vs failures.
Produce a table: date, insurer, claim, utr, api_status.
```

### 3.3b Phased history backfill (Mar 2026 → present; operator-approved)

Run **one phase at a time** in this order so Techwheels Bodyshop Recovery shows **newest mail first**, then month buckets **new → old**:

1. **Realtime** — §3.2: all in-scope mail since last successful sync through today (India time).
2. **November 2026** — §3.3 with `start_date=2026-11-01`, `end_date=2026-11-30`.
3. **October 2026** — `2026-10-01` … `2026-10-31`.
4. Continue **one calendar month per prompt** backward until **March 2026** is covered (`start_date=2026-03-01`, `end_date=2026-03-31`).

Within each month, process messages **newest mail date first** inside that window. Still call `dotIngestEvent` once per row; stable `source_event_id`; do not post ledger from Dot.

After each phase, Accounts checks Bodyshop Recovery → **Mailbox recon** with scope **Since 1 Mar 2026** before approving the next older month.

### 3.3c Production auto-ingest + historical checkpoint (post reauth)

Use after OAuth/plugin reauth when realtime ingest has resumed (e.g. event 115 accepted):

```text
Reauthentication is now successful and event {latest_event_id} has been accepted.

Continue production ingestion automatically without waiting for further instructions.

Your existing 15-minute schedule must perform BOTH activities during every execution:
1. Check both Gmail accounts for new relevant insurance emails and immediately ingest their records.
2. Continue historical backfill from the saved checkpoint using the remaining execution capacity.

Do not use the scheduled execution only for Gmail monitoring. Every run must also advance historical ingestion until the entire period from 1 March 2026 to the current date is covered.

Prioritize: new incoming emails; pending December source documents; eight validated November GST rows; remaining November records; October through March, newest first.

Process as many validated records as reliably possible during each execution. Do not stop after submitting a single record.

After every run, retain the checkpoint and automatically resume during the next scheduled execution.

Monitor OAuth token renewal. If authentication fails, attempt supported automatic renewal. If human reauthentication is required, notify me immediately and retain all pending records.

For every execution, record: start/finish time, emails checked, historical month processed, events created, duplicates, failures, latest accepted event ID, cumulative month-wise counts, next scheduled execution.

If a run creates zero events while validated historical records remain pending, explain the exact reason.

Continue until all historical months are verified, then maintain permanent 15-minute new-mail monitoring and daily missed-mail recovery.

No additional approval is required for genuine insurance evidence ingestion.

Never post financial ledger entries or modify repair cards.

Confirm that the next scheduled execution includes historical backfill, not just Gmail monitoring.
```

### 3.4 Month close (optional; does not replace events)

```text
For calendar month {Month} {Year} (India time):
Compute dashboard counts from rows already pushed to Techwheels (or from mail if API history unavailable).
POST period_close to Techwheels with counts only.
Optionally generate Techwheels_Insurance_Reconciliation_{Month}_{Year}.xlsx for Accounts; note in cover that realtime API is source of truth.
```

### 3.5 When Accounts reports wrong match

```text
Do not change Techwheels cards. Re-send the same source_event_id with corrected claim_norm or vehicle only if Platform marks the event as replaceable; otherwise open a new event with parent_source_event_id and remark "correction".
```

---

## 4) Ingest API contract (for Platform + Dot)

**Base URL (production):** `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-ingest`  
**Routes:** append query `?route=event` | `?route=period-close` | `?route=batch` (default infers from JSON if omitted).  
**Auth (server):** `Authorization: Bearer {DOT_INGEST_SECRET}` — stored **only** in Techwheels backend (Supabase Edge secrets + gitignored operator `.env.local` for smoke). **Not** in Dot, chat, or repo.

**Auth (Dot → Techwheels):** **Unverified product binding.** Documented OpenAI paths: (A) **Custom GPT Action** — OAuth in GPT editor is **`authorization_code`**, not documented as `client_credentials` ([GPT Action authentication](https://developers.openai.com/api/docs/actions/authentication)); (B) **Dot + MCP plugin** — connect in Plugins tab ([Custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)). W3 gateway + token endpoint is implemented for **platform/scripts/future MCP bridge**; Dot must not receive `DOT_INGEST_SECRET`.

### 4.1 Single event — `POST .../insurance-recon-ingest?route=event`

```json
{
  "schema_version": 1,
  "source_event_id": "1a1c465f04fd85c4:claim-row-2",
  "source_system": "chatgpt_dot",
  "ingested_at": "2026-11-10T08:12:00+05:30",
  "event_type": "payment_advisory",
  "insurer": "Bajaj General",
  "claim_raw": "OC-27-1401-1801-00004240",
  "claim_norm": "OC271401180100004240",
  "match_key": "Bajaj General|OC271401180100004240",
  "vehicle": "RJ45CX8884",
  "insured_name": null,
  "payment_date": "2026-11-09",
  "source_email_received_at": "2026-11-10T09:42:00+05:30",
  "email_date_ist": "2026-11-10",
  "net_inr": 9577,
  "gst_inr": 1759,
  "tds_inr": 196,
  "gross_inr": 11532,
  "utr": "SCBLN52026110900643817",
  "evidence_type": "Insurer advice",
  "payment_notes": "GST HOLD",
  "excluded_from_post": false,
  "gmail_references": "https://mail.google.com/mail/...",
  "email_subject": "Claim Payment Details--FIRST MOBITAL PVT LTD TATA JAIPUR",
  "source_attachment": "Claim Payment Details--FIRST MOBITAL PVT LTD TATA JAIPUR.xlsx"
}
```

`event_type` enum: `payment_advisory` | `insurance_do` | `exception`

**DO event** — use `do_amount_inr`, `source_type`, `do_date`; TDS/GST optional per insurer format.

**Exception event** — `exception_category`, `what_needs_attention`, optional `claim_number`, `gmail_ref`.

**Responses:**

| HTTP | Meaning |
|------|---------|
| 201 | Created; matcher queued or completed |
| 409 | Duplicate `source_event_id` |
| 400 | Validation error (Dot must fix payload) |
| 401 | Bad secret |

### 4.2 Period close — `POST .../insurance-recon-ingest?route=period-close` (optional)

```json
{
  "schema_version": 1,
  "period_start": "2026-11-01",
  "period_end": "2026-11-30",
  "timezone": "Asia/Kolkata",
  "source_system": "chatgpt_dot",
  "counts": {
    "advisory_rows": 229,
    "insurer_do_rows": 105,
    "exceptions_open": 9
  },
  "closing_status": "Incomplete",
  "notes": "Confirmed bank credit not automated in v1."
}
```

### 4.3 Batch fallback — `POST .../insurance-recon-ingest?route=batch` (Excel parity)

Multipart or JSON array for month upload from UI or Dot bulk backfill — same row shape as event; shared `batch_id` assigned server-side.

---

## 5) Configuration checklist (Techwheels backend + Dot Action)

| Item | Where | Owner |
|------|--------|-------|
| `DOT_INGEST_SECRET` | **Techwheels only:** `supabase secrets set` + gitignored `.env.local` (smoke / break-glass) | Platform |
| Ingest URL (internal) | `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-ingest` | Platform |
| Dot OAuth Action | Dot project → Actions / custom plugin → OAuth client pointed at Techwheels auth | Platform + Accounts |
| Public Action base URL | Techwheels OAuth gateway (W3 — validates Dot token, proxies ingest) | Platform |
| Gmail OAuth | Dot browser / Google connector | Accounts |

**Dot does not configure** `DOT_INGEST_SECRET`. [Dot privacy FAQ](https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs) covers website login vaults, not API keys.

**Platform tasks (Wave W2 — done):**

1. Generate secret: `openssl rand -hex 32` (rotate immediately if secret was ever exposed in chat, logs, or screenshots).
2. `supabase secrets set DOT_INGEST_SECRET=... --project-ref jmdndcphkmaljhwgzqxq` (`.env.local` own line only).
3. Deploy: `supabase functions deploy insurance-recon-ingest --project-ref jmdndcphkmaljhwgzqxq --no-verify-jwt`
4. Smoke: `bash scripts/insurance-recon-edge-smoke.sh` with `DOT_INGEST_SECRET` + `SUPABASE_URL` from `.env.local`

**Platform tasks (Wave W3 — Dot automation gate):**

1. Implement OAuth gateway (or Action-compatible auth) that accepts Dot’s OAuth bearer, checks audience/scopes, then calls ingest with server-side `DOT_INGEST_SECRET`.
2. Register Action on Dot project: operation schemas match §4.1–4.2; auth type **OAuth** per [OpenAI plugin auth](https://developers.openai.com/plugins/build/auth).
3. Enable §3.2 automation only after Dot can call the Action end-to-end (201/409) **without** anyone pasting secrets in Dot or chat.
4. Document token endpoint, scopes, and rotation runbook in this file (§5.1).

### 5.1 W3 target architecture (draft)

```text
Dot (Gmail) → parse row → ChatGPT Action call (OAuth access token)
    → Techwheels insurance-recon-dot-gateway (edge or internal API)
        → validate OAuth (issuer, aud, exp, scope: insurance_recon:ingest)
        → POST insurance-recon-ingest?route=event with DOT_INGEST_SECRET (server only)
    → 201 / 409 to Dot
```

**W3 gateway (live on prod):**

| Function | URL |
|----------|-----|
| Health | `GET .../insurance-recon-dot-gateway?route=health` |
| Token | `POST .../insurance-recon-dot-oauth` (`grant_type=client_credentials`) |
| Ingest | `POST .../insurance-recon-dot-gateway?route=event` (Bearer **OAuth access token**, not ingest secret) |

OpenAPI for Dot / ChatGPT Action: `BODYSHOP-INS-RECON-001_dot_action.openapi.yaml`  
Connectivity smoke: `bash scripts/insurance-recon-dot-connectivity.sh` (reads `.env.local`).

### 5.2 Dot connection — MCP plugin (operator)

**Follow:** `BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md`

**Tell Dot (no credentials):**

- Plugin name: **Techwheels Insurance Recon**
- MCP URL: `https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp`
- Tools: `dotIngestHealth`, `dotIngestEvent`

Platform smoke: `bash scripts/insurance-recon-mcp-smoke.sh`

### 5.3 Historical Gmail received replay (DBL-0175 / DBL-0176)

Population since **2026-03-01** operational events. Monitor with **`dotGetEmailReceivedProgress`** and **`dotIngestHealth`** (`email_received_monitoring` / `email_received_progress`).

For each existing row, call **`dotIngestEvent`** with the **same** `source_event_id` (duplicate path enriches metadata only):

| Situation | Payload |
|-----------|---------|
| Missing / unknown | `source_email_received_at` (ISO+offset from Gmail `internalDate`), `email_received_correction_evidence_ref` (Gmail message id / link) |
| `date_only` → instant | Same; must not change financial fields |
| Wrong `instant` | `email_received_correction_verified: true` + evidence ref |

**RJ60CJ1045 first case:** `source_event_id` `19f22999350e822b:19f22999350e822b:do-row-1`, event id **1707**, repair card **449**. Use Gmail message **`19f22999350e822b`** — **not** the DO letter date in the mail body. After replay: `dotVerifyEventReadback`; confirm `financial_unchanged`, single event row, auto-apply timestamps unchanged.

Never send fabricated timestamps. Never omit financial-field parity on duplicate ingest (omit financial keys if unchanged in DB).

### 5.4 Payment reference / UTR enrichment (DBL-0177)

For **REF_MISSING** (MAIN posted, mailbox missing `utr` column), replay the **same** `source_event_id` with the reference copied from the original Gmail body (do not invent):

| Field | Rule |
|-------|------|
| `utr` | Primary bank UTR / NEFT reference when present in mail |
| `payment_notes` | May carry reference text; server extracts conservative `UTR`/`NEFT`/`Reference` patterns |
| Payload keys | `payment_utr`, `bank_utr`, `neft_reference` accepted on duplicate ingest |

Duplicate ingest enriches **`utr` only when the column is null** and evidence is in the payload; financial amounts unchanged. After replay: `dotVerifyEventReadback`, then `dotGetClaimReconState` — `REF_MISSING` should clear only when mail evidence supports the reference.

**Insurer display names:** Dot must send raw insurer strings; Techwheels canonicalizes via `insurance_recon_build_match_key` (`match_key_canonical_ingest` **true**). Avoid alternate prefixes for the same claim (e.g. `Digit Insurance` vs `Go Digit`, Zurich Kotak variants).

---

## 6) Verification Dot ↔ Techwheels

1. Send test payload with fake `source_event_id` → 201.  
2. Repeat → 409.  
3. Recovery audit shows new row within debounce window (≤15 min).  
4. Batch control row → `excluded_from_post` true → no post suggestion.  
5. Dot summary after 5 real mails matches row count in `insurance_recon_events` for that day.

---

## 7) Revision history

| Date | Change |
|------|--------|
| 2026-12-02 | Initial Dot realtime spec (BODYSHOP-INS-RECON-001) |
| 2026-12-02 | Auth: server-side secret only; Dot via OAuth Action (W3); rotated exposed ingest secret |
| 2026-12-02 | W3 `insurance-recon-dot-oauth` + `insurance-recon-dot-gateway` deployed; connectivity smoke PASS |