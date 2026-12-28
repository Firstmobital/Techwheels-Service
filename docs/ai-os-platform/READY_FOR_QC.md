# Sub Status "Ready For QC" in DMS, EV and PV (DBL-0327)

When the parts manager ticks "Parts Entry Complete?" on an accident job card in DMS, its Sub Status is set from Open to Ready For QC.

- No new AI employee (owner, 28 Dec 2026): "EV / PV Accident Job Card" get one small extra task with their own login.
- Signal: the DMS tick only. "Parts entry done" in the Techwheels app is not used.
- Looks once an hour, 10:20 to 18:20 India time. DMS sends no event and its open job card report is not imported regularly.
- Cars: active Repair Tracker cars, branch Sitapura, JP1 (PV) and JP2 (EV). At most 2 per run; more start a next run at once.
- Browser rules: Sub Status takes only "Ready For QC"; other job card fields and boxes are refused. Status and the Parts Entry box are
  protected by the instructions only, because the search needs them.
- Sub Status already something else: left as it is. DMS error: service advisor alerted once, tried 3 times in all.
- Login refused, OTP, unclear screen or 3 failed runs in a row: this check switches itself off and alerts. Opening job cards goes on.

Seen on the live DMS (read only, 28 Dec 2026): Site Map > Job Cards. PV searches Parts Entry Complete in the list's query row; EV only in the
"Job Card Details" form. The list has no Sub Status column, so each job card is opened from its SR. Proven on PV by a
one-off owner request (28 Dec 2026, JC 011226, Open -> Ready For QC, re-read after saving). On EV the field was read (JC 010119, already Ready For QC), not changed.

## Go live, in this order

1. Not done: apply the migration (installs it OFF).
2. Not done: test one PV and one EV car: `SELECT public.ai_os_ready_qc_queue('PV', <repair card id>);`
3. Switch on (EV = `...0310...`, PV = `...0322...`):

```sql
UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{ready_qc,enabled}', 'true')
 WHERE id IN ('e7a0c0de-0310-4000-a000-000000000001', 'e7a0c0de-0322-4000-a000-000000000001');
```

Off switch: set `enabled` to `false`.
