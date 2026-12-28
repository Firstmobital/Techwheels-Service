# AI employee: PV Ready For QC (DBL-0327)

When the parts manager ticks "Parts Entry Complete?" on an accident job card in the Tata PV workshop DMS, this employee sets its Sub Status
from Open to Ready For QC.

- Signal: the DMS tick only. "Parts entry done" in the Techwheels app is not used (owner, 28 Dec 2026).
- Looks once an hour, 10:20 to 18:20 India time. DMS sends no event and its open job card report is not imported regularly.
- Cars: active Repair Tracker cars with a JP1 job card, branch Sitapura. At most 3 per run; more start a next run at once.
- Changes nothing else. The browser rules refuse another Sub Status value, the Status field and the tick boxes.
- Sub Status already something else: left as it is. DMS error: service advisor alerted once, tried 3 times in all.
- Login refused, OTP, unclear screen or 3 failed runs in a row: switches itself off and alerts.
- Shares the login of "PV Accident Job Card"; only one of them can be signed in. "Session Warning": tried again in the next hourly run.

## Go live, in this order

1. Not done: read-only look at the DMS job card search. Step 2 of the instructions (search by Parts Entry Complete) and the field names
   in the browser rules are from a screenshot and must be checked on the live screen first.
2. Not done: apply the migration (installs it OFF).
3. Not done: test one car whose parts entry is complete: `SELECT public.ai_os_pv_ready_qc_queue(<repair card id>);`
4. Switch on:

```sql
UPDATE public.ai_control_agent_registry SET access = jsonb_set(access, '{pv_ready_qc,enabled}', 'true')
 WHERE id = 'e7a0c0de-0327-4000-a000-000000000001';
```

Off switch: set `enabled` to `false`, or pause the employee.
