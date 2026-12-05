# Full row-level backup — deferred

**Recorded:** 2026-12-05  
**Authority:** Management instruction (Stage 3 final readiness)

| Item | Status |
|------|--------|
| Full `npm run db:backup:full` | **DEFERRED** — in-progress run **stopped** safely (no partial commit to git) |
| Schema metadata backup | **Retained** — `supabase/backups/full_metadata.sql` (~3.1 MB, Stage 1 window) |
| Blocker for dry-run / read-only validation / dashboard | **No** |
| Blocker for Stage 3 **live** `dry_run: false` | **Yes** — require full dump + manifest **or** renewed management waiver before live apply |

When resumed: `npm run db:backup:full` → verify `supabase/evidence/authoritative_dump_manifest.json` sha256.