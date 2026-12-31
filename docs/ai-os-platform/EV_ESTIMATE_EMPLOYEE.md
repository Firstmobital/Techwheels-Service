# AI employee: EV Estimate (DBL-0329)

Drafts the accident repair estimate of an EV car at Repair Tracker step 2. A person approves it. The shared part (tasks,
photos, saving, approval, PDF) is `BODYSHOP_AI_ESTIMATE.md` (DBL-0328). This is only the EV side.

**Status (28 Dec 2026): on `main`, DBL-0329 installed in production, PAUSED.**

## What it can do

| Tool | Reads | Does |
|---|---|---|
| shared tools | the car of its task | see photos and video, save one draft, or ask staff |
| `find_ev_parts` | our database | part number, name, HSN, price before GST, parts billed together |
| `read_ev_labour` | Tata EV workshop DMS | job codes, hours, paint amounts, labour rate per hour |

It gets no browser tools and only the right to read. The DMS steps are fixed code (`agent-server/src/tools/evEstimate.js`):
sign in, Site Map > Rate List, Site Map > Products (All Job Codes), search, sign out. It never opens a service request or a
job card. It types only in the Job Codes search form; outside search mode those fields are read-only in the DMS.

## Where the numbers come from

1. **Model**: the car's own job cards; else the one model that all cars with the same first 9 chassis signs belong to. Not clear: it asks staff.
2. **Part price**: last price billed on a job card (`JC-`), any model. Counter sales are never used: they are discounted.
3. No bill: the Tata list price on our newest warranty claim for that part.
4. Neither: the price stays empty and a person fills it. The EV DMS has no parts price list for this login.
5. **HSN**: from our warranty claims (about 1,200 parts); else empty.
6. **Labour**: `Billing Hrs` x rate of the Jaipur rate list. For paint and fixed-price jobs `Billing Hrs` is the rupee amount.
7. **Paint**: PS solid, PM metallic, PP pearl, only city class A. The employee is never asked for the type and does not
   judge it from photos (DBL-0335): `read_ev_labour` opens the chassis in the DMS (Vehicles, `Chassis Color`; else RTO data) and `bodyshop_ai_ev_paint` gives
   the type: first what people approved for this body colour, then the list `bodyshop_ai_ev_paint_types`, else metallic. Not confirmed = marked "please check"
   on the line. The DMS itself does not say solid / metallic / pearl, and past job cards hold one settled amount (980016), so approvals are the teacher.

**Labour without an exact job code (owner's rule, DBL-0333):** the closest similar job on the same model; dent repair is 1.5 hours a
panel. The rate source then starts with "Nearby rate, please check:" and the approver sees it on the line. Nothing similar (cutting and
welding), or the DMS could not be read: the rate stays empty. Never used for parts or paint.

## Tested on old EV cars (28 Dec 2026, read only)

- 59 EV accident job cards billed in December, using only bills from before each one: a price was known for 83% of the part
  lines and 76% of the part value (lines of Rs. 200 and more). Of all lines whose part had been billed before, the price was right within 1% on
  525 of 527 lines.
- By model, share of the value with a price: Nexon EV 3.0 98%, Tiago EV 88%, Harrier EV 80%, Curvv EV 74%, Punch EV 71%,
  **Sierra EV 19%** (new model, few bills yet: a person must fill most prices).
- A finished Tiago EV estimate: the same part numbers, prices, hours and paint amounts came back.
- A finished Nexon EV 3.0 job (7 parts, October), using only earlier bills: all 7 part numbers came 1st or 2nd in a name search;
  parts total Rs. 37,861.86 against Rs. 38,072.88 billed (one lamp had gone up by Rs. 211.02).
- `read_ev_labour` ran on the live DMS for Tiago EV and Nexon EV 3.0: 40 to 65 seconds, signed out each time.
- **First real car (28 Dec 2026, Nexon EV 3.0):** the task came by itself, the draft was saved in under 3 minutes, all 18 part prices
  matched our bills. It missed six labour codes (4.15 h) because it searched "headlamp" and "left"; the search now drops the side and
  knows these spellings. Photos from receiving could not be opened: they are moved to Google Drive after upload.

## Good to know

- The DMS login is shared with "EV Accident Job Card". Only one can sign in at a time (credential lease); this one gives it
  back about a minute after it finishes. If the login is busy, labour rates stay empty and the note says so.
- Tata's lists have spelling differences (BUMBER, QTR / QUARTER). The search allows for these.
- If Tata changes a list, the tool stops with "looks different" instead of giving wrong numbers.

## Go live (each step needs the owner's go-ahead)

1. Done 28 Dec 2026: merge; apply DBL-0329 and run its checks.
2. Rebuild the agent host.
3. AI OS -> Browser & Credentials: allow `tata-ev-dms-workshop` also for "EV Estimate".
4. Un-pause the employee. **This is the real switch-on:** if `bodyshop_ai_estimate_settings.enabled` is already true, every EV car
   waiting at step 2 gets a task within 5 minutes. So do steps 1 to 3 first, and set `branches` to one branch before it.
   Check the first drafts line by line.

Off switch: pause the employee.

## Tests

`cd agent-server && node --test test/evEstimate.test.js` and `bash supabase/tests/ev_estimate/run_local.sh` (local Postgres only).
