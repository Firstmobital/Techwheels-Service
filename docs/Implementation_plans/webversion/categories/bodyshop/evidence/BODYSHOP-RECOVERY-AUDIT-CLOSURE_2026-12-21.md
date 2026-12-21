# Bodyshop Recovery — audit closure & corrections (2026-12-21)

Evidence JSON:
- `BODYSHOP-RECOVERY-FINANCIAL-AUDIT-PHASE2_2026-12-21.json`
- `BODYSHOP-RECOVERY-48H-ADVICE-DISPOSITION_2026-12-21.json`

## Completed corrections (production)

| ID | Change | Verification |
|----|--------|--------------|
| **DBL-0246** | Advice ops `evidence_received` ₹ uses advice-only distinct keys | Applied production; 48h advice evidence dropped from inflated ~₹8.5L to **₹1,98,473** (correct denominator) |
| **UI copy** | Applied Auto Ops footnote (no KPI + drill-down double-count) | Repo only until `main` push (Vercel) |
| **Edge (pending deploy)** | `refresh_failed` audit logs RPC error meta | `dotReconOAuth.ts` — deploy `insurance-recon-dot-oauth` when authorized |

## ₹12,08,935 screenshot — verified source

At 48h window **from 2026-12-19 11:10 IST** (pre-DBL-0246):

| Component | ₹ | Source |
|-----------|---|--------|
| Advice Evidence received KPI | **9,06,419.78** | `_bodyshop_applied_auto_ops_lane('advice')` → `evidence_received.amount_inr` |
| Second addend (exact) | **3,02,515.22** | **9,06,419.78 + 3,02,515.22 = 12,08,935.00** |
| Drill-down advice row sum (same window) | **3,01,894.60** | `_bodyshop_applied_auto_ops_details` `evidence_received` / `advice` |

**Conclusion:** ₹12.08L is **not** a single RPC field. It matches **pre-fix KPI headline plus ~₹3.02L** — within **₹621** of **summing the same KPI with advice evidence drill-down row amounts** (double-count pattern). Post-DBL-0246, repeating that error yields ~₹5.0L (₹2.97L KPI + ₹3.02L rows), not ₹12.08L.

## OAuth / ingest — blocker (operator)

- `mcp_oauth_session_state`: **authorization_required**
- Last ingest: **2026-12-19 15:32 IST**
- Last `refresh_failed`: **2026-12-19 15:45** (`server_error`, empty meta — likely stale refresh token after rotation race)
- **Recovery:** Operator Dot MCP **re-authorize** (PKCE + offline). Then confirm `events_last_24h` > 0 and `refresh_current`. Backlog processes via existing cron drain — **no financial backfill** in this change set.

## Realistic outstanding reduction (if fixes applied, no double-count)

| Lever | Upper bound (order of magnitude) | Notes |
|-------|----------------------------------|-------|
| Restore ingest + POST_MISSING identity fixes | **~₹3.4L** mail MAIN on linked cards | Claim intimation vs mail claim |
| POST_MISSING posted gap | **~₹7.9k** | One ICICI multi-key case |
| NO_CARD (503 keys) | **Not additive to ₹97L** | ~₹1.72Cr mail **off AR** until JC link + invoice |
| Unallocated 14 cards | **~₹25L bucket** | Capture DO / confirm payer — not engine posting |
| Excess ~₹27L | **0** outstanding reduction | Over-collection liability; separate from due |