# Bodyshop AI estimate: shared flow for the EV and PV estimate employees

Status: **proposal, nothing is built** (28 Dec 2026).
Screens: `mockups/bodyshop-ai-estimate.html` / `.png` (sample data). Today's screen: `mobile/src/app/bodyshop-estimate/[id].tsx`.

## What the owner asked for

1. When a car's photos and video are there, a task is created by itself for the right employee (EV or PV).
2. The employee makes the quotation. The owner approves it, or first adds a missing line.
3. After approval the estimate PDF is made in the format of the owner's sample, attached as the estimate file, and the estimate amount is filled.
4. The repair card then moves to the next step by itself.
5. Staff can still enter their own quotation (amount + file) without AI.

## Flow

| State | Set by | What happens |
|---|---|---|
| `collecting` | app | Photos and video are being taken |
| `queued` | database | Car is at step 2, has 10 photos and one video with sound, and has no estimate yet: one task, EV or PV |
| `working` | employee | Reads photos, video stills and the written-down voice; finds parts, labour and rates |
| `needs_staff` | employee | Unclear photo, no sound, car details do not match. The reason is shown on the phone (screen 8) |
| `draft` | employee | Lines saved, owner / approver gets an alert (screen 5) |
| `approved` | person | Lines are frozen as a version; PDF is made |
| `done` | server | PDF attached, amount filled, step moved |
| `own` | person | Staff chose their own quotation; an open AI task is cancelled |

Step 1 receive photos (`bodyshop_intake_vehicle_photos`) count towards the 10. There is no video there today, so a video is always needed.

## Shared contract (one design for both employees)

- **One draft per car**, with versions: status, repair card, employee, task, lines, totals, reason, who approved and when.
- **A line**: section (`visible` / `possible`), part number, description, HSN, action (`replace` / `repair` / `remove_refit` / `paint` / `consumable`), quantity, labour code, hours, rate before GST, GST %, amount, rate source, evidence (photo number or video time), who added it (`ai` / person).
- **Employee tools**: see the car's pictures and voice text; save the draft; report `needs_staff`. No tool that approves, attaches a file, fills the amount or moves a step. The approval function does that on the server.
- **PDF**: one server-side template for EV and PV. Totals are calculated by the server from the approved lines, never by the model.
- Reuse: the EV / PV rule, queue and blocked-list pattern of the job card employees (DBL-0310, 0324, 0326), pictures as in `agent-server/src/tools/tmiRead.js`, voice text as in `driver-voice-transcribe`. Start from events, timers as backup (DBL-0321).

## Rules

1. **Do not write `estimated_amount` before approval.** On a cash car the first amount queues the customer's WhatsApp.
2. Never guess a rate or part number. No rate: leave it empty; the line must be filled before approval.
3. Cover all visible damage with all its labour, and parts that may be hurt behind it. The second kind goes in a separate section, "confirm on dismantling", outside the main total. Nothing without a link to the hit; nothing charged twice.
4. The step needs amount **and** file (DBL-0216). Insurance and FOC: move after approval. Cash: move only after the customer's OK is recorded.
5. The move goes through the normal step function. If it refuses, the car stays and the reason is shown.
6. Approving twice, or a repeated task, must not make a second file, WhatsApp or step move.
7. A change after approval makes a new version and needs a new approval.

## What the two estimate sessions found (as reported there, not re-tested)

- **PV:** jobs and parts cannot be added to an accident job card until the Tata Estimate Portal returns the estimate (SBL-EXL-00151). The CRM Quotes screen takes parts only.
- **EV:** labour lines can be saved on the job card, but the login used has no button to add parts. With INSURANCE at 0% customer share, the DMS print shows Rs. 0.
- So the PDF is **our own**, in the owner's sample format. It must not wait for DMS. Writing to DMS is a later, separate phase.

## Who builds what (proposed)

| Part | Where |
|---|---|
| App screens, table, queue, approval, PDF, auto-move | Session "Mobile app estimate screen UI" |
| EV employee: rates, part lookup, instructions, tests | Session "EV car estimate creation" |
| PV employee: the same for PV | Session "PV car estimate creation" |

## Order

1. Agree this contract and the rate source for EV and PV.
2. Test each employee on old cars with known estimates. No live writes.
3. Build the shared part, switched off.
4. One branch, every quotation approved by a person.
5. Switch on for the rest once drafts are close to the approved ones.

## Open questions for the owner

1. Who may approve: only the owner, or also a manager up to a limit?
2. May the "confirm on dismantling" section print on the PDF, outside the total?
3. Limit for the first phase: up to Rs. 50,000, or every car?
