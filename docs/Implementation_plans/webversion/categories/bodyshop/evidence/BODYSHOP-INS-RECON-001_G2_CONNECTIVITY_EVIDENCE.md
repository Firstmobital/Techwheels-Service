# BODYSHOP-INS-RECON-001 — G2 connectivity evidence

## ChatGPT MCP plugin (verified 2026-12-02)

| Check | Result |
|-------|--------|
| Plugin | **Techwheels Insurance Recon** — App ID `asdk_app_6b0ff63f13d08191ba0393bb0fc207c3` |
| Tool | `dotIngestHealth` (read) |
| Response | `production_ingest_configured: true` |

```json
{"status":"ok","service":"techwheels-insurance-recon-mcp","production_ingest_configured":true,"operations":["dotIngestHealth","dotIngestEvent"]}
```

**Meaning:** OAuth + MCP path from ChatGPT to Supabase ingest stack is live. This is **not** the same as Dot mailbox automation having run `dotIngestHealth` in the Dot chat context (Filter Insurance Emails).

## Dot-specific execution (pending)

| Check | Status |
|-------|--------|
| Dot @Techwheels Insurance Recon → `dotIngestHealth` in Dot project | Pending operator |
| Dot §3.2 / `dotIngestEvent` on new mail | Blocked until operator approves (no November backfill) |

---

*Log updates in plan activity tracker Task 1.5.2f vs 1.5.2e.*