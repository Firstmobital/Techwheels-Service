# AI employee: PV Accident Job Card (DBL-0324)

The PV twin of `EV_ACCIDENT_JOB_CARD.md`: same trigger, safety, WAITING/HOLD re-checks and off switch. Only the differences are here.

| | EV | PV |
|---|---|---|
| Cars | EV | everything else (model not EV and `all_service_data.powertrain_type` not EV) |
| DMS site | `evcarsdms.inservices.tatamotors.com` | `carsdms.inservices.tatamotors.com` |
| Saved login | `tata-ev-dms-workshop` | `tata-pv-dms-workshop` |
| Job card number | `JC-MbtPlt-JP2-...` | `JC-MbtPlt-JP1-...` |
| Labour / parts list, only if empty | 500A840 Oct-18 / TPEM | `Jaipur-MbtPlt-3000840 Oct-18 Rate List` / `SPARES PRICE LIST FOR PCBU` |
| First look | at once | at once (`first_check_minutes` = 0, DBL-0401; 30 until 2 Jan 2027) |
| New SR allowed | at once | 60 minutes after the entry (`new_sr_after_minutes`) |
| Settings, activity | `ev_job_card` | `pv_job_card` |

No gate SR at the first look: it looks again after about 30 minutes and at 60 minutes, when it may make the SR.

Why a new SR waits: all 15 PV accident SRs of 22-28 Dec 2026 were made by the gate system ("Gate In SR"), up to 47 minutes after the
Reception entry. The employee continues that SR; it makes one only when the gate has not.

Also stops for a person (HOLD): the gate SR has another KM than Reception, the accident SR is already Closed (the car may have come
again), or an older accident SR with a job card is still open.

An open non-Accident SR with no job card (including an old Running Repairs row) is fixed in DMS by the employee: open that SR,
change Service Type to Accident with the pick list, save, then open the job card. Retries blocked only by "Don't retry" or the 3-try cap (admin can force).

Dates (DBL-0325), only if empty and only on a job card it opened itself: gate-in time = current time, tried before New Job Card; delivery
date (Initial Delivery Estimate) = created + 10 days. If DMS refuses, the job card number is still saved.

Proven 28 Dec 2026: 26BH4709B, JC-MbtPlt-JP1-2627-011701, on the gate SR in 1.5 minutes (before the date rule). Not seen yet: a new SR
made by the employee, and the two dates.

Sign-in and sign-out are done by the system: `DMS_SESSION.md`. One DMS login allows one session. If a person uses the same login at that moment, the task reports WAITING and tries again later.

## Gate In (DBL-0382)

The PV DMS makes no job card while Gate In Date/Time on the SR is empty: "Please enter the Gate In Date Time against SR in SB+ app"
(SBL-EXL-00151). Seen 31 Dec 2026 on SR-MbtPlt/JP1-2627-013222. For `tata-pv-dms-workshop` the field is read-only on the SR, and no
other screen this login shows can enter it (checked view-only the same day). SB+ fills it. So with Gate In empty the employee does not
click New Job Card: it reports "gate-in missing", the pending list says what to do, and the same SR is checked again by itself after
30 minutes, then every hour (09:30-19:00, 5 days). The EV DMS made job cards without Gate In.

## When a car is stuck (EV and PV, DBL-0326)

- Reception (web and app) shows "Job card pending": the car, the problem, what to do and the next automatic check.
- The service advisor and the people in `access.job_card_alerts.user_ids` get one staff app alert per kind of problem, then one summary each morning at 10:07 until the job card number is on Reception. "No gate SR yet" and a DMS session clash give no immediate alert.
- "Fixed, check now", "Resume automatic retry" and "Force AI try" start the employee at once, also after New SR or New Job Card was clicked (DBL-0390): the run looks in the DMS first and goes on from what is there.
- If the DMS refuses New Job Card (its error alert, for example an active SR on the same chassis), the click is cleared by itself, the list shows the DMS message, and the car is tried again after 30, 60, 120 and then every 180 minutes, for 5 days.
- Cars leave the list when the number is saved, the entry is no longer Accident, or after 15 days.

## Go live, in this order

1. Done 28 Dec 2026: DBL-0324 applied (installed OFF).
2. Done 28 Dec 2026: login saved. To change it: AI OS -> Browser & Credentials: name `tata-pv-dms-workshop`, site `carsdms.inservices.tatamotors.com`,
   employee "PV Accident Job Card". Never put the password in the repository.
3. Done 28 Dec 2026: read-only sign-in and search test on the live DMS.
4. Done 28 Dec 2026 (entries from 28 Dec on). To switch on again, then watch the first real car in AI OS -> Browser:

```sql
UPDATE public.ai_control_agent_registry
   SET access = jsonb_set(jsonb_set(access, '{pv_job_card,enabled}', 'true'), '{pv_job_card,since}', to_jsonb(now()))
 WHERE id = 'e7a0c0de-0322-4000-a000-000000000001';
```
