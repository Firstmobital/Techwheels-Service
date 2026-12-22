# W3c OAuth reliability — root cause and DBL-0250 resolution

**Date:** 2026-12-21 (IST)  
**Status:** Repository fix **DBL-0250** + edge `dotReconOAuth.ts` · **W3c resolved:** **No** until **2026-12-24 15:40 IST** observation window completes.

---

## 1. Symptom

- Dot / MCP reports **401 UNAUTHORIZED** on `dotIngestEvent` while ingest health often showed **`refresh_current`**.
- Audit shows recurring **pairs**: `token_refreshed` immediately followed by **`refresh_failed` / `invalid_grant` / `reason: revoked`** (~same second).
- Gmail remains readable in Dot; failures are on **Techwheels bearer → MCP**, not Gmail API.

---

## 2. Root cause (confirmed, production evidence)

### RC-A — Multiple live refresh-token **families** (PRIMARY, server)

**Evidence (pre-DBL-0250):** `mcp_oauth_unrevoked_refresh_count: **5**` for client `techwheels-dot-ingest`, with independent heads:

| Head issued (IST) | id (prefix) | Cause |
|-------------------|-------------|--------|
| 2026-12-04 | `800d4bb4` | Phase B start — never revoked on later reconnects |
| 2026-12-14 11:10 | `dad46c68` | Post–parallel-refresh burst |
| 2026-12-14 17:29 | `39e180e8` | Stall window last refresh |
| 2026-12-19 15:29 | `2d7439f2` | Last refresh before Dec 19 outage |
| 2026-12-21 15:24 | `8729c87d` | Post-reconnect chain head |

**Defect:** `insurance_recon_oauth_insert_refresh_token` **inserted** a new row on each `authorization_code` exchange but **did not revoke** prior unrevoked rows. Each manual reconnect left **another valid refresh family** on the server.

**Impact:** ChatGPT Dot can hold **stale refresh tokens** from earlier reconnects. Parallel refresh timers hit **different families** or **already-rotated** hashes → spurious `revoked` / lost race → connector keeps an **expired access JWT** → MCP **401** while audit still shows successful refreshes on the **winning** family.

### RC-B — Strict rotation **without grace** (PRIMARY, server + platform concurrency)

**Evidence:** 2026-12-21 **15:24:32 IST** window: `token_refreshed` + `refresh_failed: revoked` within **1s** (same pattern as **14 Dec 11:10** burst documented in Phase B evidence).

**Defect:** `insurance_recon_oauth_rotate_refresh_token` revoked the old hash on first success; concurrent second request with the **same** pre-rotation refresh received `reason: revoked` with **no** idempotent re-issue.

**Impact:** Platform-typical **parallel refresh** (schedule + background) produces **benign** `refresh_failed` rows; losing client may not persist the winning `refresh_token` → **Dot UNAUTHORIZED**.

### RC-C — Health RPC **false negative** (monitoring)

**Defect:** `get_insurance_recon_ingest_health` set `refresh_current` when **any** recent `token_refreshed` existed, **ignoring** `unrevoked_refresh_count > 1`.

**Impact:** Operators treated **server audit success** as Dot continuity while connector still held bad credentials.

### RC-D — Dec 19 ingest stop (contributing)

**Evidence:** Last `token_refreshed` **15:29:30 IST**; `refresh_failed` **`server_error`** (empty meta) **15:45:11**; no refresh attempts until manual reconnect **21 Dec**. Not a Gmail failure — **OAuth refresh chain / connector** stopped advancing.

Likely exacerbated by RC-A + RC-B (stale family + failed parallel refresh), not a separate DB bug.

---

## 3. Platform vs repository ownership

| Item | Owner |
|------|--------|
| Parallel OAuth refresh from Dot / ChatGPT | **Platform** (expected); server must tolerate |
| Multiple stale refresh tokens after reconnect | **Repository** (fixed DBL-0250) |
| Rotation race `revoked` without grace | **Repository** (fixed DBL-0250) |
| Health `refresh_current` with 5 active rows | **Repository** (fixed DBL-0250) |
| Dot schedule stop Dec 14–19 with stale access | **Connector / operator schedule** — monitor via W3c B4 |

No evidence that `DOT_OAUTH_JWT_SIGNING_SECRET` rotation or MCP metadata caused the Dec 19–21 outages.

---

## 4. Permanent corrections (DBL-0250)

1. **`insurance_recon_oauth_revoke_other_refresh_tokens`** — on new auth-code insert, revoke all other unrevoked rows for the client (single family).
2. **Rotation grace (120s)** — table `insurance_recon_oauth_refresh_rotation_grace` + rotate RPC returns `grace_reuse` + same `refresh_token` for concurrent same-hash refresh.
3. **Per-client advisory lock** on rotate — serialize refresh transactions.
4. **Health** — `multiple_active_sessions` when `unrevoked_refresh_count > 1`; ingest execution treats as interrupted.
5. **Production cleanup** — revoke orphan heads, keep newest active row (migration one-shot).
6. **Edge** — pass `p_new_token_plaintext` to rotate RPC; honor `grace_reuse` response (**deploy `insurance-recon-dot-oauth`** required for grace plaintext).

---

## 5. W3c 72h verification (restarted)

| Field | Value |
|-------|--------|
| **Start (IST)** | **2026-12-21 15:40:00** (post-DBL-0250 apply + orphan revoke) |
| **End (IST)** | **2026-12-24 15:40:00** |
| **Monitor** | `node scripts/w3c-phase-b-monitor.mjs` |
| **Pass criteria** | B1 ≥3 auto `token_refreshed` / 24h; **unrevoked count = 1**; no `fail_after_last_refresh`; operational ingest without manual reconnect |

---

## 6. Operator actions

1. **Deploy edge functions** (`insurance-recon-dot-oauth`, `insurance-recon-mcp` shared bundle) after DBL-0250.
2. **One reconnect** after deploy recommended so Dot drops stale families (server already revoked orphans).
3. Do **not** treat `refresh_current` alone as closure — require **72h** monitor + `unrevoked_refresh_count: 1`.