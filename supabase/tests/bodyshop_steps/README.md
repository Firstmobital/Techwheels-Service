# Bodyshop steps v1 — local tests

Tests for `20261219100000_bodyshop_steps_v1_schema.sql`,
`20261219110000_bodyshop_steps_v1_close_stale_cards.sql`, `20261219120000_bodyshop_steps_v1_manager_control.sql`, `20261219130000_bodyshop_steps_v1_floor_app.sql`, `20261219140000_bodyshop_steps_v1_automation.sql` and `20261219150000_bodyshop_steps_v1_reinspection_email.sql` on a **throwaway local Postgres**.
Never run these files against production.

| File | What it is |
|---|---|
| `00_stub_schema.sql` | Card, history, hold, photo, parts and settlement tables copied from `supabase/backups/full_metadata.sql`, plus minimal stand-ins for `auth.uid()`, `is_admin()`, `has_module_*()`, employee roles and the existing hold-event trigger. Simple card RLS (branch `JP1` only) to test that the RPCs respect card visibility. |
| `05_seed_legacy.sql` | Six cards as production looks before the migration (to test the backfill and the stale-card closure). |
| `10_steps.test.sql` | 233 checks, rolled back at the end. Covers acceptance checks 1–5 and 9, backfill, stale closure, permissions, settings log, payment-type sync, gates in rollout and enforced mode, floor app, and automation (customer messages, overdue alerts, morning summary, recipients, push, sender claim/retry, approval-copy reading, mailbox DO), invoice copy and the re-inspection email to the surveyor. |
| `run_local.sh` | Creates database `bodyshop_steps_test`, loads stub + seed, runs the six migrations, re-runs the first one (must be safe), then the tests. |

```bash
PGHOST=localhost PGPORT=5432 PGUSER=postgres npm run test:bodyshop-steps:sql
```

The TypeScript side has the same cases without a database:

```bash
npm run test:bodyshop-steps
```
