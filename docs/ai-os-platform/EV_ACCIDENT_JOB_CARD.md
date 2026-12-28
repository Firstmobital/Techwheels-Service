# AI employee: EV Accident Job Card (DBL-0310)

Opens the job card in the Tata EV workshop DMS when an accident EV car is entered in Reception. It has no
schedule: a database trigger queues a task, the agent host wakes, does that one car, signs out and sleeps.

## When it starts

Reception entry made after go-live, service type Accident, EV model (model name, or `all_service_data.powertrain_type`;
`portal` says PV for EV cars and is not used), no job card number, branch Sitapura, **KM reading filled**, chassis known
(`all_service_data`, else the car's closed job cards, DBL-0316).
DMS needs the KM; Reception requires it for Accident cars since #140 (web and app). For an older entry the KM can
be saved in the Repair Tracker; that starts the task too.

Not started (the reason is in AI OS activity, `ev_job_card.waiting`): no KM, chassis unknown, Driver Pickup, employee paused.

## What it fills, and what staff must add

- Fills: SR (Accident, chassis, KM, ACR complaint, price lists, SA attended time), job card, delivery date = created + 10 days (DBL-0322).
- Gate In Date/Time was read-only for this login on an SR with a job card; it is tried before the job card is made, else stays empty.
- Without a delivery date the job card printed blank (28 Dec 2026, JC 010815 and 010816); after it was set both printed fine, with gate-in still empty.
- Staff add: jobs, parts, insurer. "Generate Job Card" fails from the server browser (`RunProcess`, SBL-DAT-00323); print from a workshop computer.

## Safety

- "Service Requests:New" and "Job Card:New Job Card" can each be clicked once per Reception entry (transaction ledger).
- It first looks at all SRs of the car. An SR of the last 3 days (gate app) is continued; an older one still open means WAITING,
  because DMS allows no new SR then: a person closes or cancels it.
- The number is saved on Reception only if REG, chassis and format match and Reception still has no number.
- A run that failed before creating anything is retried after 15 minutes, 3 tasks at most. Anything else waits for a person (`ev_job_card.needs_person`).
- Login refused, OTP or Session Warning: it stops.

## Blocked tasks: WAITING and HOLD (standard for every AI employee, DBL-0319)

- WAITING: something others can clear (old SR still open, Session Warning). Nobody has to tell the employee: it checks again
  after 30 min, 1 h, 2 h, then every 3 h, 09:30-19:00 India time, for 5 days, then leaves it for a person.
- HOLD: wrong or unclear data, or a New button was already clicked. A person must look; no automatic retry.
- Between checks nothing runs: the next check is one queued task with `not_before`, and the server sleeps until then.
- Reception entry edited (KM, model, reg. no.): checked at once. Job card number filled: planned check cancelled.
- Another employee uses it by calling `ai_os_wait_next(agent, first_blocked_at, checks_done)` when its task ends blocked, and
  queueing the task again with that `not_before`. Own timing: `access.wait_retry` = `{"after_minutes": [..], "from", "to", "days"}`.

## Go live, in this order

1. Done 25 Dec 2026: DBL-0310 migration applied (installed OFF).
2. Done 25 Dec 2026: login saved. To change it: AI OS -> Browser & Credentials: name `tata-ev-dms-workshop`, site `evcarsdms.inservices.tatamotors.com`,
   employee "EV Accident Job Card". Never put the password in the repository.
3. Deploy the agent host (`deploy/oracle-host/deploy.sh <ref>`). Required: DMS asks two OK/Cancel questions
   after "New Job Card" and the old browser host accepts only the first, so no job card would be made.
4. Done 25 Dec 2026: read-only sign-in and search tests passed on the live DMS (Claude account and browser host work).
5. Switch on:

```sql
UPDATE public.ai_control_agent_registry
   SET access = jsonb_set(jsonb_set(access, '{ev_job_card,enabled}', 'true'), '{ev_job_card,since}', to_jsonb(now()))
 WHERE id = 'e7a0c0de-0310-4000-a000-000000000001';
```

6. Watch the first real car in AI OS -> Browser.

Off switch: set `enabled` to `false`, or pause the employee.
