# Project Handbook Change Log

## 2027-01-02 (Claim form: the forms uploaded in Settings fill by themselves, and Settings can set up new ones)

- What changed: positions for the 16 insurer forms in Settings that printed blank (Future Generali and Generali Central share one). All 23 known forms are now in `claimFormMaps.ts`.
- What changed: Settings, Insurance companies shows for each form "Fills by itself" or "Not ready: prints blank". After an upload the setup screen opens: the AI reads the form and proposes where each detail goes, an admin drags, adds or removes, opens a test print with invented details, and approves. Before approval the form prints blank.
- Rule: an approval belongs to one exact file (SHA-256). A replaced PDF prints blank until it is approved again. An approved setup in Settings wins over the built-in positions for the same file.
- How it works: the browser finds lines, letter boxes and tick boxes (`src/lib/claimForm/scan.ts`, `pdfjs-dist`, loaded only for this screen). Only the text of the blank form goes to the AI (gpt-4o), no customer data. Scanned forms have no text and are set up by hand.
- Fix: a PDF with an old and a new copy of an object (the Go Digit file) gave a filled file that did not open.
- Open: the Go Digit PDF in Settings says it is not an official Go Digit form. It should be replaced.
- Storage: existing column `settings_insurance_companies.claim_form_field_map`, `{version, sha256, status, unit, size, items}`. The old, never used `{fields}` shape is gone.
- Impacted files: `supabase/functions/claim-intimation-form/index.ts` (actions `form_setup_*`), `_shared/claimFormSetup.ts`, `_shared/claimFormMaps.ts`, `_shared/claimIntimationPdf.ts`, `src/components/settings/ClaimFormSetup.tsx`, `src/lib/claimForm/`, `src/pages/SettingsPage.tsx`.
- Status: live since 2027-01-02 (edge function `claim-intimation-form` v9). The AI reading with the real key is not tested yet.
- Data/schema change: No.

## 2027-01-02 (Claim form: SBI General's own form is filled; our own page is never put in front of an insurer's form)

- Why: for SBI General the print began with a page in our own format and the SBI form behind it was blank. Only 6 insurers had positions.
- What changed: SBI General's own form is printed, filled (map in `claimFormMaps.ts`).
- What changed: an insurer without positions, or with a replaced blank form, now gets its own form first and untouched. Our sheet comes last, says "do not sign or send", and has no place to sign. If a blank form cannot be opened, there is an error and not a form of ours.
- Fix: a cause of the accident typed in Hindi came out empty on the form. It is now printed in English (same AI as the voice button); if that fails, the advisor is asked to write it in English. The saved text stays as typed.
- Open: 17 insurers have no positions yet: Chola MS, Future Generali, Generali Central, Go Digit, HDFC ERGO, ICICI Lombard, IFFCO Tokio, Kotak General, Liberty General, National, Oriental, Reliance General, Royal Sundaram, Shriram General, United India, Zuno, Zurich Kotak.
- Status: live since 2027-01-02 (edge function `claim-intimation-form` v8).
- Deploy job: `deploy-edge-functions.yml` has an input `only`. It deploys one function (default `claim-intimation-form`); choose `all` only on purpose, it replaces every listed function.
- Data/schema change: No.

## 2027-01-02 (Bodyshop phone app: papers the customer sent are shown in "Receive the car" and "Other papers")

- Fix: the phone app looked only at the "checked" flag of the card, so a paper sent from the customer app looked as if it was missing. It now shows "Received from the customer. Please check it." with View, Approve and Change, as the web does. A rejected paper shows the reason.
- What changed: every paper that is there can be opened with View. Step 1 also names other papers of step 2 that are already received.
- Fix: a new file over an unchecked one no longer keeps the old Drive link, and takes the paper off the rejected list.
- What changed (owner request, web and phone): Aadhaar front, Aadhaar back and PAN card can be added in step 1 again. They are optional there and do not stop the move to step 2. They stay in step 2 too.
- A received paper still counts as "left" until somebody approves it. That rule is in the database and is unchanged.
- Impacted files: `mobile/src/lib/bodyshopSteps/receivePapers.ts`, `mobile/src/lib/api/bodyshopSteps.ts`, `mobile/src/components/bodyshopTracker/receive/`, `mobile/src/app/bodyshop-receive/[id].tsx`, `receiveCar.ts` and `ReceiveCarForm.tsx` (web).
- Data/schema change: No.

## 2027-01-01 (AI OS agent host: a CLI missed at startup is found again)

- What changed: the agent host looks every 5 minutes for the agent CLIs it did not find at startup. When one answers, the host row is published and that provider's accounts are checked again. CLIs already found are not touched.
- What changed: the log tells "version check timed out" from "binary not found", once per reason.
- Why: after the VM reboot on 2026-12-31 Cursor and Copilot were marked not installed (likely a timeout under boot load), and the Cursor account stayed "failed" for 13 hours.
- Status: not deployed. It works once the agent host image is rebuilt. The `ai-os-runner` bundle is rebuilt only to match the source; it does not use this code.
- Impacted files: `agent-server/src/runtimes/host.js`, `agent-server/src/index.js`, `supabase/functions/ai-os-runner/runtime.bundle.js`.
- Data/schema change: No.

## 2027-01-02 (AI OS: job card numbers are proven in the DMS before they are saved, for every AI provider, DBL-0400)

- Why: on 2 January an AI employee found the right service request of RJ60CB4821, but reported the job card of another, old one that the DMS had selected by itself. The number was saved on Reception and had to be removed.
- The browser tools now also give facts read from the page's own data: the selected service request, whose job card list is shown, type, status, chassis and date of each row, and whether more pages exist. The full page stays available.
- "New" and "New Job Card" are refused while pages of the list are not read, or when the page is at another car, at a request that is not Accident, or at one that already has a job card.
- After a report OPENED or EXISTS the program itself searches the DMS and compares registration, chassis, type, visit and job card. A wrong report goes back to the AI with what the DMS shows; when the same wrong report comes a third time the task fails and nothing is saved. A changed report starts fresh.
- Employees on our own servers are held to this at once. For Cursor and other providers it only watches and logs (`job_card.mismatch`, `job_card.unverified`, `job_card.would_block`) until `ai_os_settings.job_card_proof` is `enforce`, so their work does not change before the check is proven.
- Order: browser host, then runners (each works with the old version of the other), then the check is seen working in the real EV and PV DMS, then DBL-0400.
- DBL-0400 (not applied yet): Reception takes a number only with this proof, and the switch goes to `enforce`. Way back at once: set it to `observe`.
- Simulator: long unsorted lists, an old selected row, wrong kilometres, missing Gate In, another open request, an interruption; each run gives a verdict.
- Impacted files: `browser-host/src/lists.js`, `siebel.js`, `pool.js`, `agent-server/src/pageFacts.js`, `jobCardProof.js`, `harness.js`, `tools/browser.js`, `scripts/aiOs/job-card-benchmark/`.

## 2027-01-01 (A payment confirmed in an insurer's reply is posted on the case, DBL-0399; replies on the outstanding list)

- Owner's decision: when the insurer's reply says it has paid, the payment is posted on that case by itself, within a minute after the mail is read. Without a date in the mail, the date of the mail is used. It can be undone in the Payment Inbox like any other.
- Left for a person, with the reason on the case: sender outside the insurer's own domain, more than what is due, no DO amount, the same UTR or amount already on a file, or one total for several UTRs that does not work out exactly.
- Off switch: `recovery_reply_post` in `insurance_recon_settings`.
- "Insurance Company Outstanding" has a "Mail replies" button and a column with the replies per company.
- Data/schema change: Yes (DBL-0399).

## 2027-01-01 (Replies with UTR and amount go to the Payment Inbox, DBL-0398)

- An insurer's reply with UTR and amount now goes to the Payment Inbox also when the mail has no payment date, the case has no claim number, or the figures stand in the attached file.
- These wait for a person: the 6 am run and "Clear matches" leave them out. A UTR that is already in the inbox is not added again.
- One total beside several UTRs (Bajaj) is never used for each UTR. Only when one UTR is new and the rest is exactly the GST of the payment we know, it goes in as that GST.
- Still left to staff: senders outside the insurer's own mail domain, and UTRs without an amount.
- Data/schema change: Yes (DBL-0398).

## 2026-12-31 (AI OS: no artificial limits for employees on our own AI servers, DBL-0394)

- What changed: for provider "Self-Hosted AI / Ollama" there is no limit on turns, tool calls, task time, answer time, answer length, instructions, knowledge or page text. Context follows the model. A task stops only when cancelled, when it goes round in circles, or for a real fault, and says which.
- Why: owner policy. The server is ours, so a slow and complete run is better than a fast and cut one.
- Same policy in Sales: the policy, the adapter and their test are the same files in TECHWHEELS-WEB. The shared AI gateway there gets a real "no limit" mode (`x-tw-timeout-ms: none`) and passes answers on while they are written.
- Status: the shared gateway and the database change are live since 2026-12-31. The new runners and web pages are not deployed yet, so the old time limits still apply. Order: `docs/ai-os-platform/SELF_HOSTED_AI.md`, "Update both CRMs together". Other providers are unchanged.
- Impacted files: `agent-server/src/selfHostedPolicy.js`, `harness.js`, `adapters/selfHosted.js`, `browser-host/src/snapshot.js`, AI OS forms, `docs/ai-os-platform/SELF_HOSTED_AI.md`.
- Data/schema change: Yes, applied 2026-12-31 (DBL-0394).

## 2026-12-31 (Insurance Company Outstanding: one button mails every overdue case, replies on the case, DBL-0396)

- "Email insurance companies" asks above 30 or above 45 days and sends one separate mail per case to the insurer, surveyor in CC, from bodyshop.techwheels@gmail.com. The mail says the payment has not been received in our bank account; the single-case email uses the same words.
- Limits: 200 mails in 24 hours (setting `recovery_mail_daily_cap`), no second mail for a case within 7 days. Cases without an insurer email are listed and left out.
- Replies are read by the new edge function `bodyshop-recovery-worker`. The first 5 lines show on the case, where staff can answer. A confirmed payment goes to the Payment Inbox as payment advice; its own rules post it.
- Off switches in `insurance_recon_settings`: `recovery_bulk_mail`, `recovery_reply_read`.
- Data/schema change: Yes (DBL-0396).

## 2026-12-31 (Bodyshop: "Receive the car" asks less, claim mail from step 1, DBL-0395)

- Fix: the mobile number shown from the repair card was marked wrong ("10 digits, starting with 6, 7, 8 or 9") until it was typed again. It now counts, and it is saved for the claim form.
- What changed: email is optional. "What is damaged", "Was the car parked" and "Injury or other party" (with the other car, name, mobile and who is hurt) are no longer asked.
- What changed: "Type of loss" is needed and takes several answers: own damage, 3rd party, body injury, property, repair, total loss, theft. The ticks on the insurers' forms follow from it (`loss_types`; `loss_type` and `third_party` are derived in the database).
- What changed: the other papers (Aadhaar, PAN, towing bill, affidavit, firm papers) are asked in step 2 only, web and phone. The PAN number is read there.
- What changed: for a Non-TMI policy the last part has the claim mail to the insurance company (DBL-0302), filled with the answers. New screen in the phone app. At step 1 the mail goes without an estimate. It is not needed to move the car on.
- Limits: on the printed forms the lines for the other party, and the damage box of New India, stay blank for writing by hand.
- Why: owner request.
- Go live order: database, edge functions `claim-intimation-form` and `bodyshop-claim-intimation`, web, phone app. A phone app that is not updated yet keeps working.
- Data/schema change: Yes (DBL-0395).

## 2026-12-31 - Receive the car: licence and PAN card details are read from the photo

- When a licence (front or back) or PAN card is added in Repair Tracker step 1 (web and phone), its details are read and filled in: licence no., valid till, date of birth, RTO, driver's name and address (not when the owner was driving), PAN. "Read" on a saved paper does it again.
- Typed answers are never overwritten: a different value on the photo is shown with "Use this". A licence of someone else than the owner, with "Owner" as driver, gives a warning.
- For a firm the company PAN card is read, not a person's PAN card. Cash and FOC cars have no such fields, so nothing is read.
- New edge function `bodyshop-paper-read` (staff who may work on step 1 of the car; the paper is opened with their own access). The photo goes to OpenAI, as the approval copies already do. Nothing is saved by the function. No database change.
- Go live order: edge function, then web and phone app.

## 2026-12-31 (Bodyshop: "Receive the car" takes all claim details, DBL-0392)

- What changed: step 1 of the Repair Tracker is one form on the web and five short parts in the phone app: car, accident, driver, odometer, finish. It covers what the Claim Intimation page asks, plus the driver, the other party, PAN and occupation. "Fetch details" fills owner, car and policy from the RC service. Every paper has Photo and Upload.
- What changed: answers save by themselves. The database lists what is left; the car moves to step 2 only when nothing is left. Cash and FOC cars skip accident, driver and claim form.
- What changed: the insurer's own claim form is printed from the car, with driver, other party, date of birth, PAN and occupation when they are known.
- What changed: car photos are no longer asked in step 1. Step 2 needs them: photos of the estimate count, and an approved AI estimate is enough. In the phone app they are taken on the estimate screen.
- Why: owner request.
- Limits: the licence details are typed, not read from the photo. City and state come from the pincode only for known areas. Bank details are not asked.
- Live since 2026-12-31: web, database (DBL-0392), edge functions `claim-intimation-form` (version 6) and `bodyshop-tmi-intimation` (version 7). The phone app update is published too (production channel); a phone that has not updated yet cannot fill the new step 1.
- Note: `bodyshop-tmi-intimation` version 7 is the earlier live version (pincode look-up, branch `claude/inspiring-allen-65iecm`, not on `main`) plus the photo change of DBL-0392. Do not deploy this function from `main` before that branch is merged.
- Data/schema change: Yes (DBL-0392).

## 2026-12-31 (Claim Intimation: Tata AIG's own claim form is filled)

- Same as the first 5 insurers: only Tata AIG's own form is printed, filled. Its map is in `claimFormMaps.ts`. The payee name and email are printed; PAN and bank details stay blank.
- Edge function `claim-intimation-form` must be deployed for this. No database change.

## 2026-12-31 (Bodyshop: wrong invoice amounts corrected from DMS, DBL-0391)

- What changed: every repair file was compared with the DMS accident invoice export. Five files had a wrong invoice amount (typed wrong, zero, or the invoice of another car) and now have their DMS invoice.
- Why: owner request.
- What changed: four files with the right amount but a wrong invoice date got the DMS date.
- What changed: the DO of one of them was corrected to what the insurer paid (owner decision).
- Limits: payments were not changed. Invoices of 30 and 31 December are not in the export.
- Data/schema change: Yes (DBL-0391).

## 2026-12-31 (Claim Intimation: the insurer's own claim form is filled, first 5 insurers)

- For ACKO, Bajaj General, Magma, New India and Universal Sompo the PDF is only the insurer's own form with the details printed in their places; our own schedule page is no longer added. Other insurers are unchanged until their form has positions.
- Positions are in `supabase/functions/_shared/claimFormMaps.ts`, one map per exact PDF file (SHA-256). A replaced blank form gets no map and falls back to the old way, so it needs a new map.
- Bank details, PAN, date of birth, purpose of use, details of another driver and all discharge vouchers stay blank.
- Edge function `claim-intimation-form` must be deployed for this. No database change.

## 2026-12-31 (Claim Intimation page: the fields the TMI portal asks for)

- What changed: the web page now asks for policy type (TMI / Non-TMI), city, state and pincode of the accident, type of loss, whether the vehicle was parked, the damaged side, and a clear Yes / No for injury or third party, and a clear Yes / No for police with police station, FIR / GD no. and date. For TMI cars these, the accident time and the policy no. are needed before the PDF is made. The PDF shows the full accident place and the damaged side.
- Why: owner request. The page did not have everything that the TMI portal needs.
- Limits: a draft can be saved incomplete. The page still does not file on the TMI portal. The mobile apps are not changed.
- Impacted files: `src/pages/ClaimIntimationPage.tsx`, `src/lib/claimIntimationTmi.ts`, `src/lib/api/claimIntimationForm.ts`, `supabase/functions/_shared/claimIntimationSchema.ts`, `scripts/claim-intimation-rc.harness.ts`.
- Data/schema change: No. Deploy the edge function `claim-intimation-form` before the web page, else the PDF leaves out the city, state, pincode, damaged side and police details.

## 2026-12-31 (Bodyshop: missing invoices of old repairs filled from DMS, DBL-0387)

- What changed: 389 old repair files got invoice no., date and amount from the DMS accident invoice export. Cancelled invoices and credit notes were left out. The insurance outstanding of these files now has an age in Bodyshop Recovery.
- What changed: for these old files bill minus DO is not shown as customer due, on the server and in the Accounts and Recovery screens.
- Why: owner request.
- Limits: what the customers of the old files paid is not in the app. The screen part needs a deploy.
- Data/schema change: Yes (DBL-0387).

## 2026-12-31 (Payment Inbox: a car with several losses shows all its claims, DBL-0386)

- What changed: when a mail's car has a file but the claim no. is another one, the DO and payment lists show the claim no. on the file and the other files of the car. The DO and payment windows list every claim no. of the car with date, DO, money paid and file.
- What changed: the claim no. of the mail can be saved there as a second claim, or replace a wrong claim no. A second claim can be taken off again. The DO window offers the sum of both DOs. The file lists show claim numbers, and the search finds second claims. The car page shows second claims and other claims of the car.
- Why: owner request.
- Limits: a claim no. belongs to one file only. The screens need a deploy; the database part is live. The TMI portal list counts only after it is uploaded on its import page (the table is empty now).
- Data/schema change: Yes (DBL-0386).

## 2026-12-31 (Payment Inbox: every old repair has a file, DBL-0385)

- What changed: the 55 "old repair" delivery orders got a repair file made from their DMS job, with the policy no. and customer name of the insurance portal list where it has them. 12 more delivery orders without a file were found the same way. 64 payments were posted.
- What changed: one repair with two insurance claims is one file; its DO is the sum of both.
- Why: owner request.
- Limits: 25 delivery orders still have no file, because no DMS job was found for them. 30 of the new files have a DO but no payment mail in the inbox.
- Data/schema change: Yes (DBL-0385).

## 2026-12-31 (Payment Inbox: forwarded mails show their real date and all their claims, DBL-0384)

- What changed: a mail that was forwarded later shows the date of the insurer's own mail. A mail with several delivery orders is read claim by claim; before, it was one row without claim no., car no. and amount. A DO mail without a car no. takes it from another mail of the same claim.
- What changed: 75 old files without a DO amount got the amount paid as DO, and 85 payments were posted on 63 of them.
- Why: owner request.
- Limits: the mail window still says when the mail was received. When no mail names the car, the car no. stays blank. 26 old files keep no DO, because a part of their payment is not in the inbox.
- Data/schema change: Yes (DBL-0384).

## 2026-12-31 (Payment Inbox: files for cars repaired before the app, DBL-0383)

- What changed: 323 repair files were made for old accident jobs from DMS whose insurer payment mails are in the inbox. Payments that show "No file" went from 762 to 158. 341 payments that fit their DO exactly were posted. A repair can now have a second claim no. (Tata AIG and IFFCO pay under another number), which the Payment Inbox reads.
- Why: owner request, fewer open entries in Payment Inbox.
- Limits: a file is made only when claim, car, dates and amount point to one job that has no file; a car with several claims gets one file per job. The files are delivered, no customer message was sent, and the invoice amount is left blank so that no old customer due appears (the DMS bill is in `bodyshop_old_job_files`). 101 of the files have no DO mail, so their payments are not posted. Claims whose mails do not name the car still have no file.
- Data/schema change: Yes (DBL-0383).

## 2026-12-31 (Payment Inbox: more insurer payments find their repair card, DBL-0382)

- What changed: claim no., policy no. or insurer corrected on 132 repair cards, from the TMI portal Claim Status export and the insurers' own payment mails. Universal Sompo payments now match although their mails leave out the `/00001` of the claim no.
- Why: owner request. Blank or mistyped claim numbers kept insurer payments off their files.
- Limits: no car numbers were changed. One wrong DO was removed (card 1253). Two payments were moved at the owner's request: card 1219 to 1610 and card 1253 to 1219. The old values are in `bodyshop_card_claim_corrections`, so the change can be undone. Payment Inbox's 6 am posting can now post payments that match a corrected card.
- Data/schema change: Yes (DBL-0382).

## 2026-12-30 (Payment Inbox: the rest of a payment is filled in on its own file)

- What changed: with "Post the other ₹…", when the insurer still owes money on the payment's own file, the box fills in the rest of the payment and the TDS that is not booked yet. Before, the fields were empty and the box said that the file would get more than its DO.
- Why: found while checking DBL-0344 in the live app.
- Limits: nothing is posted by itself, a reason is still needed. Fully paid files work as before.
- Impacted files: `src/components/accounts/{PaymentInboxTab,PaymentDifference}.tsx`, `src/lib/paymentDifference.ts`, `scripts/payment-difference.harness.ts`.
- Data/schema change: No.

## 2026-12-30 (Payment Inbox: post the difference when the insurer's payment is not the DO amount, DBL-0344)

- What changed: when a payment is more than what the insurer owes, or a part of it is on no file, the Post payment box shows the difference and asks where it goes: this file, one or more other files, or on hold until it is known. When the insurer paid less, the rest can stay due or be written off. Everything is saved together and Undo takes back the whole split. The list shows amounts on hold, amounts on other files, and payments that show as posted while a part is on no file. A file for Excel lists the splits, so that Accounts can enter the same division in Busy.
- Why: owner request.
- Limits: the DO amount and the customer's share never change by themselves. A reason is always needed. Posting more than ₹5,000 of one payment on other files, or on a file of another insurer, needs an admin; `payment_inbox_set_split_limit` changes the amount. TDS stays on the payment's own file. A UTR that is already on the other file is refused.
- The old automatic insurance reconciliation leaves a file with a split payment alone, also if its switch is turned on again.
- Impacted files: `src/components/accounts/{PaymentDifference,PaymentInboxTab}.tsx`, `src/lib/paymentDifference.ts`, `src/lib/api/paymentInbox.ts`, `scripts/payment-difference.harness.ts`.
- Data/schema change: Yes (DBL-0344).

## 2026-12-30 (Old insurance recon posting is off for signed-in people too, DBL-0346)

- What changed: opening a file's payment box, uploading a claim report or saving a receipt no longer books, reverses or rebooks insurer lines, or changes the DO, by itself.
- Why: DBL-0277 had stopped it only for jobs without a login. Owner request.
- Limits: entries already there stay as they are. Payment Inbox works as before, also its own 6 am posting of clear matches.
- Data/schema change: Yes (DBL-0346, function only).

## 2026-12-30 (Payment Inbox: DO mail and PDF next to the DO amount, DBL-0343)

- What changed: under the DO amount, in the Post payment box and in Section A of the Accounts payment box, the insurer's DO mail and its PDF open inside the app. The line says whether the amount in the mail is the same as on the file. When no DO mail is found, the uploaded DO copy can be opened and the mail can be searched and tied to the file.
- Why: owner request, to see whether staff typed the DO right.
- Limits: tying a mail never changes the DO amount. For people without Accounts access, or before the migration is applied, the DO amount shows as before.
- Impacted files: `src/components/accounts/{DoMailLink,InboxMail,InboxParts,PaymentInboxTab}.tsx`, `inboxFormat.ts`, `src/components/BodyshopSettlementPanel.tsx`, `src/lib/api/paymentInbox.ts`. `InboxMail`, `InboxParts` and `inboxFormat` hold code that was moved out of `PaymentInboxTab.tsx` unchanged.
- Data/schema change: Yes (DBL-0343).

## 2026-12-30 (Payment Inbox: TDS printed as a deduction is read, DBL-0345)

- What changed: in Disbursements, TDS that the insurer's advice prints as -96.24 or (276.00) now shows in the post box. Before, it stayed blank and payments were posted without TDS.
- Why: found while checking why the insurer's payment differs from the DO.
- Limits: payments already posted without TDS are not changed.
- Data/schema change: Yes (DBL-0345, function only).

## 2026-12-26 (Step 6 re-inspection: parts entry + labour filled from DMS, DBL-0313)

- What changed: 12 cars stuck on step 6 only because "Parts entry done" and "Final labour amount" were empty, though their re-inspection was recorded and their DMS job card was already closed, got both from DMS and moved on (1 to step 7, 10 to step 8, 1 to step 9).
- Why: owner asked to clear step 6 where the work was already done.
- Data/schema change: Yes (DBL-0313, data only, rollback file provided).

## 2026-12-26 (TMI claim intimation: the AI employee reads the claim form itself, DBL-0312)
- The AI employee sees the claim form (whole and in enlarged strips), the driving licence, the estimate and the car photos as pictures, and reads them in two tasks that know nothing of each other. Only what both readings agree on is used; any difference stops the car for staff. It replaces the OpenAI reader of DBL-0311, which misread handwriting; OpenAI only compares the two English descriptions.
- A pincode that is not on the form is looked up from the place, and a missing driver name is taken from the licence; both are told on the car. HEIC and PDF forms go through Google Drive's JPEG (first page of a PDF).
- Agent server: a tool may return pictures (`images`); they reach the CLI over MCP and are never saved in the transcript.
- Reading tests go the same way with `trial = true` and are never filed.
- Impacted files: `agent-server/src/tools/{tmiRead,enlarge,index}.js`, `agent-server/src/harness.js`, `agent-server/src/runtimes/{toolBridge,mcpStdio}.js`, `agent-server/package.json` (jpeg-js), `supabase/functions/bodyshop-tmi-intimation/`, `supabase/functions/bodyshop-claim-intimation/files.ts` (`driveJpeg`), `supabase/functions/ai-os-runner/runtime.bundle.js` (generated), `scripts/aiOs/bundleRunner.mjs`, step 3 box, tests.
- Data/schema change: Yes (DBL-0312: four columns and new states on `bodyshop_tmi_intimations`, functions). Needs the migration, the edge function and an agent-host deploy together.

## 2026-12-25 (Repair Tracker step 3: the AI employee files TMI claim intimations, DBL-0311)

- What changed: for a car in step 3 with policy type TMI, a policy no., a claim form and no claim no., the claim form is read twice and checked; complete and matching details go to the AI employee "TMI Intimation", which files the claim on the TMI portal and writes the claim no. and time on the car. One car at a time. Unclear, missing or contradicting details, third party loss, theft or total loss: nothing is filed and staff complete the details in the new box under the claim no. Submit is pressed at most once per car; without a visible number the car waits for a person. Off until switched on (`bodyshop_tmi_settings.enabled`).
- The portal's number (HCGTMINCLM…) is a notification number: payment matching treats it as not known yet, and the claim import replaces it with the insurer's claim no.
- Status 25 Dec: migration and edge function are on production, switched off. Reading test on 10 past forms: 0 of 10 could be read completely (vehicle no., date, damaged side, pincode or driver unclear or missing), so staff complete the details.
- Limits: the portal's sign-in captcha is typed by a person; Non-TMI cars keep the mail to the insurer (DBL-0302).
- Why: owner request ("make sure ai employee does create intimation and update the intimation no on that repair card automatically"; details read by AI, no approval per claim).
- Impacted files: `agent-server/src/tools/{tmiClaim,index}.js`, `browser-host/test/tmiClaim.test.js`, `supabase/functions/bodyshop-tmi-intimation/`, `supabase/functions/ai-os-runner/runtime.bundle.js` (generated), `src/pages/bodyshopRepair/{TmiIntimation,CarIntakeForms}.tsx`, `src/lib/api/bodyshopTmiIntimation.ts`, `scripts/bodyshop-tmi-intimation.harness.ts`, DBL-0311 migration, rollback, test 90.
- Data/schema change: Yes (DBL-0311: two new tables, functions, one cron job; no existing data changed). Needs the migration, the edge function, an agent-host deploy and `access.tmi_claims = true` on the AI employee.

## 2026-12-25 (AI OS browser: a resumed run remembers what was approved)

- What changed: after a person approves a browser step, the resumed run describes the element again and compares it with the name in the approval. Before, it knew nothing about the element, so a one-step form fill typed into dropdowns and failed, a changed page was not noticed, and an approved transactional click (Submit, Sales Order, New Payment) was not written to the once-only ledger.
- Why: found while filing a TMIBASL claim intimation.
- Impacted files: `agent-server/src/tools/browser.js`, `agent-server/test/browserTools.test.js`, `supabase/functions/ai-os-runner/runtime.bundle.js` (generated).
- Data/schema change: No. Needs an agent-host deploy.

## 2026-12-25 (AI OS browser: custom dropdowns and radio buttons)

- What changed: AI employees can read and use "Chosen" dropdowns and styled radio buttons and check boxes, where the page hides the real control. A dropdown is listed with its choices (first 40); choosing waits up to 8 seconds for a list that loads late, needs an exact match, and changes nothing if the choice is missing or appears twice. Tick boxes and radio buttons can be part of one form fill, so one approval covers the whole form.
- Why: the TMIBASL claim form (claim intimation) could not be filled.
- Impacted files: `browser-host/src/{pool,snapshot}.js`, `browser-host/test/chosen.test.js`.
- Data/schema change: No. Needs a browser-host deploy, which ends the open AI browser sessions.

## 2026-12-25 (Reception: KM reading required for Accident cars)

- What changed: on Reception (web and staff app), choosing Service Type **Accident** shows a KM Reading field, and the entry cannot be saved without it. For a pickup car it is prefilled from the driver's KM. Old Accident entries saved without KM can still be edited without it. Also fixed: editing any entry on web Reception used to erase its saved KM; it is now kept.
- Why: owner request.
- Impacted files: `src/pages/ReceptionPage.tsx`, `src/lib/receptionKm.ts`, `mobile/src/app/(tabs)/reception.tsx`, `mobile/src/lib/receptionKm.ts` (+ test).
- Data/schema change: No. The rule is in the screens only; the Excel import and older app versions are not blocked.

## 2026-12-25 (Re-inspection: floor incharge name and photos, DBL-0307)

- What changed: on the app re-inspection screen (Floor tracking → Ready for re-inspection), "Done by: Floor Incharge" lists PRATEEK MAMODIA (3rd floor) and RAM PRASAD (2nd floor). After picking the name: Gallery (several photos) and Camera buttons; each photo uploads at once to the car's job card. "Re-inspection done" needs the name and at least 1 photo added under that name, then saves name, date and time and status; the car moves on with the existing "Move to step 7: Make the invoice". Photos of a finished floor-incharge re-inspection cannot be removed. The web re-inspection box shows the photos read-only. Surveyor and Other work as before.
- Why: owner request with approved mockup (`mockups/reinspection-floor-incharge.html`).
- Impacted files: `mobile/src/app/bodyshop-finish/[id].tsx`, `mobile/src/lib/api/bodyshopFinish.ts`, `mobile/src/lib/bodyshopSteps/finishApp.ts` (+ test), `src/pages/bodyshopRepair/ReinspectionPhotos.tsx`, `src/pages/bodyshopRepair/CarIntakeForms.tsx`, DBL-0307 migration, rollback, test 88.
- Data/schema change: Yes (DBL-0307: new table, no existing data changed).

## 2026-12-25 (Floor: Denter helper on 3. Fitting & electrical, DBL-0306)

- What changed: the fitting job has a Helper slot next to the technician. The floor incharge picks a Denter helper on the web floor car page or in the app team screen; the helper shows in the job details, crew count, history and Team load, and works the job in the app (My jobs, Start, Problem, photo + Done). Fitting counts as done when the technician and the helper are both done; a QC fail sent back to fitting reopens both. Dashboard 360 shows the fitting helper. No "add another helper" on fitting, no pay change; cars without a fitting helper behave as before.
- Why: owner request ("add Denter Helper manpower alongside Mechanical Manpower").
- Impacted files: `src/lib/bodyshopFloor/{car,people,team}.ts`, `src/pages/bodyshopFloor/FloorCarPage.tsx`, `src/lib/api/bodyshopDashboard360.ts`, `scripts/bodyshop-floor.harness.ts`, mobile floor team / floor job / My jobs libs and tests, DBL-0306 migrations A and B, rollback, test 87, stub schema.
- Data/schema change: Yes (DBL-0306: 7 new nullable columns, functions extended, two role checks widened; owner approved).

## 2026-12-25 (Staff app: Ready for re-inspection does the re-inspection)

- What changed: the app's "Ready for re-inspection" floor tile now also lists every car at step 6 (re-inspection), waiting cars first. Tapping a car opens the existing re-inspection screen, where the floor incharge records the re-inspection and uses "Move to step 7: Make the invoice". The app's floor car screen shows an "Open re-inspection" button for step 6 cars. Cars that passed QC today still show below as before.
- Why: owner request, so the floor incharge can finish the re-inspection from the floor screens and send the car to billing.
- Rights: no change needed. The step 6 owner roles already include the floor incharge (DBL-0301); checked on production as the floor incharge (inside a rolled-back transaction): saving the re-inspection works, and the step 6 move is allowed.
- Impacted files: `mobile/src/app/bodyshop-floor-board/index.tsx`, `mobile/src/app/bodyshop-floor-board/[id].tsx`, `mobile/src/lib/api/bodyshopFloorBoard.ts`, `mobile/src/lib/bodyshopFloor/floorBoardApp.ts` (+ test), `mobile/src/lib/bodyshopFloor/floorStageModules.ts`, `mobile/src/lib/staffHomeModules.ts`.
- Data/schema change: No. Web: the floor car page already has the re-inspection box (DBL-0301).

## 2026-12-25 (Floor: EDP name filled on cars already past QC, DBL-0305)

- What changed: one-time data correction. 344 cars whose quality check was already passed but whose "5. EDP (estimate update)" had no name now show Dashrath Saini (PDS1_3000840). Only the EDP code and name changed; QC status, EDP work status, stage and every other field are unchanged (checked with a before/after fingerprint). Cars marked EDP "not needed" (12) and cars without a floor assignment (3) were left as they were.
- Why: owner request, before the QC Pass rule (DBL-0304) goes live.
- Impacted files: `supabase/sql_checks/20261225_bodyshop_edp_name_backfill_qc_passed_DBL_0305.sql`, rollback `supabase/sql_checks/rollback/bodyshop_edp_name_backfill_rollback_DBL_0305.sql`.
- Data/schema change: Yes, data only (run on production 2026-12-25).

## 2026-12-25 (Floor: QC pass needs the EDP name, DBL-0304)

- What changed: on the floor car page (web) and the staff app floor car screen, QC **Pass** stays off until a person's name is in "5. EDP (estimate update)"; "Not needed" does not count. The database refuses a pass without the name from any screen. The EDP picker also lists the floor incharge; the app shows the EDP line and an "Enter my name in EDP" button.
- Why: owner request, so the floor QC incharge (Prateek Mamodiya) completes the EDP estimate update before the final quality check.
- Impacted files: `src/pages/bodyshopFloor/FloorCarPage.tsx`, `src/lib/bodyshopFloor/{car,people}.ts`, `scripts/bodyshop-floor.harness.ts`, `mobile/src/app/bodyshop-floor-board/[id].tsx`, `mobile/src/lib/api/bodyshopFloorBoard.ts`, `mobile/src/lib/bodyshopFloor/floorBoardApp.ts` (+ test), DBL-0304 migration, rollback, steps tests 20/30/80.
- Data/schema change: Yes (DBL-0304: one function, one trigger; no data changed; applied production 2026-12-25, verified: a pass without the EDP name is refused).

## 2026-12-25 (Repair Tracker: policy type TMI / Non-TMI and claim intimation mail, DBL-0302, DBL-0303)

- Change summary: Insurance cars have a Policy type (TMI / Non-TMI) next to the insurance company, on the web car page and in the staff app. For Non-TMI the car page has "Prepare claim intimation mail": a form in the insurer's prescribed format, filled from the tracker and read from the driving licence and claim form, checked by the employee, then sent from the bodyshop Gmail with the claim form and estimate attached. The insurer's address is saved with the insurer and reused. Workshop details and default CC are set per branch in Tracker Settings. Every try is in the car's history; a sent mail fills "Claim intimated at"; a second mail needs a confirmation.
- Impacted files: DBL-0302 and DBL-0303 migrations, rollbacks, tests 85 / 86, edge function `bodyshop-claim-intimation`, `_shared/bodyshopMail/claimIntimation.ts`, `src/pages/bodyshopRepair/{ClaimIntimation,WorkshopSettings,CarIntakeForms,TrackerSettings}.tsx`, `src/pages/SettingsPage.tsx`, `src/lib/api/bodyshopClaimIntimation.ts`, `mobile/src/app/bodyshop-insurance/[id].tsx`.
- Data/schema change: Yes. DBL-0302 applied production 2026-12-25 (additive). DBL-0303 (policy type required at the document stage) applied production 2026-12-25, after the web app and the mobile update were live. Reading of documents corrected the same day after a check on five real claim forms: handwritten place, cause, injury and police details are no longer filled in (they came back wrong), am / pm is read from the mark, and an unclear driver or licence number is left empty with a note.
- Mail login: the Supabase secret `GMAIL_APP_PASSWORD_BODYSHOP` must hold a Google app password (needs 2-Step Verification); the normal Gmail password is refused (535 5.7.8). Working since 2026-12-25: a test mail with both attachments was sent to the bodyshop mailbox itself. The web preview and the mail use the same code; the deployed function is a build of the repository files.
- Web-mobile parity: policy type on both; preparing and sending the mail is web only.

## 2026-12-25 (Floor: re-inspection from the floor car page, DBL-0301)

- What changed: the floor car page (`/bodyshop-floor/car/:id`) shows a Re-inspection box on step 6 cars (who did it, when, parts entry, final labour) and a Send to next step button. The floor incharge role can now move a car on from step 6.
- Why: owner request, so the floor incharge (Prateek Mamodiya) can do the re-inspection and finish the car from the floor.
- Impacted files: `src/pages/bodyshopFloor/FloorCarPage.tsx`, DBL-0301 migration and rollback.
- Data/schema change: Yes (DBL-0301, one settings row: step 6 owner roles; applied production 2026-12-25).

## 2026-12-25 (Repair Tracker: surveyor email on the Survey & approval form, DBL-0300)

- Date: 2026-12-25
- Change summary: The Survey & approval form (web car page and staff app insurance screen) has a "Surveyor email" box next to name and phone. Picking a surveyor from the list, or typing a name that is on the list, fills name, mobile and email from the surveyor list; with no email saved, the box is prefilled from the list / last used address. The email is saved on the car with the survey details, and the re-inspection and invoice / DO mails use it first.
- Impacted files: DBL-0300 migration, rollback, test 84 and local stub 00c (run_local.sh), `src/pages/bodyshopRepair/{CarSurveyForm,CarQuickActions,SurveyorEmail,InvoiceMail}.tsx`, `src/lib/api/{bodyshopCarEdits,bodyshopRepair,bodyshopSurveyorEmail,accounts,bodyshopRecovery}.ts`, `src/lib/bodyshopCarEditsParse.ts`, `src/lib/bodyshopOperationalWriteGuard.ts`, harness scripts, `mobile/src/app/bodyshop-insurance/[id].tsx`, `mobile/src/lib/api/bodyshopInsurance.ts`, `mobile/src/lib/bodyshopSteps/insuranceApp.ts` (+ test).
- Data/schema change: Yes (DBL-0300 applied production 2026-12-25; new empty column; no existing data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.
## 2026-12-25 (Repair Tracker: car page and board open faster)

- Date: 2026-12-25
- Change summary: The car page shows the header and "Now" as soon as their data is in; the sections below load right after it, instead of the whole page waiting for the slowest of about 20 calls. The "Now" calls no longer wait for the card. Coming back to the board shows the last loaded board at once (kept in memory for up to 10 minutes, per signed-in user) with "Updating the board…" while the fresh one loads. After a save on a car, its page is still replaced in one go.
- Impacted files: `src/pages/bodyshopRepair/{useCarDetail.ts,CarDetailPage.tsx,useRepairBoard.ts,RepairTrackerPage.tsx}`.
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.


## 2026-12-25 (Payment Inbox: claim no. found through the UTR, DBL-0298)

- Date: 2026-12-25
- Change summary: A disbursement mail without a claim no. now takes the claim and car from another mail with the same UTR, when exactly one claim is named for it and that mail is not flagged as an exception. Reported case: Bajaj payee advice of 21 Dec, UTR 635514026708, ₹11,802, file JC-MBTPLT-JP2-2627-010026. For mails without a claim no., the UTR is also read from "settlement_reference" or the subject.
- Impacted files: DBL-0298 migration and rollback.
- Data/schema change: Yes (DBL-0298 applied production 2026-12-25; one function; no data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-24 (Payment Inbox: clear matches post by themselves at 6 am, DBL-0297)

- Date: 2026-12-24
- Change summary: The clear insurer payment matches (DBL-0294) are posted or closed once a day at 6:00 am India time, shown as "Automatic (6 am)" in the Disbursements list, each with Undo. Unclear payments and payments a person has undone are not touched. The user approved this for clear matches only; the older insurance reconciliation automation stays suspended (DBL-0277). Stop switch: `insurance_recon_settings` key `payment_inbox_auto_post` = `off`; last run in `payment_inbox_auto_post_last`.
- Impacted files: DBL-0297 migration and rollback.
- Data/schema change: Yes (DBL-0297 applied production 2026-12-24; functions, one setting, one cron job; no data changed when applied).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-24 (Repair Tracker: invoice mail to insurer and surveyor, DBL-0295)

- Date: 2026-12-24
- Change summary: Insurance cars with an invoice and no DO show "Send mail to insurance company & surveyor" on the board and car page, then "Mail sent on <date, time>". New invoices are mailed automatically about 10 minutes after the copy is uploaded, only to addresses that are certain; otherwise the car says why. Login check of `send-transactional-email` fixed (read a missing column, so every mail from the CRM failed) and it no longer trusts unverified tokens.
- Impacted files: DBL-0295 migration, rollback and test 84, `supabase/functions/{bodyshop-invoice-mail,send-transactional-email,_shared}`, `src/pages/bodyshopRepair/*`, `src/lib/bodyshopSteps/*`, `src/lib/api/{bodyshopSurveyorEmail,settings}.ts`, `src/pages/SettingsPage.tsx`.
- Data/schema change: Yes (DBL-0295 and review fixes DBL-0296 applied to production 2026-12-24; `bodyshop-invoice-mail` v1 and `send-transactional-email` v34 deployed; test mail received with all files 2026-12-24). SQL test 84 is on branch `claude/surveyor-invoice-mail`, because the impact classifier has no rule for `supabase/tests/`.
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.

## 2026-12-24 (Payment Inbox: post clear insurer payment matches together, DBL-0294)

- Date: 2026-12-24
- Change summary: Accounts > Payment Inbox > Disbursements has a "Post clear matches" button. It compares claim no., car no., insurer and amount of the insurer payment mails with the Bodyshop files and shows only the payments that match without doubt: to post, to complete (part of the payment is missing on the file because TDS was taken off twice or the GST figure was typed as Main), or to close because the money is already there. The person can untick files, and each entry can be undone. Unclear payments stay in the list. Nothing runs by itself: automatic insurance posting is suspended by the owner (DBL-0277).
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, DBL-0294 migration and rollback.
- Data/schema change: Yes (DBL-0294 applied production 2026-12-24; three new functions, no data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-24 (Payment Inbox: Old repairs list in the DO tab, DBL-0293)

- Date: 2026-12-24
- Change summary: DOs of cars repaired before June 2026, when Bodyshop files began in this app, move from "No file" to a new "Old repairs" list (242 of 360) with the DMS job card, closing date and bill. "Choose file" now says why the car is not listed and that other cars are only close in amount. Mails whose own date was not saved show "Added <day>" in place of a mail time.
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, DBL-0293 migration and rollback.
- Data/schema change: Yes (DBL-0293 applied production 2026-12-24; two read functions, no data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-24 (Payment Inbox: post an insurer payment when no DO came, DBL-0291)

- Date: 2026-12-24
- Change summary: In Accounts > Payment Inbox > Disbursements, a payment can be posted on a Bodyshop file that has no DO. The person confirms "Insurer pays in total for this car" (filled in from the payment: amount + TDS, plus GST that the insurer pays later); it is saved as the DO amount of the file, so the customer share and the dues are worked out. A later payment for the same car can raise it, Undo removes it, a real DO can still replace it in the DO tab. A total above the invoice needs a reason; the window warns when posting will also mark the car Delivered.
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, DBL-0291 migration and rollback.
- Data/schema change: Yes (DBL-0291 applied production 2026-12-24; two columns and functions, no existing data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-24 (Repair Tracker: back sides and insurance details mandatory, DBL-0275)

- Date: 2026-12-24
- Change summary: For insurance cars the Documents list is mandatory up to PAN: claim form, RC front and back, DL front and back, policy, Aadhaar front and back, PAN (firm also GST, company PAN, bank details), plus insurance company, policy no. and policy valid till, before the car can go to the floor. Web car page marks them required and names what is missing; the staff app insurance screen can now upload all these documents and edit the insurance details; customer app texts list the back sides. Cars already past the document stage are not asked (no car moves back).
- Impacted files: DBL-0275 migration, rollback and test 83 (run_local.sh), `src/lib/bodyshopStageBlock.ts`, `src/pages/bodyshopRepair/CarIntakeForms.tsx`, `src/pages/bodyshopRepair/repairTracker.css`, `scripts/bodyshop-car-edits.harness.ts`, `mobile/src/app/bodyshop-insurance/[id].tsx`, `mobile/src/lib/api/bodyshopInsurance.ts`, `mobile/src/lib/bodyshopSteps/insuranceApp.ts` (+ test), `mobile/src/lib/customer/{bodyshopStageDetails,customerClaimDocuments}.ts`, `mobile/src/app/(customer)/documents.tsx`.
- Data/schema change: Yes (DBL-0275 applied production 2026-12-24; new exempt table with 1,323 rows; no existing data changed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.

## 2026-12-23 (Cash bodyshop: customer payment posting, DBL-0272)

- Date: 2026-12-23
- Change summary: Cash repair jobs now build customer liability from the invoice (insurer DO treated as ₹0) so customer receipts, partials, and step 9 payment completion work without capturing a DO. Existing cash settlements were backfilled and recalculated; FOC and insurance settlement rules are unchanged. Payments panel shows a clear message when liability is not on the ledger yet.
- Impacted files: `supabase/migrations/20261223150000_bodyshop_cash_settlement_customer_due_DBL_0272.sql`, paired sql_checks and rollback, `supabase/tests/bodyshop_steps/73_cash_settlement_customer_due.test.sql`, `src/components/BodyshopSettlementPanel.tsx`.
- Data/schema change: Yes (DBL-0272 applied production 2026-12-23; 92 cash settlements recalced, 3 DO rows zeroed; no payment lines added).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER.

## 2026-12-22 (Repair Tracker: re-inspection before the invoice, DBL-0269)

- Date: 2026-12-22
- Change summary: Steps 6 and 7 swapped on web and app: step 6 is now Re-inspection (insurance cars), step 7 Make the invoice. Re-inspection has two new must-fill fields, "Parts entry done" (tick) and "Final labour amount (₹)"; an insurance car cannot leave step 6 (by hand or automatically) until both are filled in. Cash / FOC cars skip steps 3, 4, 6 and 8. The re-inspection email to the surveyor no longer needs an invoice. New customer message at step 6 ("repair done, re-inspection"; WhatsApp template draft `bodyshop_reinspection_v1`). Cars already on the old invoice step keep their place under the new number 7.
- Impacted files: migration and rollback for DBL-0269, `supabase/tests/bodyshop_steps/*` (10, 70, 71, 72, new 82, run_local.sh), web Repair Tracker pages and libs, mobile tracker / finish / floor screens and libs, harness scripts.
- Data/schema change: Yes (DBL-0269: 2 new columns, functions, step settings and card step numbers; applied to production 2026-12-23; `bodyshop-notify` v4 deployed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, bodyshop-repair-tracker-redesign.

## 2026-12-22 (Admin: send a car back to any step; cash cars get a floor without survey approval, DBL-0268)

- Date: 2026-12-22
- Change summary: An admin can send a car back to any earlier step it uses, with a reason, from the floor car page and the full car record. Papers and floor work already saved are kept. Setting the floor on a cash or FOC car no longer asks for the customer's survey approval; insurance cars still need it (or the admin bypass). The mobile app is not changed yet.
- Impacted files: `src/pages/bodyshopFloor/FloorCarPage.tsx`, `src/pages/bodyshopRepair/CarDetailPage.tsx`, `src/lib/api/bodyshopSteps.ts`, `supabase/migrations/20261231170000_bodyshop_admin_send_back_cash_floor_DBL_0268.sql`, its rollback, `supabase/tests/bodyshop_steps/81_admin_send_back.test.sql`, `supabase/tests/bodyshop_steps/run_local.sh`.
- Data/schema change: Yes (DBL-0268, functions only; applied to production 2026-12-22).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, bodyshop-floor-v2.

## 2026-12-22 (Floor car page: admin can edit at any time, DBL-0267)

- Date: 2026-12-22
- Change summary: On the floor car page an admin can now change the floor, damage size, incharge, workers, extras, EDP and hold after the floor is finished, as long as the repair is active. A car closed with "Mark floor done without all jobs" was stuck in step 5 because no quality check could be recorded; an admin can now press Pass. New admin box "Send to next step" shows what step 5 still needs. The mobile floor screen is not changed yet.
- Impacted files: `src/pages/bodyshopFloor/FloorCarPage.tsx`, `src/lib/bodyshopFloor/car.ts`, `src/lib/api/bodyshopFloor.ts`, `scripts/bodyshop-floor.harness.ts`, `supabase/migrations/20261231160000_bodyshop_floor_admin_edit_any_time_DBL_0267.sql`, its rollback, `supabase/tests/bodyshop_steps/80_floor_admin_edit.test.sql`, `supabase/tests/bodyshop_steps/run_local.sh`.
- Data/schema change: Yes (DBL-0267, functions only; applied to production 2026-12-22).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, bodyshop-floor-v2.

## 2026-12-22 (Payment Inbox: post disbursements, verify UPI and card entries, no more timeouts, DBL-0264, DBL-0265, DBL-0266)

- Date: 2026-12-22
- Change summary: (1) Disbursements: every insurer payment that is not on its file can be matched to a Bodyshop file and posted there (main, GST, TDS, date, UTR) after a window shows the car and the insurer money already on the file. Rows whose money may be on the file already are listed apart as "Check: may be on the file"; posting such a payment, or more than the insurer owes, needs a reason. "Already on the file" closes a row without posting. Both can be undone. (2) UPI + Credit card: a new list "Desk entries (UPI and card)" shows every UPI and card receipt typed on the Mechanical and Bodyshop desks; matching one to a payment received in Sales verifies it and posts nothing new. (3) Applying a DO no longer ends in "canceling statement due to statement timeout": the mail reconciliation of the file runs in the background within a minute. A DO confirmed in the Payment Inbox is no longer put back by the automatic reconciliation.
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, `supabase/migrations/20261222235000_payment_inbox_post_disbursement_DBL_0264.sql`, `supabase/migrations/20261222235500_payment_inbox_verify_entries_DBL_0265.sql`, `supabase/migrations/20261222235900_payment_inbox_recon_in_background_DBL_0266.sql`, their rollback files.
- Data/schema change: Yes (DBL-0264, DBL-0265, DBL-0266, applied to production 2026-12-22).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Accounts desk: tabs scroll again)

- Date: 2026-12-22
- Change summary: Payment Inbox, Credit approvals, Credit ageing, Excess refunds and Audit log were cut off at the bottom of the screen on a desktop. Each of these tabs now scrolls under the tab bar, with the table header staying in view.
- Impacted files: `src/App.css`, `src/pages/AccountsPage.tsx`.
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.

## 2026-12-22 (Repair Tracker — customer message at every step, DBL-0263, live)

- Date: 2026-12-22
- Change summary: Owner's request: the customer hears about every step of the repair, in the customer app and on WhatsApp. New messages: estimate being made (step 2), insurance company informed (3), survey and approval (4), repair done and invoice being made (6), invoice done with the amount and "waiting for the DO" (7/8), DO received with the customer's share and "you can collect your car" (insurance step 9), car delivered (when staff close it). Existing ones stay (car received, cash estimate, insurance approved, repair started, car ready for cash/FOC). One message per car per kind, only when the car moves forward; quick steps a few minutes apart send only the latest. App notifications go now (customers with the app); WhatsApp goes once the 7 new templates (and the 6 older customer ones) are sent to Meta from Repair Tracker → Settings → WhatsApp sending, approved, and "Send bodyshop WhatsApps" is on. Each message has an on/off switch in Settings. The old "Invoice / billing ready" and "Ready for delivery" app notifications are off (replaced). The step 9 "Car ready WhatsApp" checklist item ticks itself only after a real WhatsApp.
- Impacted files: `supabase/migrations/20261231150000_bodyshop_customer_step_updates_DBL_0263.sql`, `supabase/functions/bodyshop-notify/index.ts`, `supabase/functions/bodyshop-notify/messages.ts`, `scripts/bodyshop-notify.harness.ts`, `supabase/tests/bodyshop_steps/72_customer_step_messages.test.sql`, `supabase/tests/bodyshop_steps/10_steps.test.sql`, `supabase/tests/bodyshop_steps/00_stub_schema.sql`, `supabase/tests/bodyshop_steps/run_local.sh`, `src/pages/bodyshopRepair/TrackerSettings.tsx`, `src/pages/bodyshopRepair/CarSections.tsx`, `src/lib/api/bodyshopSteps.ts`, `src/lib/api/bodyshopWhatsApp.ts`.
- Data/schema change: Yes (DBL-0263, applied to production 22 Dec; edge function bodyshop-notify v3).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.

## 2026-12-22 (Payment Inbox: full mail and PDF in the app, DBL-0262)

- Date: 2026-12-22
- Change summary: The mail window in Accounts > Payment Inbox shows the full mail and its attachments (PDF and images open in the window, other files download). The edge function `payment-inbox-mail` reads the mail from Gmail when it is opened, read-only, for people with Accounts access; nothing is stored. The mail is shown without scripts and without loading anything from the internet. Needs the secrets `GMAIL_APP_PASSWORD_BODYSHOP` and `GMAIL_APP_PASSWORD_GMSERVICE`; until they are set the window says the mailbox is not connected.
- Impacted files: `supabase/functions/payment-inbox-mail/`, `supabase/config.toml`, `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, `supabase/migrations/20261222233000_payment_inbox_mail_ids_DBL_0262.sql`.
- Data/schema change: Yes (DBL-0262, applied to production 2026-12-22).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Payment Inbox: mail window and confirm window, DBL-0261)

- Date: 2026-12-22
- Change summary: "Open mail" shows that one mail in the app (sender, claim, figures read, attachment names) instead of opening Gmail's inbox; "Open in Gmail" there first picks the mailbox the mail is in. "Apply" on a DO now opens a window with the car, insurance and amounts of the file, marks a claim or car number that differs from the mail, shows what is left to collect, warns when the car will be marked Delivered, and applies only after "Confirm and apply". ACKO's "will pay" amount is read.
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, `supabase/migrations/20261222230000_payment_inbox_mail_and_file_detail_DBL_0261.sql`.
- Data/schema change: Yes (DBL-0261, applied to production 2026-12-22).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Accounts: Payment Inbox, DBL-0260)

- Date: 2026-12-22
- Change summary: Accounts has a new "Payment Inbox" section with three tabs. DO: every DO read from the bodyshop mails, next to the repair file it fits; "Apply" puts the DO and its amount on the file, with undo, replace after a confirmation, and "Not needed". One click is offered only when the claim number, or the car and the insurer, match and the DO amount was read. Disbursements: every insurer payment mail with UTR, GST, TDS and whether it is on the file. UPI + Credit card: the Sales module's incoming payments, synced every 30 seconds; unmatched ones are posted on a Bodyshop file or a Mechanical job card. Nothing is written back to Sales. Applying a DO to a step 9 car whose customer has paid also delivers it (DBL-0259); undoing the DO does not reopen the car.
- Impacted files: `src/components/accounts/PaymentInboxTab.tsx`, `src/lib/api/paymentInbox.ts`, `src/pages/AccountsPage.tsx`, `supabase/migrations/20261222210000_accounts_payment_inbox_DBL_0260.sql`, `supabase/sql_governed/payment_inbox_project/20261222210000_crm_service_upi_card_feed_DBL_0260.sql`.
- Data/schema change: Yes (DBL-0260, applied to production 2026-12-22).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Repair Tracker — customer paid + DO confirmed also leave step 9, DBL-0259, live)

- Date: 2026-12-22
- Change summary: Owner's request: step 9 cars where the customer has paid and the DO is confirmed, with only the insurer's DO money still to come, are closed as Delivered too (now and from now on). 117 cars closed (115 insurance, 2 with no payment type; about ₹28.5 lakh still due from insurers, still listed in Accounts desk and Recovery). Step 9 went from 152 to 35. Delivery date = latest of the customer's last payment, the invoice date and the day the car reached step 9. The car page says why it closed. The Repair Tracker "Delivered this month" tile no longer counts cars closed in bulk by a migration (matches manager control).
- Impacted files: `supabase/migrations/20261231140000_bodyshop_auto_deliver_do_received_DBL_0259.sql`, `supabase/tests/bodyshop_steps/71_auto_deliver_do_received.test.sql`, `supabase/tests/bodyshop_steps/run_local.sh`, `src/pages/bodyshopRepair/CarDetailPage.tsx`, `src/lib/api/bodyshopRepair.ts`, `src/lib/api/bodyshopSteps.ts`.
- Data/schema change: Yes (DBL-0259, applied to production 22 Dec).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.

## 2026-12-22 (Ready car goes to its pickup driver, DBL-0258, live)

- Date: 2026-12-22
- Change summary: When a car is completed on the floor (or "Ready for drop" is pressed), its drop is given to the driver who did the pickup. If he already has 2 open trips it waits in Unassigned and comes to him when one is finished. His phone says "Car ready for drop" and the app card carries a green "Car ready for drop" mark. The Pickup & Drop page reads the open trips once instead of twice and shows the board before live positions and pickup names arrive.
- Impacted files: `mobile/src/app/(tabs)/driver-tasks.tsx`, `src/lib/driverTripUi.ts`, `src/pages/DriverManagementPage.tsx`, `src/components/driver/DriverBoard.tsx`.
- Data/schema change: Yes (DBL-0258, VERIFIED on production 2026-12-22).
- Docs updated by: DRIVER-001 plan (Phase 11), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver trips — duplicate floor trigger removed, DBL-0257)

- Date: 2026-12-22
- Change summary: Two sessions built "floor completed makes the drop ready" on the same day and both database files reached production. The second one changed no trip but hid pickups added by hand from the drivers' Available list. DBL-0257 removes it and puts the board rules back.
- Impacted files: `supabase/migrations/20261222200000_drop_duplicate_floor_trigger_DBL_0257.sql`.
- Data/schema change: Yes (DBL-0257, VERIFIED on production 2026-12-22).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Repair Tracker — fully paid cars leave step 9, DBL-0257)

- Date: 2026-12-22
- Change summary: Owner's request: at step 9 "Collect payment & deliver", a car whose money is fully settled (DO received, customer paid, nothing left to collect; overpaid counts as paid) is closed as Delivered automatically, when the last money comes in or when the car reaches step 9 already paid. The 48 cars that matched on 22 Dec were closed with their last money date as the delivery date. A car that reaches step 9 already paid still gets the "car ready" WhatsApp before it closes. Cars still waiting for the DO, with a DO residual, or with the customer still owing stay at step 9. Nothing is sent to the customer; Accounts desk, Recovery and gate pass still list delivered cars. The web car page says "Closed automatically: fully paid". App: no change needed (it already shows Delivered).
- Impacted files: `supabase/migrations/20261231130000_bodyshop_auto_deliver_fully_paid_DBL_0257.sql`, `supabase/tests/bodyshop_steps/70_auto_deliver_paid.test.sql`, `supabase/tests/bodyshop_steps/run_local.sh`, `src/pages/bodyshopRepair/CarDetailPage.tsx`, `src/lib/api/bodyshopRepair.ts`.
- Data/schema change: Yes (DBL-0257, applied to production 22 Dec; a 15-minute sweep catches any close a trigger skipped; the 48 one-off closes are marked closed_by_migration_at so past months' manager counts do not change).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes.

## 2026-12-22 (Pickup & Drop board: drag and drop, 2-trip limit, floor to drop, new trip, DBL-0256, live)

- Date: 2026-12-22
- Change summary: The menu entry is now "Pickup & Drop", next to Reception, and opens on the driver board. Cards are dragged between Unassigned and the drivers; a driver holds at most 2 open trips and is fixed once the pickup is done. A handed-over car shows as "Task done". A car completed on the floor appears in Unassigned as a green card with the name of the pickup driver. "+ New trip" adds a pickup or a drop by hand. Cars Reception already has, and cars still being worked on, no longer fill Unassigned.
- Impacted files: `src/components/driver/DriverBoard.tsx`, `NewDriverTripModal.tsx`, `DriverTripDrawer.tsx`, `src/lib/driverBoard.ts`, `src/lib/driverTripStatus.ts` (and mobile copy), `src/lib/api/driverTrips.ts`, `src/lib/nav/navCatalog.ts`, `src/pages/DriverManagementPage.tsx`.
- Data/schema change: Yes (DBL-0256, VERIFIED on production 2026-12-22).
- Docs updated by: DRIVER-001 plan (Phase 10), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver app — no duty card, available trips, drop ready from the floor, DBL-0256)

- Date: 2026-12-22
- Change summary: The on/off duty card is removed from the driver app, and duty text from the web driver board (old duty records stay in the report). The "Free" tab is now "Available". When the mechanical floor marks a car's work completed, its drop trip becomes ready by itself: drivers see it under Available, a driver chosen earlier gets it as assigned, and Driver Management shows "Ready for drop" with a count on the first screen. Work opened again takes the mark back until the driver has started. A pickup whose car Reception has already taken in is no longer offered.
- Impacted files: `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/lib/api/driverTrips.ts`, `src/pages/DriverManagementPage.tsx`, `src/lib/api/driverTrips.ts`, `src/lib/driverTripUi.ts`.
- Data/schema change: None applied. Its database file is superseded by the Pickup & Drop board change above.
- Docs updated by: DRIVER-001 plan (Phase 9b), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver tracker, road KM and driver payments, DBL-0255, database live)

- Date: 2026-12-22
- Change summary: A driver can take a free pickup in the app and names the workshop when the car is picked up. The road KM to the workshop fills by itself (Google Routes). Driver Management opens on a tracker: pickups and drops per driver for today, week and month, trips of the last 3 days, week and month totals on demand. The coordinator sends finished trips for payment (KM × the admin's rate); in the Cash Book an admin approves and the cashier pays under Conveyance Expenses.
- Impacted files: `src/components/driver/DriverTracker.tsx`, `DriverPaySettings.tsx`, `DriverTripKmBox.tsx`, `DriverTripDrawer.tsx`, `src/pages/DriverManagementPage.tsx`, `src/pages/CashBookPage.tsx`, `src/pages/cashbook/CashBookDriverPayments.tsx`, `src/lib/api/driverPay.ts`, `mobile/src/components/driver/WorkshopPicker.tsx`, `mobile/src/lib/api/driverPay.ts`, `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/app/driver-trips/[id].tsx`, `supabase/functions/driver-route-distance/`.
- Data/schema change: Yes (DBL-0255, VERIFIED on production 2026-12-22; web live, app not released yet).
- Docs updated by: DRIVER-001 plan (Phase 9), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver app — mic works in the installed Android app)

- Date: 2026-12-22
- Change summary: The mic for spoken remarks no longer needs a new install on Android. Builds without `expo-audio` record through `expo-camera` (in every installed build, with microphone permission) as a small video, and only the sound is written down. iPhone builds still need the next app version for the mic.
- Impacted files: `mobile/src/components/driver/CameraVoiceRecorder.tsx`, `mobile/src/components/driver/VoiceNotes.tsx`, `mobile/src/lib/driverTripOutbox.ts`, `mobile/src/lib/api/driverTrips.ts`, `supabase/functions/driver-voice-transcribe/index.ts`.
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.

## 2026-12-22 (Driver app — how many trips are done)

- Date: 2026-12-22
- Change summary: My Trips > Done shows how many trips the driver has done (today, this month, total) and cancelled; tapping a number lists those trips. Fixed: Done was filtered by the booked date, so a trip finished today but booked more than 7 days ago was missing.
- Impacted files: `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/lib/driverTripDone.ts`, `mobile/src/lib/api/driverTrips.ts`, `mobile/src/lib/driverTripCache.ts`.
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.

## 2026-12-22 (Workshop handover → Reception "pickup cars, inward due", DBL-0254, live)

- Date: 2026-12-22
- Change summary: At the workshop the driver chooses who took the vehicle. Reception (web and app) shows a counted "Pickup cars · inward due" bar; choosing a car fills the entry from the trip, and the receptionist selects Service Type and SA and saves. The entry is linked to that trip once.
- Impacted files: `src/components/reception/PickupInwardDue.tsx`, `src/pages/ReceptionPage.tsx`, `src/lib/api/receptionPickups.ts`, `src/lib/api/reception.ts`, `mobile/src/components/staff/PickupInwardDue.tsx`, `mobile/src/components/driver/HandoverPicker.tsx`, `mobile/src/app/(tabs)/reception.tsx`, `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/lib/api/receptionPickups.ts`.
- Data/schema change: Yes (DBL-0254, VERIFIED).
- Docs updated by: DRIVER-001 plan (Phase 8c), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver app — works on weak signal, spoken remarks, DBL-0253, live)

- Date: 2026-12-22
- Change summary: Photos, signature, steps and recordings are saved on the phone and sent by themselves; the driver never waits for an upload. A queued file is dropped only when our own rules refuse it, never for a login or server error. Trips open from the copy on the phone. The driver can speak the remark: the recording is kept and `driver-voice-transcribe` (OpenAI) writes it as text for the driver and Driver Management. The mic needs a new app build (`expo-audio`); older builds hide it.
- Impacted files: `mobile/src/lib/driverTripOutbox*.ts`, `mobile/src/lib/driverTripCache.ts`, `mobile/src/lib/api/driverTrips.ts`, `mobile/src/lib/supabase.ts`, `mobile/src/components/driver/`, `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/app.json`, `mobile/package.json`, `src/components/driver/DriverTripDrawer.tsx`, `src/lib/api/driverTrips.ts`, `supabase/functions/driver-voice-transcribe/`.
- Data/schema change: Yes (DBL-0253, VERIFIED).
- Docs updated by: DRIVER-001 plan (Phase 8b), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (Driver module — pickup request from Service Booking, DBL-0252, applied)

- Date: 2026-12-22
- Change summary: A service booking with pickup is the driver's pickup request. Address, date and time are required; the driver app shows the service details, uses the customer's GPS pin and gets notifications. Telecalling "booked" calls create a service booking again (edge function fix, deployed as v36).
- Impacted files: `src/pages/ServiceBookingPage.tsx`, `src/pages/TelecallingPage.tsx`, `src/components/driver/DriverTripDrawer.tsx`, `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/lib/`, `supabase/functions/telecalling/index.ts`.
- Data/schema change: Yes (DBL-0252, VERIFIED on production 2026-12-22).
- Docs updated by: DRIVER-001 plan (Phase 8), DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-22 (AI Control Centre — AI OS platform, DBL-0250, applied)

- Date: 2026-12-22
- Change summary: The sales CRM's AI employee platform is added for the service CRM at `/admin/ai-control-centre` (module `ai_control_centre`): screens, execution server, browser host, three edge functions, Oracle deploy scripts. Service data catalog, branch names and module permissions replace the sales ones. No AI employees are seeded and execution starts off. The DBL-0250 migrations were applied and verified on production on 2026-12-22 with a test agent (task, workflow approval, schedule).
- Impacted files: `src/pages/admin/`, `src/lib/aiOs/`, `src/App.tsx`, `src/lib/nav/navCatalog.ts`, `agent-server/`, `browser-host/`, `deploy/`, `scripts/aiOs/`, `supabase/functions/ai-os-*`, `docs/ai-os-platform/`.
- Data/schema change: Yes (new objects only; VERIFIED in DB_CHANGE_LEDGER as DBL-0250 (ai-os)).
- Docs updated by: `docs/ai-os-platform/DEPLOYMENT.md`, DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-21 (Accounts — capture payment while credit awaits approval, DBL-0245)

- Date: 2026-12-21
- Change summary: Saving the remaining balance while a credit request is still pending (`credit_requested`) no longer fails on `accounts_credit_requests_decided`. Full payment auto-closes the credit row (audit preserved, `closed_reason` unchanged) without setting `decided_by` (not a manager approval). Production follow-up (same day): the first MCP apply was recorded in `schema_migrations` but `accounts_mechanical_recalc` on disk still lacked `decided_at = COALESCE(...)`; fix-forward migrations `20261221170000` / `20261221171000` plus a successful reapply restored the intended body (JC-MBTPLT-JP1-2627-011183 verified in a rolled-back transaction).
- Impacted files: `supabase/migrations/20261221143000_*`, `20261221170000_*_reapply.sql`, `20261221171000_*_fixup.sql`, sql_checks, `supabase/tests/accounts_desk/run_local.sh`, `30_process_rpcs.test.sql`, `package.json` (`test:accounts-desk:sql`).
- Data/schema change: Yes (`accounts_mechanical_recalc` only; re-verified on production 2026-12-21).
- Docs updated by: DB_CHANGE_LEDGER, CHANGE_LOG.

## 2026-12-18 (Mobile — app home redesign and 9-step screens brought onto main)

- Date: 2026-12-18
- Change summary: The app redesign from Dec 13–14 (branch `claude/serene-thompson-o0lndw`, PR #59) was published as an app update on Dec 14 but never reached `main`, so the Dec 18 update from `main` brought the old screens back. This change ports it onto today's `main`: home modules grouped like the web top nav; step modules 1–4 with counts; "Floor tracking for Bodyshop" stage modules (with Ready for re-inspection and yellow car counts); Repair Tracker list and car screen; Estimate, Insurance, Finish (steps 6–9) and Floor job / Floor board screens; Bodyshop Repair, Floor Incharge, Floor Work, Reports, Import Data and Admin screens removed. Kept from `main`: floor job order Denting → Painting → Fitting & electrical → Rubbing & polish → QC (DBL-0238) on the new floor screens, the admin bypass of the customer's app approval (DBL-0235/0236) now on the Insurance screen, every team member's photos on the floor job screen (#85), and the floor filter on Waiting for a team (#97).
- Extra workers (DBL-0230/0234): `bodyshop_my_floor_jobs` lists only the main worker and helper, so the app builds an extra worker's jobs from the floor board (`job.extra`). They show in My jobs and on the floor stage lists and open the floor job screen for photos only (saved as support logs, `is_support`); the main worker starts the job and marks it Done, as on the old Floor Work screen. No database change.
- Impacted files: `mobile/src/**`, the 3 Repair Tracker migrations from the branch (already applied on production on 2026-12-13).
- Data/schema change: No (migrations were already applied on production).
- Docs updated by: CHANGE_LOG.

## 2026-12-18 (Mobile — app update bundle fix)

- Date: 2026-12-18
- Change summary: `mobile/tsconfig.json` maps `react` to `@types/react` (needed by the type check for shared web files under `../src`). Expo's bundler also followed tsconfig paths, so `eas update` failed with "could not resolve react" and no app update could be published. `app.json` now sets `experiments.tsconfigPaths: false`, and `metro.config.js` resolves `react`, `react-native` and `@supabase/supabase-js` from `mobile/node_modules` for files outside `mobile/`, so the app never bundles a second React. Checked: type check clean; `expo export --platform all` builds, also with the repo-root `react` and Supabase packages hidden.
- Impacted files: `mobile/app.json`, `mobile/metro.config.js`.
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.

## 2026-12-18 (Bodyshop Floor — floor filter on the app's "Waiting for a team" screen)

- Date: 2026-12-18
- Change summary: The app's floor board ("Waiting for a team · quick assign") now has a Floor row (All / Floor 2 / Floor 3, other floors and "No floor" when a car has them) with car counts, like the web floor board. The header counts follow the chosen floor. The row is hidden for an incharge locked to one floor. App only; web already had it.
- Impacted files: `mobile/src/app/(tabs)/bodyshop-floor-team.tsx`, `mobile/src/lib/bodyshopFloor/waitingTeam.ts` (+ test).
- Data/schema change: No.
- Docs updated by: CHANGE_LOG.

## 2026-12-17 (IRA-001 — Insurance Renewal Accounts module removed)

- Date: 2026-12-17
- Change summary: Owner's decision to delete the module completely. Removed the route, nav entry, pages, API, parsers and harness, and the edge function sources `ira-doc-extract` and `ira-payment-inbox-sync`; DBL-0244 drops every `ira_*` table (with its data), function and module row on production, and the Payment Inbox feed on the Payment Inbox project. All data was exported to Excel/JSON first.
- Impacted files: `src/App.tsx`, `src/lib/nav/navCatalog.ts`, `package.json`, `supabase/config.toml`, removed `src/pages/insuranceRenewalAccounts/*`, `src/pages/InsuranceRenewalAccountsPage.tsx`, `src/lib/api/insuranceRenewalAccounts.ts`, `src/lib/ira/*`, `scripts/ira-parsers.harness.ts`, `supabase/functions/ira-*`, `docs/web/modules/insurance-renewal-accounts/`; new `supabase/migrations/20261230100000_ira_remove_module_DBL_0244.sql`.
- Data/schema change: Yes (DBL-0244).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, CURRENT_STATE, MODULE_ROUTE_CONTRACT.

## 2026-12-17 (IRA-001 — discounts up to 10% of premium approved automatically)

- Date: 2026-12-17
- Change summary: A discount on the balance is approved at once when the case's total discount stays within 10% of the policy premium (setting `discount_auto_approve_pct`, all discount types, owner's decision); bigger discounts still wait for a manager. An approved discount lowers the balance (policy − received − approved discount), so a discount covering the balance makes it 0. Case panel shows how much can still be auto-approved.
- Impacted files: `supabase/migrations/20261229100000_ira_discount_auto_approve_DBL_0243.sql`, `src/pages/insuranceRenewalAccounts/CaseDrawer.tsx`, `NewEntryView.tsx`, `src/lib/api/insuranceRenewalAccounts.ts`.
- Data/schema change: Yes (DBL-0243).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, module reference doc.

## 2026-12-17 (Bodyshop — accept extra customer payment after full receipt)

- Date: 2026-12-17
- Change summary: Bodyshop customer receipts (Accounts receipt, Recovery, car page, phone app) keep the receipt form open after the customer side shows Received, so an extra payment can still be posted. Any receipt above the remaining amount needs a reason in Reference / Remark, and the screen shows how much extra is being paid. The database already allowed receipts above the due (20261006120000); refunds stay capped.
- Impacted files: `src/components/BodyshopSettlementPanel.tsx`, `mobile/src/components/BodyshopSettlementBilling.tsx`.
- Data/schema change: No.
- Docs updated by: Claude Code.

## 2026-12-17 (IRA-001 — Bank Statement tab like the Payment Inbox; Received and Balance; direct to insurer)

- Date: 2026-12-17
- Change summary: Bank Statement tab no longer uploads statements; it opens on Payments, a Payment Inbox style list of bank credits with the renewal customer each is probably for (Ready to confirm / Needs checking / Not known / Not from a customer / Matched), one-click Confirm and a side panel to check, find or classify. "Reported" is now "Received" and Balance = policy − received − approved discount on all screens and Excel (bank-verified balance kept as a separate Excel column). New entry: Direct to insurer payments need no receipt and switch on the discount / refund section.
- Impacted files: `src/pages/insuranceRenewalAccounts/PaymentInboxView.tsx` (new), `BankStatementView.tsx`, `RenewalsView.tsx`, `CaseDrawer.tsx`, `DashboardView.tsx`, `ReportsView.tsx`, `NewEntryView.tsx`, `shared.tsx`, `ira.css`, `src/lib/api/insuranceRenewalAccounts.ts`, `supabase/migrations/20261228110000_ira_best_match_for_txns_DBL_0242.sql`.
- Data/schema change: Yes (DBL-0242, read-only function, APPLIED on production 2026-12-17).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, module reference doc.

## 2026-12-17 (IRA-001 — Payment Inbox linked to Insurance Renewal Accounts)

- Date: 2026-12-17
- Change summary: Bank credits from Ops Billing → Payment Inbox can now be pulled into Insurance Renewal Accounts (Bank → Sync Payment Inbox) for reconciliation. The link uses a token generated inside the database and kept in Vault, and a read-only function on the Payment Inbox project that returns only unlinked or insurance-renewal credits; no Payment Inbox service key is used.
- Impacted files: `supabase/migrations/20261228100000_ira_payment_inbox_link_DBL_0241.sql`, `supabase/sql_governed/payment_inbox_project/20261228100000_crm_ira_incoming_payments_feed.sql`, `supabase/functions/ira-payment-inbox-sync/index.ts`, checks and rollback.
- Data/schema change: Yes (DBL-0241, APPLIED + VERIFIED on both projects 2026-12-17; edge function v2 deployed).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, db-changes, CURRENT_STATE, module reference doc.
## 2026-12-17 (IRA-001 — Insurance Renewal Accounts module)

- Date: 2026-12-17
- Change summary: New module for insurance renewal entries (policy upload with AI field reading, payment screenshots as evidence, bulk import of the dealer-portal Policy Summary Report with duplicate skipping), bank statement upload and Payment Inbox sync into one bank ledger, scored match suggestions with reasons, split / partial / combined payments with row locking, balance → discount (manager approval), paid-in-full → refund of committed discount with customer bank details (approve → pay → second-person verify), unidentified credits, dashboard with ageing, reports (Excel, salesperson / branch / insurer, daily exceptions, policy completeness). Read-only tables, SECURITY DEFINER RPCs, immutable audit log. Multiple payment receipts per case: several screenshots at once, one receipt per transaction in a multi-transaction screenshot, same UTR once per case, each bank match linked to the receipt it verifies.
- Impacted files: `supabase/migrations/20261226100000_insurance_renewal_accounts_DBL_0239.sql`, `supabase/functions/ira-doc-extract`, `supabase/functions/ira-payment-inbox-sync`, `src/lib/api/insuranceRenewalAccounts.ts`, `src/lib/ira/parsers.ts`, `src/pages/InsuranceRenewalAccountsPage.tsx`, `src/pages/insuranceRenewalAccounts/*`, `src/App.tsx`, `src/lib/nav/navCatalog.ts`, `scripts/ira-parsers.harness.ts`, `mockup-reference/insurance-renewal-accounts/*`.
- Data/schema change: Yes (DBL-0239, APPLIED + VERIFIED on production 2026-12-17; edge functions `ira-doc-extract` and `ira-payment-inbox-sync` deployed. Payment Inbox secrets and user grants still to set).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, MODULE_ROUTE_CONTRACT, CURRENT_STATE, module reference doc.

## 2026-12-17 (Accounts — accept extra payment from customer, DBL-0240)

- Date: 2026-12-17
- Change summary: Anyone who captures payments in Accounts can now save more than the bill (e.g. bill ₹100, customer pays ₹110) by giving a reason; before, only users with the Accounts Override permission could. The capture screen shows the extra as information and asks for the reason. The extra then appears in Accounts → Excess refunds for an approve / deny decision.
- Impacted files: `supabase/migrations/20261227100000_accounts_capture_extra_payment_DBL_0240.sql`, its checks and rollback; `src/components/accounts/CapturePanel.tsx`.
- Data/schema change: Yes (DBL-0240 function change, applied and verified on production 2026-12-17).
- Docs updated by: Claude Code.

## 2026-12-17 (Bodyshop Floor — fitting & electrical before rubbing & polish)

- Date: 2026-12-17
- Change summary: Floor jobs 3 and 4 swapped: Denting → Painting → Fitting & electrical → Rubbing & polish → QC. Database order functions (DBL-0238), board columns, car page job list, Excel export, limits settings, app pipeline, quick-assign and detail screens follow. Who-may-press-Done checks in web and app read the order from the database (RUBBING step 4 = new order, 3 = old order, both supported); the board, car page and quick-assign lists assume the new order, so the migration ships with the web release. Phones need the app update: until then an older app treats the new order as the classic one (fitting before rubbing is right, but helper and worker take turns instead of working together).
- Impacted files: `supabase/migrations/20261225150000_bodyshop_floor_fitting_before_rubbing_DBL_0238.sql`, `src/lib/bodyshopFloorWork/pipeline.ts`, `src/lib/bodyshopFloor/board.ts`, `src/lib/bodyshopFloor/car.ts`, `src/pages/bodyshopFloor/*`, `mobile/src/lib/bodyshopFloorWork/*`, `mobile/src/lib/bodyshopFloor/waitingTeam.ts`, `mobile/src/app/(tabs)/bodyshop-floor*.tsx`, tests.
- Data/schema change: Yes (DBL-0238 functions only; no table or data change; applied and verified on production 2026-12-17).
- Docs updated by: DB_CHANGE_LEDGER, db-changes, bodyshop-floor-v2.

## 2026-12-17 (BODYSHOP-INS-RECON-001 — W3c operational health + OAuth audit reason)

- Date: 2026-12-17
- Change summary: Ingest health RPC and Recovery panel distinguish OAuth authorization vs recent refresh vs interrupted Dot schedule (DBL-0237). `refresh_failed` audit can record sanitized DB rejection `reason` via edge (deploy pending). Phase B evidence updated with 17 Dec audit incident record; **W3c not resolved** — operator must resume Dot schedule and prove auto-refresh after reconnect.
- Impacted files: `20261217120000_insurance_recon_ingest_health_w3c_operational_DBL_0237.sql`, `dotReconOAuth.ts`, `insuranceReconIngestHealth.ts`, `InsuranceReconIngestHealthPanel.tsx`, `w3c-phase-b-monitor.mjs`, `BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md`, DB_CHANGE_LEDGER.
- Data/schema change: Yes (DBL-0237 applied production 2026-12-17).
- Docs updated by: CHANGE_LOG, DB_CHANGE_LEDGER, W3c Phase B evidence.

## 2026-12-15 (Import — PSF Revenue Report (DMS) reliability)

- Date: 2026-12-15
- Change summary: DMS import accepts accounting negatives `(Rs.x)`; bulk upsert no longer runs bodyshop reconcile and mechanical voucher triggers inside each 75-row RPC (deferred durable queue + cron + post-upload drain). Import page detects DMS vs closed-JC mis-uploads and clarifies session vs DB last-updated.
- Impacted files: `src/lib/psfRevenueDmsColumnMapper.ts`, `src/lib/psfImportCardDetection.ts`, `src/pages/ImportPage.tsx`, `supabase/migrations/20261225143000_psf_revenue_dms_import_reliability_DBL_0233.sql`, `20261225143500_psf_revenue_dms_import_batch_fix_DBL_0233b.sql`, `20261225144000_psf_revenue_dms_enqueue_cast_fix_DBL_0233c.sql`, `scripts/psf-revenue-dms-import.harness.ts`.
- Data/schema change: Yes (DBL-0233, applied and verified on production 2026-12-15).
- Docs updated by: DB_CHANGE_LEDGER, `docs/shared/evidence/PSF_DMS_IMPORT_RELIABILITY_DBL_0233_2026-12-15.md`.

## 2026-12-14 (Bodyshop Floor — car page pickers and database speed)

- Date: 2026-12-14
- Change summary: Floor car page worker lists filter by profile (denting shows Dentor / Dentor helper) with search ("Bhag" finds Bhag Chand), fitting prefilled from the denting worker. Database: floor board 0.9-1.5 s -> 0.35 s and worker-assignment reads 5-8 s -> under 0.1 s, with the same results.
- Impacted files: `src/pages/bodyshopFloor/PersonPicker.tsx`, `src/lib/bodyshopFloor/people.ts`, `src/pages/bodyshopFloor/FloorCarPage.tsx`, `supabase/migrations/20261224110000_bodyshop_floor_board_speed2_DBL_0222.sql`, `supabase/migrations/20261224120000_bodyshop_assignments_rls_speed_DBL_0223.sql`.
- Data/schema change: Yes (DBL-0222 functions, DBL-0223 policy + helper functions; applied and verified 2026-12-14).
- Docs updated by: DB_CHANGE_LEDGER, db-changes.

## 2026-12-14 (ACCOUNTS-004 Cash Book — DMS capture shows the whole month)

- Date: 2026-12-14
- Change summary: The DMS invoice capture tab now opens on the whole current month (not only from the branch start date) and has This month / Last month / Last 3 months and free From–To dates (up to 400 days back). Invoices from before the cash book start can be captured (the receipt posts today, with a warning to keep it out of the opening cash). Captured invoices stay under Captured and never show as pending again.
- Impacted files: `supabase/migrations/20261223110000_cash_book_dms_any_date_DBL_0220.sql`, `supabase/sql_checks/regression/cash_book_dms_capture_assertions_DBL_0219.sql`, `src/pages/cashbook/CashBookDmsCapture.tsx`.
- Data/schema change: Yes (DBL-0220, functions only; applied and verified 2026-12-14).
- Docs updated by: ACCOUNTS-004 (plan, DB_CHANGE_LEDGER).

## 2026-12-14 (ACCOUNTS-004 Cash Book — DMS invoice capture for Ajmer Road and Shahpura)

- Date: 2026-12-14
- Change summary: Branches can now take cash receipts from the daily DMS invoice upload instead of the Accounts desk. For such a branch (Ajmer Road, Shahpura) the cash book shows a "DMS invoice capture" tab: the branch's DMS invoices from its start date, Pending / Captured / Flagged / Cancelled / ₹0, last upload time and a warning when yesterday's sheet is missing. Capture splits the invoice into cash, UPI, card, bank and credit (up to ₹1 round-off; reference for non-cash); the cash part posts an automatic receipt with the branch's RCPT number. A wrong capture is voided with a reason (receipt reversed) and captured again. An invoice whose amount changes or is cancelled in a later sheet is flagged. The cash strip shows "Pending DMS capture". Admin picks the receipt source per branch in Settings. Users see only the branch of their employee location; Sitapura is unchanged.
- Impacted files: `supabase/migrations/20261223100000_cash_book_dms_capture_DBL_0219.sql` (+ checks, regression, rollback), `src/lib/api/cashBook.ts`, `src/pages/CashBookPage.tsx`, `src/pages/cashbook/CashBookDmsCapture.tsx`, `src/pages/cashbook/CashBookLedger.tsx`, `src/pages/cashbook/CashBookSettings.tsx`, `src/pages/cashbook/cashBook.css`.
- Data/schema change: Yes (DBL-0219, applied to production and verified 2026-12-14).
- Docs updated by: ACCOUNTS-004 (plan, DB_CHANGE_LEDGER).

## 2026-12-12 (ACCOUNTS-004 Cash Book — workspace layout, option A)

- Date: 2026-12-12
- Change summary: Cash Book page re-laid out as a workspace: a compact cash strip (cash in hand, holding-limit bar with Deposit / Send to head office, today's opening, received, paid out and bank/HO) and below it the ledger and reports beside a docked "New entry" panel (Expense, Salary / advance, Other receipt, Bank deposit, To head office). Forms no longer open as pop-ups and reset after each post for the next entry. The ledger opens on Today (Today / All dates switch, entry time under the date, type shown with the voucher). On phones the entry panel comes first. Report tabs keep their own period filter.
- Impacted files: `src/pages/CashBookPage.tsx`, `src/pages/cashbook/CashBookForms.tsx`, `src/pages/cashbook/CashBookLedger.tsx`, `src/pages/cashbook/cashBook.css`.
- Data/schema change: No.
- Docs updated by: ACCOUNTS-004.

## 2026-12-12 (ACCOUNTS-004 Cash Book — head office transfer, chart removed)

- Date: 2026-12-12
- Change summary: New "⇢ Cash to head office" action (when the bank is closed): posts a CNTR voucher with account HEAD OFFICE, the person carrying the cash, an optional HO receipt number and note; ledger, Excel and reports label it "To head office". The home "Bank deposits" tile and the ledger filter now read "Bank / head office". The daily closing balance chart is removed from the home screen.
- Impacted files: `src/pages/CashBookPage.tsx`, `src/pages/cashbook/CashBookForms.tsx`, `src/pages/cashbook/CashBookLedger.tsx`, `src/pages/cashbook/CashBookReports.tsx`, `src/pages/cashbook/cashBook.css`, `src/lib/api/cashBook.ts`.
- Data/schema change: No (uses the existing `cash_book_post_deposit` RPC).
- Docs updated by: ACCOUNTS-004.

## 2026-12-12 (DRIVER-001 Driver module — Phases 1–7)

- Date: 2026-12-12
- Change summary: Drivers get a pickup & drop module. Each booking leg becomes a `driver_trips` row that coordinators assign by employee code on Driver Management (live board, trip drawer with photos, signature and timeline). Drivers work their trips in the mobile app My Trips (duty on/off with KM, step-by-step with photos and customer signature, works offline). Service Booking and Service Advisor show trip chips and Ready for drop. Customers get WhatsApp updates at five moments (off until Meta approves the templates). Reports > Drivers adds trips per driver / day, on-time %, pickup and drop time, duty KM, cancellations, missing proof and a payroll incentive input export; drivers see their own month on mobile from the same calculation. Cutover: the apps no longer match drivers by name; `service_bookings.driver_name` is still written for legacy screens and mapped to the employee code by the database.
- Impacted files: migrations `20261211210000_driver_module_DBL_0197`, `20261211220000_driver_trip_badges_DBL_0198`, `20261211230000_driver_trip_whatsapp_DBL_0199`, `20261212100000_driver_trip_report_DBL_0201` (+ checks, rollbacks); `supabase/functions/driver-trip-notify/`; `src/pages/DriverManagementPage.tsx`, `src/components/driver/*`, `src/lib/driverTrip*.ts`, `src/lib/api/driverTrip*.ts`, `src/pages/reports/drivers/*`, `src/pages/ReportsPage.tsx`, `src/App.tsx`; `mobile/src/app/(tabs)/driver-tasks.tsx`, `mobile/src/app/driver-trips/[id].tsx`, `mobile/src/lib/driverTrip*.ts`, `mobile/src/lib/api/driverTrips.ts`; `scripts/driver-trip-status.harness.ts`.
- Data/schema change: Yes (DBL-0197, DBL-0198 driver trip badges, DBL-0199 and DBL-0201 applied to production and verified 2026-12-11/12).
- Docs updated by: DRIVER-001 (`MODULE_ROUTE_CONTRACT.md`, `CURRENT_STATE.md`, plan doc).

## 2026-12-11 (ACCOUNTS-004 Cash Book — add / remove branches, starting voucher series)

- Date: 2026-12-11
- Change summary: Cash Book Settings gains "+ Add branch" (name, opening cash, opening date, start date, holding limit, bank, and a starting prefix / number / zero padding per voucher type with a first-voucher preview) and "Remove branch" (only while the branch has no entries; type the name and give a reason). Branches with history are stopped with Active instead.
- Impacted files: `supabase/migrations/20261211230000_cash_book_branch_admin_DBL_0200.sql`, its checks, regression and rollback; `src/pages/cashbook/CashBookSettings.tsx`, `src/pages/cashbook/CashBookForms.tsx`, `src/pages/cashbook/cashBook.css`, `src/lib/api/cashBook.ts`, `src/lib/cashBook/core.ts`, `scripts/cash-book.harness.ts`.
- Data/schema change: Yes (DBL-0200 applied to production 2026-12-11 and verified: checks all true, function hashes identical to the tested build).
- Docs updated by: ACCOUNTS-004.

## 2026-12-11 (ACCOUNTS-004 Cash Book module)

- Date: 2026-12-11
- Change summary: Cash Book under Accounts (`/cash-book`): live cash in hand per branch, auto cash receipts from Accounts (mechanical + bodyshop), other receipts, expenses with vehicle validation, salary / staff advances integrated with Payroll, bank deposits, ledger / day book / heads / staff / vehicle reports, admin settings (branch, voucher series, masters, backfill, Tally import). Payroll recompute counts cash-book recoveries.
- Impacted files: migrations `20261211220000`, `20261211220500`, `20261211221000`, `20261211221500`; `supabase/sql_checks/20261211220000_cash_book_DBL_0198_checks.sql`, regression and rollback; `src/pages/CashBookPage.tsx`, `src/pages/cashbook/*`, `src/lib/api/cashBook.ts`, `src/lib/cashBook/core.ts`, `src/lib/api/payroll.ts`, `src/App.tsx`, `src/lib/nav/navCatalog.ts`, `scripts/cash-book.harness.ts`.
- Data/schema change: Yes (DBL-0198 applied to production 2026-12-11 and verified; DBL number moved from 0197 because `driver_module_DBL_0197` was applied the same day).
- Docs updated by: ACCOUNTS-004.

## 2026-12-09 (BODYSHOP-INS-RECON-001 — DBL-0179c ledger + monitoring GO)

- Date: 2026-12-09
- Change summary: Production governed reversal of duplicate TDS settlement lines 3874/3869/3873 (₹1,984.40); audit reversals 3879–3881; post-checks + 0179d separate-tranche regression on prod. Financial safety **GO** for Dot 15‑min monitoring and full historical recovery (interpreted-keys batch remains matcher-only per 0179d).
- Impacted files: `sql_governed/20261209210000_DBL_0179c_ledger_correction_APPROVAL_REQUIRED.sql`, `sql_checks/20261209211500_*`, `sql_checks/20261209212000_*`, closure + ledger plan, DB_CHANGE_LEDGER DBL-0179c.
- Data/schema change: Yes (prod ledger correction executed).
- Docs updated by: Cursor Agent.

## 2026-12-09 (BODYSHOP-INS-RECON-001 — DBL-0179c/d financial safety)

- Date: 2026-12-09
- Change summary: Engine TDS corroboration vs postable payment advice (`0179c`/`0179d`); batch `sync_bodyshop_insurance_recon_interpreted_keys` no longer triggers ledger auto-sync; governed reversal plan for ₹1,984.40 duplicate TDS (lines 3874/3869/3873). Dot still stores all mailbox facts including repeated TDS across mails.
- Impacted files: migrations `20261209203000`, `20261209210000`, sql_checks, `sql_governed/*_APPROVAL_REQUIRED.sql`, ledger correction plan, recovery/integration doc fixes.
- Data/schema change: Yes (prod functions applied).
- Docs updated by: Cursor Agent.

## 2026-12-09 (BODYSHOP-INS-RECON-001 — DBL-0179 Dot / engine boundary)

- Date: 2026-12-09
- Change summary: Restore Dot capture vs Techwheels interpretation: `mailbox_evidence` ingest, `extracted_payment` engine sums, duplicate enrich, mailbox+advisory dedup, GST unknown vs `confirmed_zero` (`0179b`). MCP redeployed; Recovery mail timeline for deferred-GST exceptions; standalone Dot ops + historical recovery docs.
- Impacted files: migrations `20261209183000`, `20261209190000`, `insurance-recon-mcp`, `insuranceReconAudit.ts`, Dot evidence docs, DB_CHANGE_LEDGER DBL-0179 VERIFIED.
- Data/schema change: Yes (prod applied).
- Docs updated by: Cursor Agent.

## 2026-12-06 (Payroll — October 2026 historical finalize)

- Date: 2026-12-06
- Change summary: October 2026 finalized on production without recomputing saved `payroll_entries` (actor `payroll-historical-correction/2026-12-06/preserve-snapshot`). Resolved authorized ₹10,000 advance recovery to `PBS_3000840` (no literal `BPS` code in Employee Master); cancelled duplicate advance `#147` to avoid double November recovery on `#144`. App: `finalizePayrollMonth` accepts `preserveSavedSnapshot`; Payroll Processing adds **Lock saved snapshot…** (skips recompute; does not disable the standard Not in Payroll–gated finalize path).
- Impacted files: `src/lib/api/payroll.ts`, `src/pages/payroll/PayrollProcessingTab.tsx`, `local_folder/evidence/PAYROLL_OCT_2026_HISTORICAL_FINALIZE_2026-12-06.json`, `local_folder/evidence/payroll_2026-10_pre_finalize_snapshot_2026-12-06.csv`, this log.
- Data/schema change: Yes (prod payroll_months, advance schedules/status; no migration).
- Docs updated by: Cursor Agent.

## 2026-12-04 (BODYSHOP-INS-RECON-001 — W3c Phase B started)

- Date: 2026-12-04
- Change summary: Phase B clock started 13:25:39 IST; Filter Insurance Emails baseline ingest **event 158** (Bajaj, `chatgpt_dot`). Monitor script `w3c-phase-b-monitor.mjs`; DBL-0117 excludes smoke from ingest health KPIs. W3c **not resolved**.
- Impacted files: `BODYSHOP-INS-RECON-001_W3C_PHASE_B_EVIDENCE.md`, `20261204133000_insurance_recon_ingest_health_exclude_w3c_smoke.sql`, `w3c-phase-b-monitor.mjs`, tracker, DB_CHANGE_LEDGER.
- Data/schema change: Yes (DBL-0117 applied prod).
- Docs updated by: Cursor Agent.

## 2026-12-04 (BODYSHOP-INS-RECON-001 — W3c Phase A OAuth refresh)

- Date: 2026-12-04
- Change summary: W3c Phase A **verified on production** after edge deploy (run 47291026883 + token rotation): refresh_token grant, offline_access, PKCE code path, rotation, concurrent refresh, audit logging. Vercel ingest health panel live. Phase B (72h Dot) **not started** — operator one-time reconnect required. W3c **not resolved**.
- Impacted files: `20261204120000_insurance_recon_oauth_refresh_tokens.sql`, `dotReconOAuth*.ts`, `insurance-recon-dot-oauth`, `InsuranceReconIngestHealthPanel.tsx`, W3c evidence docs, DB_CHANGE_LEDGER.
- Data/schema change: Yes (DBL-0114 applied prod).
- Docs updated by: Cursor Agent.

## 2026-12-03 (BODYSHOP-QUEUE-RULES-v2 — production activation)

- Date: 2026-12-03
- Change summary: Single operational stage authority on production (DBL-0114/0115/0116): exclusive projection, SQL resolver, reconcile regress, customer `operational_stage`, DB future-stage write guard, batched backfill of 1184 active cards. Web/mobile operational-stage queues and write guards published to main (2026-12-03); `full_metadata.sql` refreshed post-apply.
- Impacted files: migrations `20261203150000`–`20261203170200`, `bodyshopOperationalStage.ts`, `bodyshopOperationalWriteGuard.ts`, `BodyshopRepairPage.tsx`, `bodyshopRepair.ts`, mobile `bodyshop-repair.tsx`, `scripts/bodyshop_v2_backfill_batch.sh`, `scripts/bodyshop_v2_prod_verification.sql`, DB_CHANGE_LEDGER (DBL-0114–0116).
- Data/schema change: Yes (prod Supabase `jmdndcphkmaljhwgzqxq`).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — ChatGPT health evidence + W5 recon gap UI)

- Date: 2026-12-02
- Change summary: Recorded ChatGPT plugin `dotIngestHealth` (`G2_CONNECTIVITY_EVIDENCE.md`, plan task 1.5.2e.1) separate from Dot chat G2 (1.5.2f). Shipped read-only `InsuranceReconGapPanel` on Bodyshop Recovery (Task 3.2); no auto-ledger post.
- Impacted files: `InsuranceReconGapPanel.tsx`, `BodyshopRecoveryPage.tsx`, `insuranceReconAudit.ts`, `App.css`, reconciliation plan, `IMPLEMENTATION_TRACKER.md`, this log.
- Data/schema change: No.
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — W3 plugin connected + W4.3 aliases + audit lib)

- Date: 2026-12-02
- Change summary: Plan/tracker sync; DBL-0109 insurer aliases applied; `insuranceReconAudit.ts` + audit export script; MCP OAuth connect documented.
- Impacted files: reconciliation plan, IMPLEMENTATION_TRACKER, DB_CHANGE_LEDGER, migration `20261202193000`, this log.
- Data/schema change: Yes (DBL-0109 prod).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — Dot capability verification memo)

- Date: 2026-12-02
- Change summary: Documented that Dot ≠ Custom GPT OpenAPI Actions; `client_credentials` unconfirmed for Dot; W3 backend paused pending G1/G2 pilot. No code changes.
- Impacted files: `BODYSHOP-INS-RECON-001_DOT_CAPABILITY_VERIFICATION.md`, Dot integration + plan tracker, this log.
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — ingest secret rotation + Dot OAuth model)

- Date: 2026-12-02
- Change summary: Rotated `DOT_INGEST_SECRET` (prior value treated as compromised). Docs: Dot must not store raw key; W3 OAuth Action/plugin path; secret only on Techwheels backend.
- Impacted files: `BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md`, reconciliation plan, `.env.example`, this log.
- Data/schema change: Edge secret value only (not in git).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — Wave W4 DBL-0108 applied prod)

- Date: 2026-12-02
- Change summary: Applied matcher migration `20261202190000_insurance_recon_matcher.sql` on production; sql_checks + practical PASS; `full_metadata.sql` refreshed; DBL-0108 ledger APPLIED.
- Impacted files: `supabase/migrations/20261202190000_insurance_recon_matcher.sql`, `supabase/sql_checks/20261202190000_*`, `DB_CHANGE_LEDGER.md`, plan activity tracker, `supabase/backups/full_metadata.sql`, this log.
- Data/schema change: Yes (production functions + ingest refresh hook).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — Wave W1 DBL-0107 migration authored)

- Date: 2026-12-02
- Change summary: Added migration `20261202180000_insurance_recon_staging.sql` and sql_checks; DBL-0107 PROPOSED. Production apply pending operator.
- Impacted files: `supabase/migrations/20261202180000_insurance_recon_staging.sql`, `supabase/sql_checks/20261202180000_insurance_recon_staging_checks.sql`, `DB_CHANGE_LEDGER.md`, plan activity tracker, this log.
- Data/schema change: Not applied to production until operator runs migration (PROPOSED).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — activity tracker + prod waves)

- Date: 2026-12-02
- Change summary: Plan now drives prod-only waves W0–W6, tracker maintenance rules (no drift), table activity tracker with current W0 state; IMPLEMENTATION_TRACKER set to IP.
- Impacted files: `BODYSHOP-INS-RECON-001_MAILBOX_INSURANCE_RECONCILIATION_PLAN_2026-12-02.md`, `IMPLEMENTATION_TRACKER.md`, `INDEX.md`, this log.
- Business logic change: No.
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 — realtime Dot path + prompts)

- Date: 2026-12-02
- Change summary: Extended BODYSHOP-INS-RECON-001 so primary ingest is realtime ChatGPT Dot → API per mail (Path B); Excel upload remains fallback. Added Dot custom instructions, operator prompts, and JSON API contract; event-grain staging and Phase 1.5 tasks.
- Impacted files: `docs/Implementation_plans/webversion/categories/bodyshop/active/BODYSHOP-INS-RECON-001_MAILBOX_INSURANCE_RECONCILIATION_PLAN_2026-12-02.md`, `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_INTEGRATION.md`, `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_TEST_MATRIX.md`, `docs/Implementation_plans/webversion/INDEX.md`, `docs/Implementation_plans/webversion/IMPLEMENTATION_TRACKER.md`, this log.
- Business logic change: No (documentation only).
- RBAC/RLS change: No (proposed staging RLS described in plan; not implemented).
- Data/schema change: No (DBL-0107 / DBL-0108 proposed in plan; ledger rows not added until implementation).
- Docs updated by: Cursor Agent.

## 2026-12-02 (BODYSHOP-INS-RECON-001 mailbox insurance reconciliation plan — initial)

- Date: 2026-12-02
- Change summary: Initial implementation plan for insurance reconciliation staging, matcher, and Recovery import assist (superseded for ingest authority by realtime Dot section above).
- Impacted files: (same plan + test matrix + tracker; see entry above for current scope).
- Business logic change: No (documentation only).
- RBAC/RLS change: No (proposed staging RLS described in plan; not implemented).
- Data/schema change: No (DBL-0107 / DBL-0108 proposed in plan; ledger rows not added until implementation).
- Docs updated by: Cursor Agent.

## 2026-11-27 (Post Service Feedback — genuine 10-star rating migration, DBL-0106)

- Date: 2026-11-27
- Change summary: Converted the Post Service Feedback (PSF) module from 5-star storage / display-only doubling to a genuine 1–10 integer rating system across database schema, idempotent historical migration (`1→2, 2→4, 3→6, 4→8, 5→10`), non-atomic cutover safety trigger (`trg_psf_guard_legacy_scale_transition`), two-regime lossless recovery strategy, WhatsApp Meta Flow v2 JSON, Edge Functions (`wa-post-service-feedback`, `wa-webhook`, `_shared/psfRating.ts` with `resolvePsfWebhookTarget` exact `context.id` correlation, scale-conflict rejection, already-rated non-spillover, and ambiguity retention in `wa_messages`), and both PSF web dashboards (`PostServiceFeedbackCREPage.tsx`, `PostServiceFeedbackPage.tsx`). Replaced display-only doubling (`×2`) and CRE halving with direct 1–10 storage and new thresholds (`1–4` Poor/Red, `5–7` Average/Amber → Needs Follow-up `≤7★`; `8–10` Positive/Green → Positive `≥8★` + Google Review link).
- Impacted files: `supabase/migrations/20261127140000_post_service_feedback_ten_star_rating.sql`, `supabase/sql_checks/20261127140000_post_service_feedback_ten_star_rating_checks.sql`, `supabase/sql_checks/20261127140000_post_service_feedback_ten_star_rating_practical.sql`, `supabase/functions/_shared/psfRating.ts`, `supabase/functions/wa-post-service-feedback/index.ts`, `supabase/functions/wa-webhook/index.ts`, `src/lib/postServiceFeedbackDisplay.ts`, `src/components/postServiceFeedback/PsfStars.tsx`, `src/pages/PostServiceFeedbackCREPage.tsx`, `src/pages/PostServiceFeedbackPage.tsx`, `scripts/psf-rating-migration.harness.ts`, `package.json`, `docs/web/cross-cutting/wa_templates/reference/post_service_feedback_10star_flow.json`, `docs/web/cross-cutting/wa_templates/reference/post_service_feedback_wa.md`, `docs/web/cross-cutting/wa_templates/README.md`, `docs/shared/reference/DB_CHANGE_LEDGER.md`, `docs/shared/reference/CURRENT_STATE.md`, `docs/Implementation_plans/webversion/categories/operations/active/OPS-PSF-BOT-001_POST_FEEDBACK_BOT_ROUTING_PLAN_2026-09-11.md`, this log.
- Business logic change: Yes (genuine 1–10 PSF scale; 1–7 Needs Follow-up incl. 7, 8–10 Positive, Google Review link at ≥8, red/amber/green tiers; legacy 5-star transition).
- Function-level contract change: Yes (`psf_set_cre_rating` validates 1–10; `psf_get_today_productivity`, `post_service_feedback_cre_due_today`, `insert_post_feedback_bot_from_message`, and `trg_route_eligible_post_feedback_to_bot` updated to `<=7` / `>=8`; `PsfStars` prop renamed `rating`).
- RBAC/RLS change: No (existing `post_service_feedback_cre` / `auto_service_reminder` / admin policies and RPC permission gates preserved unchanged).
- Data/schema change: Yes (`DBL-0106`, status `PROPOSED` — verified on isolated local PostgreSQL 17; NOT applied to production; coordinated cutover required with Edge Function + web deploy + Meta Flow publish).
- Web-Mobile Parity: No mobile PSF CRE screens exist in `mobile/src/` (`mobile/src/app/(customer)/feedback.tsx` is the separate Customer Portal review screen writing `customer_portal_feedback` to `post_feedback_bot_data`, intentionally left unchanged as an unrelated module).
- Docs updated by: Antigravity Agent.

## 2026-11-26 (ACCOUNTS-003 "Not in Payroll")

- Date: 2026-11-26
- Change summary: Payroll lists calculated earnings it does not include, with reason and action; exclusions need a reason; finalize is blocked in the screen while items are open; the P&L warns without deducting.
- Impacted files: `src/lib/payroll/notInPayroll.ts`, `src/lib/api/payrollExceptions.ts`, Payroll Processing screen, `src/lib/bodyshopMonthlyEarnings.ts` and `src/lib/payroll/variableEarnings.ts` (report uncoded earnings; totals unchanged), P&L warning, migration `20261126180000` (DBL-0105).
- Business logic change: Yes (new finalize pre-check). Pay calculation unchanged.
- RBAC/RLS change: Yes (policies on the new table).
- Data/schema change: Yes (DBL-0105 applied and verified 2026-11-26).
- Mobile: no impact.
- Docs updated by: ACCOUNTS-003.

## 2026-11-26 (ACCOUNTS-003 Phase 1 and salary rebuild)

- Date: 2026-11-26
- Change summary: P&L gains individual expense entries with history, repeating expenses with monthly confirmation, and a salary figure that reuses Payroll: finalized results, otherwise a live admin-only calculation with Payroll's own rules (nothing saved), otherwise a labelled earlier or draft figure.
- Impacted files: `src/lib/pnl/**`, `src/lib/api/pnl.ts`, `src/lib/api/pnlSalary.ts`, `src/lib/payroll/monthCalculation.ts`, `src/lib/api/payroll.ts` (recompute now calls the shared function), `src/pages/reports/pnl/**`, migration `20261126150000` (DBL-0104).
- Business logic change: Yes (P&L salary and expense rules). Payroll results unchanged (rules moved to a shared function).
- Function-level contract change: Yes (new shared `computeEmployeeMonth`).
- RBAC/RLS change: Yes (policies on three new tables; old P&L grid table made read-only). Payroll access unchanged.
- Data/schema change: Yes (see DBL-0104 for applied status).
- Mobile: no impact.
- Docs updated by: ACCOUNTS-003.

## 2026-11-26 (ACCOUNTS-003 Profit & Loss report)

- Date: 2026-11-26
- Change summary: Added Reports -> Profit & Loss (statement and monthly expense entry). Profit = labour margin (default 100%) + parts margin (default 9%) on job-card revenue excluding estimated GST, less monthly expenses and Payroll totals.
- Impacted files: `src/pages/reports/pnl/**`, `src/lib/pnl/**`, `src/lib/api/pnl.ts`, Reports navigation, migration `20261126120000` (DBL-0103).
- Business logic change: Yes (new management P&L). Existing reports unchanged.
- Function-level contract change: Yes (new RPC `pnl_payroll_cost`).
- RBAC/RLS change: Yes (new module `pnl_report`; admins granted automatically). Existing access unchanged.
- Data/schema change: Yes (three new tables; applied to production and verified 2026-11-26).
- Mobile: no impact.
- Docs updated by: ACCOUNTS-003.

## 2026-11-26 (ACCOUNTS-002 governed documentation consolidation)

- Date: 2026-11-26
- Change summary: Documentation-only transaction synchronizing ACCOUNTS-002 authorities: implementation plan (report inventory, activity statuses, chronology), decision log (G1 documentation note), test matrix (§7–§8 production gaps), evidence index (EV-063–EV-067), report catalogue CSV (Performance registered), report lineage (LIN-R2b, operational labelling), business functionality before/after report preserved in evidence, web INDEX and cross-plan pointers (ACCOUNTS-001, BUSY-001). No application, migration, or database changes.
- Impacted files: `docs/Implementation_plans/webversion/categories/accounts/**`, `docs/Implementation_plans/webversion/INDEX.md`, ACCOUNTS-001 and BUSY-001 plan headers, this log.
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No (DBL-0101/0102 remain PROPOSED unapplied)
- Data/schema change: No
- Docs updated by: ACCOUNTS-002 documentation consolidation.

## 2026-11-26 (consolidation into main; main-centered, risk-based publication)

- Date: 2026-11-26
- Change summary: At the user's instruction, merged the shared governance and ACCOUNTS-002 branches into `main`. Replaced blanket independent review with risk-based approval: routine changes publish on docs validation and a successful build; high-risk paths need a recorded independent review or explicit user approval bound to file content. Unapplied migrations with a truthful ledger status no longer block publication; the metadata snapshot is verified against its manifest. Replaced the integration-branch model with main-centered development. Added a default-EDP eligibility guard (web and mobile). Publication harness: 33 scenarios. `publish:safe` now merges new upstream commits only when there are any and never rebases (the unconditional `pull --rebase` failed on the consolidated merge history; aborted, nothing pushed).
- Consolidation evidence: merge commit `31fd5b0a` (`governance/shared-sync` `a8e1323f` + `integration/accounts-002` `7f2c2a2b`); five merge conflicts resolved (ledger, Transaction Framework branch text, change log, publication harness, disposition rewritten in follow-up commits `59e25ff6` and `779fb2f4`). Branch tips retain zero commits not reachable from `main` (safe cleanup only with user agreement; not done here). `stash@{0}` (June stash) preserved. Publication series ending at `779fb2f4` (`origin/main` synchronized). Web production deploy reported for that publication as Vercel deployment `8074668703`; prior production baseline reference `ba49fac2`. No database migration apply; no mobile OTA in this workstream.
- Impacted files: `.instructions.md`, Transaction Framework, `publish_readiness_check.mjs`, `git-safe-publish.sh`, publication harness, default-EDP modules and floor screens, ACCOUNTS-002 and BODYSHOP-STAGE-002 plans, publication disposition.
- Business logic change: Yes (default-EDP eligibility guard; ACCOUNTS-002 features now on main).
- Function-level contract change: Yes (publication gate rules; approval record status `user_approved`).
- RBAC/RLS change: No (DBL-0101 and DBL-0102 remain unapplied)
- Data/schema change: No
- Docs updated by: consolidation.

## 2026-11-26 (correction: mobile default-EDP containment failed)

- Date: 2026-11-26
- Change summary: Documentation only. Republishing mobile update `ddbe8372` (as `d7098e02`) did not contain the all-branch default-EDP defect: both contain it. It has been published since at least 2026-11-24 06:50 UTC. Neither is a rollback target. EAS commit labels do not establish bundle contents. The user will release the corrected mobile OTA separately. Details: BODYSHOP-STAGE-002.
- Impacted files: BODYSHOP-STAGE-002, this log.
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No (the mobile update republish is recorded above; no database change)
- Docs updated by: incident correction.

## 2026-11-26 (Bodyshop release corrections and publication workflow fix)

- Date: 2026-11-26
- Change summary: Default EDP after Re-Inspection limited to Sitapura job cards on web and mobile (user-approved). ₹0 admin waiver kept as built and verified in isolation. `publish:safe` no longer commits regenerated validator reports; a completed review is now bound to the reviewed file content (`reviewed_content_sha256`) and must cover every in-scope file of its category; main must track origin/main. Publication harness extended to 25 scenarios (14 readiness, 11 end-to-end against a dummy remote with simulated approvals). Correction: the earlier statement that `publish:safe` would publish `main` from another branch was wrong; it already refused other branches.
- Impacted files: `defaultEdpAfterRi.ts` (web, mobile), `BodyshopFloorPage.tsx`, mobile `bodyshop-floor.tsx`, Bodyshop harnesses, `git-safe-publish.sh`, `publish_readiness_check.mjs`, publication harness, Transaction Framework, BODYSHOP-STAGE-002.
- Business logic change: Yes (default EDP branch rule).
- Function-level contract change: Yes (`shouldAutoAssignDefaultEdpAfterRi(slot, branch)`; review record fields).
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: Bodyshop and publication corrections.

## 2026-11-25 (shared governance and publication validation sync)

- Date: 2026-11-25
- Change summary: Brought the completed, workstream-independent governance and validation to `main`: Autonomous Workstream Completion and temporary integration-branch rules (`.instructions.md` Section 11, Transaction Framework), plan creation is not implementation approval (task contracts), post-rebaseline database governance (DATABASE_TRUTH, DB_CHANGE_PROTOCOL, DB_TRUTH_PROTOCOL, ledger policy, update template), corrected publication validation (merge-base outgoing set, strict range evidence, one database blocker per ledger row, TypeScript harness classification, ledger-coverage health check) with its fixture harness, and two behaviour-preserving build corrections (`isBillingRecordedForWaiver` re-export; type narrowing in `BodyshopFloorPage`).
- Impacted files: see the commit; no application features, migrations, permissions or Finance reports.

## 2026-11-25 (ACCOUNTS-002 continued implementation and publication validation corrections)

- Date: 2026-11-25
- Change summary: Corrected publication validation (outgoing set is merge-base..HEAD; working-tree impact reports no longer accepted for unpushed scope; range reports must match the current HEAD and merge-base SHAs and file set; behind/diverged and uncommitted-plus-unpushed states block; `scripts/*.harness.ts` classified as automation scripts) with a 14-scenario isolated-git harness (`npm run test:publish-readiness`). Added report catalogue defaults (`src/pages/reports/reportCatalogue.ts`) and a harness. Recorded the designated-administrator exception and deferrals (PD-21, PD-23, PD-24, PD-25), PD-26, and the finalized automatic financial-year design (design only, not implemented). Added unapproved dependency proposals to BUSY-001 and ACCOUNTS-001.
- Impacted files: `scripts/publish_readiness_check.mjs`, `scripts/repo_change_impact.mjs`, `scripts/publish-readiness.harness.mjs`, `scripts/report-catalogue.harness.ts`, `package.json`, `src/pages/reports/index.ts`, `src/pages/reports/reportCatalogue.ts`, ACCOUNTS-002 plan and evidence, BUSY-001 and ACCOUNTS-001 plans, `ADMIN_BYPASS_RLS_GOVERNANCE.md`, publication readiness disposition.
- Business logic change: No (report metadata only; validation tooling corrected).
- Function-level contract change: No
- RBAC/RLS change: No (administrator exception documented, existing behaviour preserved)
- Data/schema change: No
- Docs updated by: ACCOUNTS-002 continued implementation.

## 2026-11-25 (ACCOUNTS-002 documentation reconciliation)

- Date: 2026-11-25
- Change summary: Documentation only. Reconciled the ACCOUNTS-002 implementation record: implementation by commit, approved decisions compared with what was achieved (PD-17 recorded as not fully satisfied because of the platform administrator bypass and the default module grants; PD-18 preservation is not revenue completeness; PD-19 read paths), completion levels, publication blockers with their origin, cross-plan dependencies, consolidated decision register (PD-20, PD-02/03/16, PD-11, PD-21 to PD-25), financial accuracy evidence kept separate from synthetic figures, validation limits, and DBL-0101/0102 lifecycle stages. Added the change-set disposition record with every review pending. No application, database or migration behaviour changed.
- Impacted files: ACCOUNTS-002 plan and evidence files, `docs/shared/reference/DB_CHANGE_LEDGER.md` (evidence text of DBL-0101 and DBL-0102 only), `docs/shared/evidence/publication_readiness_disposition.json`.
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: governance synchronization.

- Docs updated by: ACCOUNTS-002 documentation reconciliation.

## 2026-11-25 (ACCOUNTS-002 implementation, local)

- Date: 2026-11-25
- Change summary: Approved phased implementation of ACCOUNTS-002 (local, verified on an isolated scratch database with synthetic data; nothing applied to any governed environment, published or deployed). Added migrations `20261125140000` (finance and warranty table access by module and branch, explicit `finance_all_branches` right, employee bank-field protection with two RPCs) and `20261125141000` (preserve invoices replaced by an import), both PROPOSED as DBL-0101 and DBL-0102. Application: invoice-level revenue with actual GST and a Finance report, a report row-cap notice, `canonicalReportBranch` with an Unmapped bucket, a read-only payroll Cost Summary tab, and employee bank loaders moved to the gated RPC. Financial-year handling is design only. Activities owned by ACCOUNTS-001 and BUSY-001 are not implemented.
- Impacted files: see ACCOUNTS-002 evidence EV-051, EV-053, EV-056; `src/lib/api/employeeBank.ts`, `payroll.ts`, `SettingsPage.tsx`, `SATrackerPage.tsx`, `reportQueries.ts`, `ReportsPage.tsx`, `branches.ts`; ledger DBL-0101, DBL-0102.
- Business logic change: Yes: new invoice-level revenue basis (additive report; existing reports unchanged); report row-cap notice.
- Function-level contract change: Yes: `employee_master` bank columns are no longer selectable; read them with `get_employee_bank_details`, write them with `set_employee_bank_details` (admin) once DBL-0101 is applied.
- RBAC/RLS change: Proposed only (DBL-0101, DBL-0102); release prerequisites listed in the plan.
- Data/schema change: Proposed only; no database was changed.
- Docs updated by: ACCOUNTS-002 implementation.

## 2026-11-25 (ACCOUNTS-002 readiness verification)

- Date: 2026-11-25
- Change summary: Documentation-only. Completed implementation-readiness verification for ACCOUNTS-002 using an isolated scratch PostgreSQL restored from the committed schema snapshot with synthetic data, plus execution of the repository's revenue and payroll functions on synthetic inputs. Added the readiness matrix, scope statement, finance decision package (PD-17 to PD-20, options and recommendations), runtime findings G-13 to G-17 and new tests ST-24 to ST-27. The plan stays Proposed with implementation NS awaiting explicit approval.
- Impacted files: ACCOUNTS-002 plan and its evidence files (test matrix, decision log, fit-gap, lineage, evidence index), web INDEX and tracker row text.
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No (gaps verified, not changed)
- Data/schema change: No (no production access; scratch database destroyed)
- Docs updated by: ACCOUNTS-002 readiness verification.

## 2026-11-25 (autonomous workstream completion and database governance closure)

- Date: 2026-11-25
- Change summary: Added `.instructions.md` Section 11 (Autonomous Workstream Completion: autonomous execution, planning authorization distinct from implementation approval, decision boundaries, safe commits, publication separation, existing independent-review requirements, vendor neutrality, stop rule) with one-line pointers in the transaction framework and two task contracts. Closed remaining database-governance review points: removed two active instructions that still told agents to use `exec_success_migrations/` (complaints test guide; VEHICLE-PICKUP-001 task 1.9 and file table), clarified the 88-of-104 / 88-of-105 historical populations, and added a recorded historical inventory (105 files, 88 unmatched) to the ledger boundary rule so the advisory health audit detects out-of-order migrations added at or below the boundary.
- Impacted files: `.instructions.md`, `docs/shared/reference/catalog/task_library/TRANSACTION_FRAMEWORK.md`, `FEATURE_IMPLEMENTATION_TASK_CONTRACT.md`, `IMPLEMENTATION_PLAN_TASK_CONTRACT.md`, `DB_CHANGE_LEDGER.md`, `scripts/repo_health_audit.mjs`, the complaints test guide, the VEHICLE-PICKUP-001 plan.
- Business logic change: No
- Function-level contract change: Health audit `checks.ledger_coverage` gains `historical_recorded` and `historical_growth`; advisory only.
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: autonomous workstream governance and database governance closure.

## 2026-11-25 (database governance alignment)

- Date: 2026-11-25
- Change summary: Aligned database governance with the post-rebaseline operating model. Migrations stay in `supabase/migrations/` after execution; the promotion window, `execution_promotion_log.md`, `exec_success_migrations/` and `promote_verified_migration.sh` are marked historical and tied to the full-database dump (artifacts preserved). Evidence terms and one change lifecycle defined in `DATABASE_TRUTH.md`. Ledger policy: one row per approved change set with a prospective boundary (`20261123120000`), historical coverage recorded (88 of 104 post-baseline migrations unmatched at audit time, no back-fill), stale header corrected, DBL-0098/0099/0100 snapshot representation recorded without changing statuses. The repo health audit gained an advisory ledger-coverage check that reuses the publish-readiness matching rule.
- Impacted files: `DATABASE_TRUTH.md`, `DB_CHANGE_PROTOCOL.md`, `DB_TRUTH_PROTOCOL.md`, `DB_CHANGE_LEDGER.md`, `DATABASE_CHANGE_TASK_CONTRACT.md`, `UPDATE_TEMPLATE.md`, `scripts/repo_health_audit.mjs`, `scripts/publish_readiness_check.mjs` (export + direct-run guard only).
- Business logic change: No
- Function-level contract change: Advisory health audit gains `checks.ledger_coverage`; `publish_readiness_check.mjs` exports `findLedgerRowsForFile` and runs `main()` only when executed directly. Gate behavior unchanged (verified by identical output before/after).
- RBAC/RLS change: No
- Data/schema change: No (no database access; no backup script changed)
- Docs updated by: database governance reconciliation.

## 2026-11-25

- Date: 2026-11-25
- Change summary: Documentation-only promotion of the Service finance-reporting audit (expenses, revenue, reports) into the governed plan ACCOUNTS-002 and its accounts evidence files. The audit is static only; no runtime check was run and no implementation has started. Registered in the web plans index and tracker; cross-reference lines added to ACCOUNTS-001 and BUSY-001.
- Impacted files: `docs/Implementation_plans/webversion/categories/accounts/active/ACCOUNTS-002_*`, `docs/Implementation_plans/webversion/categories/accounts/evidence/ACCOUNTS-002_*`, web `INDEX.md` and `IMPLEMENTATION_TRACKER.md`, root tracker last-sync date, ACCOUNTS-001 and BUSY-001 plan headers.
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No (access hardening is proposed in ACCOUNTS-002 Phase 3, not applied)
- Data/schema change: No
- Docs updated by: ACCOUNTS-002 audit promotion.

## 2026-10-01

- Date: 2026-10-01
- Change summary: DBL-0091 production apply evidence recorded after PR #28 merge. Paired structural checks confirm the live `update_reception_entry` function is SECURITY DEFINER, contains dedicated Reception location authorization for the existing entry and selected SA, preserves dealer-scoped fallback, and still requires Reception MODIFY. Practical edit UAT remains pending before VERIFIED.
- Impacted files: DB change ledger, RECEPTION-003 plan/index/tracker.
- Business logic change: No new logic in this documentation-only transaction; records production application of the already-merged DBL-0091 function change.
- Function-level contract change: No new change; applied contract verified structurally.
- RBAC/RLS change: No new change.
- Data/schema change: No new change.
- Docs updated by: RECEPTION-003 DBL-0091 production evidence intake.

- Date: 2026-10-01
- Change summary: Proposed DBL-0091 to align Reception edit authorization with RECEPTION-003 location-scoped visibility. Dedicated receptionist identities with Reception MODIFY may edit only rows in their single active Employee Master location and may assign only Service Advisors resolving to that same location. Admin bypass and the existing dealer-scoped fallback for non-dedicated Reception-capable users are preserved.
- Impacted files: `supabase/migrations/20261001133000_reception_location_scoped_edit.sql`, paired SQL checks, RECEPTION-003 plan/index/tracker, DB ledger, shared Reception truth docs.
- Business logic change: Yes — dedicated Reception edit scope changes from row dealer-code authorization to the already-established Reception location contract.
- Function-level contract change: Yes — `update_reception_entry()` gains dedicated Reception location authorization.
- RBAC/RLS change: Function-level authorization change only; module MODIFY remains required, admin bypass remains, and no table RLS policy/grant is changed.
- Data/schema change: Function replacement only; no table/column/index/data rewrite.
- Docs updated by: RECEPTION-003 DBL-0091 remediation.

Tracks documentation-sync updates for business logic, architecture, and access control.

## 2026-09-30

- Date: 2026-09-30
- Change summary: Repaired a pre-existing CI lint blocker in `CustomerPortalPage.tsx` found while validating RECEPTION-003. Replaced the `vehicle as any` argument to `getDirectAdvisorOrWorkshopPhone()` with a typed object containing the same advisor-name fields used by that lookup.
- Impacted files: `src/pages/CustomerPortalPage.tsx`
- Business logic change: No — advisor/workshop phone resolution behavior is unchanged for the CustomerVehicle fields available at that call site.
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: RECEPTION-003 validation prerequisite repair.

- Date: 2026-09-30
- Change summary: Implemented RECEPTION-003 web receptionist identity and location-scoped Service Advisor selection. Employee Master now accepts canonical Business Role `RECEPTION`; non-admin Reception users resolve their operational location from the existing active user-to-employee mapping and active Employee Master identity, and the SA dropdown/round-robin/revisit assignment paths are constrained to active SA-role employees in that location before existing department and EV/PV rules. Admin remains operationally unscoped. Missing or ambiguous receptionist identity/location fails closed instead of falling back to Sitapura.
- Impacted files: `src/lib/businessRoles.ts`, `src/lib/api/reception.ts`, `src/pages/ReceptionPage.tsx`, RECEPTION-003 plan/tracker/index, shared Reception truth docs.
- Business logic change: Yes — Reception SA eligibility is now mapped-location-aware instead of hard-coded to Sitapura.
- Function-level contract change: Yes — added web helper `isReceptionBusinessRole()`, `normalizeReceptionLocation()`, and API resolver `getMyReceptionScope()`.
- RBAC/RLS change: No — existing module permission and dealer/RLS boundaries remain unchanged; the existing SECURITY DEFINER employee-scope RPC is reused.
- Data/schema change: No — authoritative SQL Business Role normalization already accepts `RECEPTION`; no migration or DB ledger entry is required.
- Docs updated by: RECEPTION-003 implementation transaction.

- Date: 2026-09-30
- Change summary: Hardened database-truth freshness handling for AI/MCP workflows. `DATABASE_TRUTH.md` now requires the generated metadata manifest to be checked before DB-dependent advice, requires relevant schema definitions to be re-read from `full_metadata.sql`, defines composite-truth handling when production changes post-date the dump, and removes manually duplicated current dump timestamp/hash/size metadata from prose to prevent documentation drift.
- Impacted files: `docs/shared/reference/DATABASE_TRUTH.md`, `docs/shared/active/CHANGE_LOG.md`
- Business logic change: No
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: DB truth no-drift hardening via authorized MCP change.

- Date: 2026-09-30
- Change summary: CI lint baseline repair — added `DriveUploadResponse` type in `BodyshopRepairPage.tsx` to represent the `universal-drive-upload` edge function response shape (including top-level `fileId?`), replacing 6 `as any` casts that caused `@typescript-eslint/no-explicit-any` ESLint errors. Zero errors in `src/` after fix.
- Impacted files: `src/pages/BodyshopRepairPage.tsx` (type definition + 4 cast removals only)
- Business logic change: No — pure type-contract change. Runtime JS behavior of Drive sync is identical; all response variants (`drive_url`, `link`, `result.driveUrl`, `result.fileId`, top-level `fileId`, `drive_file_id`) are preserved.
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated: `docs/shared/active/CHANGE_LOG.md`

## 2026-09-28

- Date: 2026-09-28
- Change summary: Dead native surface cleanup — removed root Capacitor Android project (`android/`, `capacitor.config.json`, root `eas.json`, root `app.json`), removed standalone Bodyshop Capacitor prototype (`bodyshop/`), removed Capacitor deps and dead scripts from root `package.json`, removed `@capacitor/app` import from `CustomerPortalPage.tsx` (browser popstate fallback retained), deleted `build-bodyshop-apk.yml` CI workflow, renamed mobile CI workflow to `mobile-customer-ci.yml` with automatic production OTA removed. No web routes, database, or business logic changed.
- Impacted files: `android/` (removed), `bodyshop/` (removed), `capacitor.config.json` (removed), `eas.json` (removed), `app.json` (removed), `package.json` (scripts + deps), `package-lock.json`, `src/pages/CustomerPortalPage.tsx`, `.github/workflows/build-bodyshop-apk.yml` (removed), `.github/workflows/mobile-customer-ci-ota.yml` (removed), `.github/workflows/mobile-customer-ci.yml` (new)
- Business logic change: No — web Bodyshop module (`src/`) and mobile app (`mobile/`) are unchanged.
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated: `docs/shared/reference/CURRENT_STATE.md` (added Removed Native Surfaces section), `docs/Implementation_plans/mobileversion/categories/auth/active/CHECKLIST.md` (item 5.5 marked done)

- Date: 2026-09-28
- Change summary: CI baseline repair — TypeScript 6.0 type annotation fixes across ~50 src files, ESLint config improvements (react-hooks v7 rule classification, no-explicit-any maintained), tsconfig `useUnknownInCatchVariables: false` for TS6 catch-var compatibility, `branchOptions` memoization fix in ReportsPage.
- Impacted files: `tsconfig.app.json`, `eslint.config.js`, `src/pages/ReportsPage.tsx`, ~48 other `src/**` files (type-annotation changes only)
- Business logic change: No — all changes are type annotations, lint config, or compiler config. No runtime behavior changed.
- Function-level contract change: No
- RBAC/RLS change: No
- Data/schema change: No
- Docs updated by: CI repair pass (Part 8 governance, SYNC_PROTOCOL.md Self-Heal Check)

## 2026-09-24

- Recovery **DMS bill-to** stays filled when `psf_revenue_dms.account` exists. An empty `bodyshop_settlements.invoice_account` is copied from the latest live DMS invoice on settlement open and on each DMS import statement. A bill-to that is already stored is left as-is. Policy company is not changed. Customer first/last name is not used as the bill-to. Ledger: DBL-0084. Plan: `BODYSHOP-SETTLEMENT-001`.
- BUSY Invoice Vouchers put Round Off in columns `Rounded Off (-)` and `Rounded Off (+)` on the first exported row of each invoice only. The cell is the unsigned magnitude. A positive difference fills the plus column, a negative difference fills the minus column, and a whole-rupee subtotal leaves both blank. There is no Round Off item row. Plan: `BUSY-001`.

## 2026-09-23

- BUSY Export Party Accounts omits parties whose voucher classification is `Dealer`. Those parties stay on the Invoice Voucher export. Normal, Bodyshop, and PDI party rows are unchanged. Group text is not the exclusion key.

- BUSY Parts invoices with no Labour row export only when `Account_Name`’s leading code is in `public.busy_parts_account_master`. Party Name, GSTIN, and Group come from that master. Labour amount is 0. Parts GST rows, Round Off, and Series stay on the existing rules (`IMBTAI*` → `PV-S 26-27`, `EMBTAI*` → `EV-S 26-27`). Ordinary Labour invoices are unchanged. Re-import fills `busy_parts.account_name` / `account_code` without inserting duplicate amount rows. Admin maintains the master on `/busy`. Ledger: DBL-0083. Plan: `BUSY-001`.

## 2026-09-22

- BUSY Invoice Vouchers add `Series` after `naration`. Value comes only from bill no: `IMBTAI*` → `PV-S 26-27`, `EMBTAI*` → `EV-S 26-27`, repeated on every voucher line of the invoice including `Rounded Off (+)`. Existing voucher amounts, Party Name, grouping, and row generation are unchanged. Plan: `BUSY-001`.
- Service Advisor **Invoice Amount (₹)** continues to update Accounts Mechanical **Billed** after invoice number/date capture, until any payment line exists (including Discount). Remaining, Billed KPI, gatepass math, and Excel follow `accounts_mechanical_invoices.billed_amount`. Cash/UPI/Card cards and Busy export stay receipt-line based. Ledger: DBL-0082. Plan: `ACCOUNTS-001`.

## 2026-09-21

- `/post-service-feedback` adds a **No Rating / No Response** tab for successfully sent PSF messages with no rating (`sent_at IS NOT NULL AND rating IS NULL`). Overview cards and tab counts are exact database counts, not the first 1000 downloaded rows. The table is server-side paginated (PostgREST `.range()`, page size 50) with search/status against the full matching population. Calling still uses existing `cre_status`, `post_service_feedback_remarks`, `psf_add_remark`, and `psf_mark_resolved`. The responded CRE queue view is unchanged. Ledger: DBL-0081.

## 2026-09-19

- Stage 18 **DO Payment** Customer Payment (CP) now captures **CP Mode of Payment** (Cash / UPI / Card / Cheque / Bank transfer / Other). Mode is required only when CP amount > 0 and is stored on the existing customer receipt line. Main / GST / TDS stay insurance components with no payment mode. Historical CP rows without a mode still render as —. Ledger: DBL-0079. Plan: `BODYSHOP-SETTLEMENT-001`.
- Accounts / Repair **Section B · Customer Difference Payment** uses the same Mode of Payment dropdown beside Amount received from Customer. Required when that amount > 0. Persists on the existing `bodyshop_settlement_lines.payment_mode` customer row (DBL-0079). No new table or column.

## 2026-09-17

- Payroll **Employee Monthly Incentives** on Incentive Rules: manual employee/month lines (Parts / Rusting / VAS / Others), multiple rows per employee and month. Amount is derived `Value × % / 100` (2 dp). Month/Year dropdowns share `PayrollPage.payrollMonth`. Snapshot `payroll_entries.incentive_amount` is the month SUM, included in `computePayrollAmounts` as a distinct ungated earning (not variable, not custom additions). Existing historical `net_payable` is not rewritten. Ledger: DBL-0076.
- Payroll Employee Monthly Incentives support **Percentage** (`Value × % / 100`) and **Fixed** amount lines via `calculation_method`. Existing rows stay percentage; amounts are not rewritten. Excel Import/Export reuse Attendance `readWorkbookRows` / `exportWorkbook` with stable `Id` for round-trip update. Import is a payroll mutation (`requireSecurityThen` + finalized-month lock). Snapshot remains `SUM(amount)` at Recompute. Ledger: DBL-0078.
- Payroll Processing removes the employee-table **Incentive** display column. **Incentive Total** is a summary card over filtered `payroll_entries.incentive_amount` (same month/department/role/branch/salary-type scope as SA/Tech cards). Export reuses `exportPayrollBankCsv` as `payroll-incentive-YYYY-MM.xlsx` and omits amount ≤ 0. **Net Payable Total** remains `SUM(net_payable)` and already includes incentive once. No schema change.

## 2026-09-16

- Accounts Mechanical **Busy Export** refuses the workbook when an eligible cash/UPI/card receipt has no persisted `voucher_no`. cheque/bank/other still skip and do not block. Receipts that were NULL at insert receive RApp/JApp later when the effective invoice date becomes available (Accounts NULL date fill, or unique DMS labour). Existing non-null vouchers are never rewritten. Ledger: DBL-0074. Plan: `ACCOUNTS-001`.
- Recovery **Received** is only JCs with posted Main / GST / TDS covering the DO (`do_payment_status = received` and Released > 0). DO ₹0 with nothing posted (005783) is not Received. Ledger: DBL-0072. Plan: `BODYSHOP-RECOVERY-001`.
- Stage 18 DO Payment may post Main / GST / TDS **above** the DO amount. Extra is kept on Released; insurance due stays ₹0 and status becomes Received. Ledger: DBL-0071. Plan: `BODYSHOP-SETTLEMENT-001`.
- Bodyshop Recovery adds a **Received** KPI for billed DO cases with insurance due ₹0 (no recovery needed). Default list stays open due. Click Received to list those cases. Ledger: DBL-0070. Plan: `BODYSHOP-RECOVERY-001`.
- Service Advisor **Invoice Amount (₹)** can be entered and saved only after Floor Incharge marks the JC **Completed**. Save of an amount no longer sets `invoice_done_at` on incomplete jobs. Other SA fields still save. Ledger: DBL-0069. Plan: `ACCOUNTS-001`.
- Accounts Mechanical posted receipts may be edited by platform Admin / Super Admin on `/accounts` (Mechanical payment modal → Receipts). Trusted RPC `update_accounts_mechanical_payment` (`is_admin()` only). Amount, payment mode, reference, and payment received date are updatable; `voucher_no`, `posted_by`, and `posted_at` are preserved. Recalc reuses `accounts_mechanical_recalc`; Gatepass follows refreshed remaining. Ledger: DBL-0068. Plan: `ACCOUNTS-001`.
- BUSY Bodyshop Group of Account mappings persist in `public.busy_insurance_master` (`company_name`, `gstin`, `busy_group`). Admin insert/update is on `/busy` only. Matching still uses Labour `account` before `C/O`. Unmapped insurers stay blocked. Not the planned SA insurance Settings catalog (DBL-0042). Ledger: DBL-0067. Plan: `BUSY-001`.

## 2026-09-15

- **PARTS-002** — Estimate Master now reads/writes `settings_service_parts_pricing` (DBL-0062 VERIFIED). **Make** BS4/BS6 is DBL-0063 VERIFIED (existing 877 rows = BS6). Each item has a **Required / Optional** toggle (DBL-0065). Mechanical Service Advisor **Create Estimate** prefills Required lines and Add Item lists Optional; Save is `service_advisor_estimates` (DBL-0064). DBL-0061 is Accounts Mechanical Gatepass; DBL-0066 is Keep on Credit reason/validity.
- Accounts Mechanical Gatepass may release on remaining ≤ 0, remaining ≤ 2% of billed, or valid persisted Keep on Credit (`keep_on_credit` + dedicated reason + approved_by + approved_at). Financial remaining and `payment_status` stay receipt-derived. Overpayment stores the entered line amount. Keep on Credit is Admin module `accounts_keep_on_credit`, plus platform admin and linked active GM — not `accounts.can_modify`. Ledger: DBL-0061, DBL-0066. Plan: `ACCOUNTS-001`.

## 2026-09-14

- Accounts Mechanical receipt vouchers stay eligible from invoice date `>= 2026-09-02`, with Accounts `invoice_date` first and unique DMS labour `invoice_date` for the JC as fallback when Accounts date is missing. Existing RApp/JApp numbers are not renumbered. Ledger: DBL-0060. Plan: `ACCOUNTS-001`.
- Accounts Mechanical **Busy Export** Invoice date prefers `payment_received_date`, then Accounts `invoice_date`, then unique DMS labour `invoice_date`. It does not use `posted_at` or Mark Done. Rows with no date are skipped with a warning. Plan: `ACCOUNTS-001`.
- Accounts Mechanical **Busy Export** writes a 7-column BUSY payment workbook (`accounts-mechanical-busy-payments.xlsx`) from cash/UPI/card receipt lines. Account DR is `CASH AT SITAPURA` / `PAYTM WALLET` / `CREDIT CARD A/C`; Account CR reuses BUSY Party Name lookup. Plan: `ACCOUNTS-001`.
- Accounts Mechanical Excel `account_name` uses the exact BUSY Party Name from `psf_revenue_dms` labour (`resolvePartyName`) when the invoice exists; otherwise the existing owner/branch/VRN fallback. Plan: `ACCOUNTS-001`.
- Accounts Mechanical receipt vouchers were fully recalculated from linked `accounts_mechanical_invoices.invoice_date >= 2026-09-02`. All previous RApp/JApp numbers were cleared and reassigned from `0001` in invoice-date order. Pre-2-Sep invoices and cheque/bank/other stay blank. Ledger: DBL-0059 (supersedes DBL-0058 numbering). Plan: `ACCOUNTS-001`.
- Accounts Mechanical receipt vouchers are eligible from linked `accounts_mechanical_invoices.invoice_date >= 2026-09-02` (BUSY accounting start). `payment_received_date`, `posted_at`, and Mark Done date do not control the series. Ledger: DBL-0058, DBL-0059. Plan: `ACCOUNTS-001`.
- Accounts Mechanical Excel adds persisted `voucher_no`, BUSY-style `account_name`, and receipt `Reference no`. Receipt vouchers live on existing `accounts_mechanical_payment_lines` (Cash `RApp/26-27/nnnn`; UPI+Card share `JApp/26-27/nnnn`). Mode-card export is receipt-line grain (split Cash+UPI no longer repeats the header total). Ledger: DBL-0057, DBL-0058. Plan: `ACCOUNTS-001`.

## 2026-09-12

- Accounts Mechanical receipts now capture a **Payment received date** (business date, Asia/Kolkata) separately from `posted_at` (system timestamp). Stored on existing `accounts_mechanical_payment_lines.payment_received_date`. History heading is **Received Date**. Ledger: DBL-0056. Plan: `ACCOUNTS-001`.
- BUSY Party Account export adds `GSTIN` after `Party Name` / `Group`. Normal/PDI GSTIN is blank unless an authoritative Labour GSTIN exists (`psf_revenue_dms` has none today). Bodyshop (`C/O`) Group and GSTIN come from the INSU.DATA insurance master in `src/lib/busy/insuranceMaster.ts`; unmapped insurers are blocked instead of receiving a branch debtor group. Invoice vouchers add a `Rounded Off (+)` row (exact BUSY account name) only when labour + Parts subtotal has a +/− decimal; nearest whole rupee, half-up paise. Plan: `BUSY-001`.
- Accounts Bodyshop Stage 18 is a complete settlement receipt modal: DO / insurance receipts and customer-diff receipts both write `bodyshop_settlement_lines`. Accounts users may post insurer/DO lines through the existing `bodyshop_settlement_can_post_do` helper. Recovery remains the insurance-due follow-up book on the same ledger. Mechanical `accounts_mechanical_payment_lines` is unchanged. Ledger: DBL-0055. Plan: `ACCOUNTS-001`.
- Accounts Desk Mechanical listing starts 11-Sep-2026 (`invoice_done_at >= 2026-09-11 00:00:00+05:30`). Bodyshop listing is all billed cases; the 11-Sep date is not a Bodyshop cutoff (DBL-0054 corrects DBL-0053). Ledger: DBL-0053, DBL-0054. Plan: `ACCOUNTS-001`.

## 2026-09-11

- Eligible post-service feedback (`status=responded`, `rating<=3`, `cre_status=open`) is routed into `public.post_feedback_bot_data` by a trigger on `post_service_feedback_messages` (not the CRE queue view). Idempotency is `source_feedback_message_id` unique to `post_service_feedback_messages.id` plus `ON CONFLICT DO NOTHING`. Bot rows are not deleted when CRE status later leaves `open`. Historical 33 eligible rows were already represented; source ids were attached, 0 new bot rows inserted. Ledger: DBL-0049. Plan: `OPS-PSF-BOT-001`.
- BUSY Parts PV/EV uploads persist to `public.busy_parts` with mandatory CRM `Invoice_No` → `invoice_no` and `Invoice_Date` → `invoice_date`. Those fields are source evidence only; Labour invoice number/date remain BUSY voucher identity. Mismatches stay in the Parts table and surface as validation warnings. Uploads are append-only: already-uploaded invoices (`source_type` + `invoice_no` + `invoice_date`) are skipped as a group; new invoices insert every Parts line. Uploading PV/EV never deletes historical Parts rows. Ledger: DBL-0044, DBL-0050. Plan: `BUSY-001`.
- Planned web **Accounts** desk at `/accounts` (module `accounts`, DBL-0045). Mechanical = Floor Incharge types after Service Advisor Mark Done, with manual invoice number / billed amount / payment notes. Bodyshop = Repair Tracker cases that already have invoice number + billed amount, for Stage 18 Customer Diff Payment. Does not replace `/bodyshop-recovery` (insurance due) or `/busy` (DBL-0043). Plan: `ACCOUNTS-001`. Mobile: no impact.

## 2026-09-10

- BUSY Invoice Vouchers always emit `SPARE PARTS @18%` and `LABOUR CHARGES @18%` for each eligible invoice, including Amount 0. `SPARE PARTS @5%` is emitted only when matched Parts data contains a genuine 5% GST line, not merely because the 5% amount is non-zero. Plan: `BUSY-001`.
- Added web **BUSY** accounting export at `/busy` (module `busy`). Labour invoices come from existing `psf_revenue_dms` (Import → PSF Revenue Report (DMS)). PV/EV Parts files are session-only and used only for 5%/18% GST-inclusive Parts amounts. Eligible series: PV `IMBTAI*`, EV `EMBTAI*`. Ledger: DBL-0043. Plan: `BUSY-001`. Transformation: `src/lib/busy/`. Mobile: no impact.

## 2026-09-05

- `payroll_set_security_code` now allows the Supabase SQL Editor (no JWT) and `service_role` to provision the hash. App `is_admin()` still required for authenticated sessions. Non-admin JWTs still fail. Ledger: DBL-0041.
- Payroll finalized-month Unlock now reverses applied advance schedules and `recovered_amount` in the same transaction as the draft status flip. Closed advances reopen when still owed; cancelled stays cancelled. Payroll entry snapshots are not rewritten until Recompute. Direct `payroll_months` status updates are blocked (RPC only). Non-admin payroll mutations require a 30-minute server security grant after `payroll_verify_security_code`. Unlock always requires a fresh Security Code plus reason, including for admin, and writes `audit_logs.payroll_month_unlocked`. Hash is stored in `payroll_security_settings` (not client-selectable). Operator sets/rotates with `SELECT public.payroll_set_security_code('<code>');` — do not commit the plaintext. Ledger: DBL-0040.
- Payroll Lump Sum advances have a configurable Pay Month (same month or any later month). Default remains Issue Month + 1. Manual issue, live preview, and Excel import share `buildAdvanceSchedule`. Pay Month is not stored as a new column; the single `payroll_advance_schedules` row is the authority. EMI and Custom are unchanged. Finalized-month schedule writes are still rejected.
- Payroll payable days: 30 is the salary divisor, not a maximum. Attendance UI, Excel import, and `isValidPayableDays` accept values above 30 (still non-negative, 0.5 increments). Earned base remains `round(base_salary / 30 * payable_days)`. Example: ₹30,000 × 32 days = ₹32,000. Fill 30 Days still sets 30 and does not cap later edits. Schema CHECK `payable_days <= 30` is removed (DBL-0038). Finalized-month attendance lock is unchanged.
- Payroll Advance Management now uses Techwheels-Web issue-month semantics (first deduction = issue month + 1), persists `issue_date` as the first of the selected month, and builds lump / EMI / custom schedules from one shared function used by preview, manual issue, and Excel import. Ledger shows issued month, derived Open/Partial/Closed/Cancelled, progress, and schedule expand. Export is the ledger; import commits valid rows through existing `createAdvance`. New advances are limited to currently active employees. Finalize, snapshots, and payroll amount formulas are unchanged.

## 2026-09-04

- Regenerated schema authority `supabase/backups/full_metadata.sql` (2026-09-04 16:50 IST; sha256 `85bb6e06c43e4dfeb1516d51242c9c87637d2eef52bd08c2efd36b4c8d24ff4e`). Manifest matches. Dump includes DBL-0026 through DBL-0037 (settlement, Recovery, cancel-delete, autodoc Recovery read). DBL-0042 insurer master is not in the dump. Post-dump promotions window reset.
- Planned later: **BODYSHOP-INSURER-001** — Settings Insurance Companies master (like Models), SA dropdown, Fetch maps via aliases. Do not implement until that phase is scheduled. Ledger reserved: DBL-0042. Recovery Mismatch / DMS bill-to stay as they are.
- Recovery has a **Mismatch** dropdown next to All insurers. It keeps only rows where policy company vs DMS bill-to is a mismatch (same C/O + M/S rule as the orange pill). Year / KPI / Export follow the filter. Plan: `BODYSHOP-RECOVERY-001`.
- Recovery **More → View** opens the file for org-wide Recovery logins (NO-DEALER / other dealer). Autodoc storage was dealer-scoped so signed URLs returned Object not found even when the object existed. Drive URL still opens first when stored. Ledger: DBL-0037. Export Excel no longer errors `column l.id does not exist`.
- Reception Delete is allowed when the linked bodyshop repair is **cancelled**. Active/delivered cards with a real DMS JC still block. Recovery list hides cancelled cards. Ledger: DBL-0036. Repair Tracker detail has **Cancel repair**.
- Recovery **More** no longer errors with `column d.id does not exist`. Ledger: DBL-0035.
- Recovery Excel is three sheets (book + posted entries + document URLs). Insurer **Mismatch** is policy company vs DMS bill-to after stripping C/O — not a raw string compare. Ledger: DBL-0034. Plan: `BODYSHOP-RECOVERY-001`.
- Recovery **More** (case sheet + documents) and **Post Payment** (Stage 18 DO Payment on the Recovery page). Repair Tracker is not required. Period: This month / Last month / All / Custom. Insurer filter uses policy company. Ledger: DBL-0033. Plan: `BODYSHOP-RECOVERY-001`.
- Bodyshop Recovery is **org-wide**: no dealer, branch, or fuel row filter. An EDP / Accounts login with **NO-DEALER** still sees every open insurance-due JC. Ledger: DBL-0032. Plan: `BODYSHOP-RECOVERY-001`.
- New Bodyshop nav item **Bodyshop Recovery** (`/bodyshop-recovery`, module `bodyshop_recovery`). v1 is the DO / insurance-due book only: sum of open `insurance_due_amount`, year/month by invoice date, JC list. Customer remaining is not on this page. Ledger: DBL-0031. Plan: `BODYSHOP-RECOVERY-001`.
- Posted entries show **Reference / Remark**. The same optional field is on Post DO payment and Post customer receipt (UTR, cheque, or note). Stored on the line as `reference` + `remarks`. Still not required. Plan: `BODYSHOP-SETTLEMENT-001`.
- Billing mismatch is named in full: policy on card vs DMS bill-to. The DMS invoice row shows DMS `account` (Go Digit on 005071) before **Use DMS invoice**, not the card policy (United India). Plan: `BODYSHOP-SETTLEMENT-001`.
- Stage 18 **DO Payment**: when status is Received, Main/GST/TDS inputs are hidden (insurance due stays ₹0). Date fields are removed. Main, GST, and TDS can be posted separately or together. Each line stores who (`actor_email`), when (`created_at`), and optional Reference / Remark. Same hide-when-received rule on Customer Diff. Plan: `BODYSHOP-SETTLEMENT-001`.
- Regenerated schema authority `supabase/backups/full_metadata.sql` (2026-09-04 13:05 IST; sha256 `074311759167fd4049087061f1df4d3452729625a089a216425240c79d89041a`). Dump includes DBL-0026 settlement tables/RPCs and DBL-0029 write-path fix (`row_security=off`, JWT actor, insert_internal policies). Plan `BODYSHOP-SETTLEMENT-001` Task 1.5 complete. Ledger: DBL-0026 VERIFIED, DBL-0029 APPLIED.
- Stage 18 **Post DO payment** was returning HTTP 400 without a visible reason (toast sat under DevTools). Writes now send the full `add_bodyshop_settlement_line` argument list, show the Postgres error on the Billing panel, and DBL-0029 lets SECURITY DEFINER insert settlement lines under RLS. GST and UTR remain optional. Empty GST + Main 140571 + TDS 2424 on 005071 is a valid post.
- Repair Tracker (`/bodyshop-repair`) search is now a **lookup**: JC / VRN / customer queries of 3+ characters fetch matching `bodyshop_repair_cards` with no Period predicate (limit 50). Default This Month + Active no longer hide prior-month cards such as `RJ52UA9900`.
- Entering lookup resets Period / Branch / Advisor / Status / Stage / Pipeline to All. Those controls then filter only the hit set. Clearing search restores the previous browse filters.
- Lookup does not run the Accident intake sync used by Period browse. RBAC SA/SSA/Survey scope is unchanged.
- Plan: `BODYSHOP-LOOKUP-001`. No schema change. Mobile Repair Tracker unchanged (already loads without Period).
- Payroll historical integrity: `payroll_entries` now stores payroll-period employee name, department, branch (`employee_master.location`), role, and bank details. Historical Processing filters/KPIs, salary slips, consolidated Excel, and finalized bank payout export read those snapshots. Live `employee_master` is used only when a snapshot column is NULL (legacy best-effort baseline, not reconstructed historical truth). Draft recompute may refresh snapshots; finalized-month RLS still blocks all `payroll_entries` writes. Ledger: DBL-0027.
- Salary Type admin editor + employee lifecycle: `employee_master.is_active` (default true). Admin Save atomically updates approved master columns + compensation via `payroll_save_salary_type_master`. Non-admin payroll-modify may edit compensation only. Soft deactivate/reactivate via `payroll_set_employee_active` does not change login/mapping flags. Ledger: DBL-0028.
- Payroll Processing **Earned Base Total** card Export downloads a 13-column bank payout XLSX (`Bank Payout` sheet, header row). Scope is Month / Department / Branch (Search does not apply). The button is intrinsically Base Salary only: `salary_type_snapshot === 'base'` and `net_payable > 0`, even when the screen filter is All salary types. Type `variable` / `both` are omitted. Amount is persisted `net_payable`. `SALARY1…` IDs are assigned after eligibility. The card KPI remains earned-base and is not required to match the file total. Company Account is `39169685030`. SBI → DCR, else NEFT. Missing bank fields on eligible rows stay as blank cells; excluded employees do not block the file. Distinct from the finalized toolbar net-payable export. No schema change.
- Payroll Salary Type **Add Employee** is a centered modal that creates a real `employee_master` row plus `payroll_compensation` in one admin-only RPC (`payroll_create_salary_type_employee`). Department and branch are editable comboboxes over existing `employee_master` values (new text is stored on `department` / `location`). Role and fuel type are collected; dealer-code insert trigger may still overwrite location/fuel. Email, mobile, first/last name, and NEFT/DCR are not added. Non-admin payroll-modify can still attach compensation to an existing master row via row Save. Ledger: DBL-0030.

## 2026-08-17

- SUPABASE-002 Phase 8: fill-null `all_service_data.contact_phones` from `contact_details.cell_phone_no` when the target is NULL/blank, matching on normalized `chassis_no`, only for `contact_status = Customer`. Existing non-blank phones are not overwritten. Applied and verified 2026-08-17 (`remaining_fillable_rows=0`). New Customer inserts fill blank phones via trigger. 10-day `contact_details` retention purge pending apply (`20260817161000`).

## 2026-07-23

- Added **Insurance Renewal Telecalling** call-card reference: `docs/web/modules/insurance-renewal-telecalling/reference/CALL_CARD_WORKFLOW_AND_IMPLEMENTATION_STATUS.md` — end-to-end telecaller workflow, every disposition/outreach button, working vs broken (including `no_answer` DB persistence bug, `get_next` vs RPC, refresh eligibility vs `effective_due_date`), My Queue/summary/counter gaps, ops SQL for stuck assignments, and prioritized remediation plan.
- Updated `INSURANCE_RENEWAL_TELECALLING_MODULE_FLOW_AND_BUSINESS_LOGIC.md` with pointers and implementation notes where edge code diverges from target design.

## 2026-07-22 (2)

- Insurance Renewal Telecalling now falls back to a sale-date-derived due date wherever `all_service_data.last_insurance_expiry_date` is null — which is the large majority of records (715 of 55,276 have it populated). Insurance renews annually off the vehicle's sale-date anniversary (sold 24-Jan-2025 → due 23-Jan-2026 → 23-Jan-2027, ...), not a fixed calendar date; the fallback correctly rolls forward across multiple years, not just the first renewal.
- New SQL function `insurance_next_due_date(sale_date, as_of)` and view `insurance_renewal_leads` (`effective_due_date` = `COALESCE(last_insurance_expiry_date, insurance_next_due_date(vehicle_sale_date))`). All eligibility queries (`create_campaign`/`refresh_campaign`/`preview_campaign`) and the `insurance_renewal_get_next_assignment` allotment RPC's ordering now read from this view instead of the raw column.
- Frontend (`InsuranceRenewalTelecallingPage.tsx`) mirrors the same computation client-side for display only, showing "Insurance Due (estimated)" / "📅 Estimated from sale date" on the call card when the date is derived rather than actual.
- Full detail: `docs/web/modules/insurance-renewal-telecalling/reference/INSURANCE_RENEWAL_TELECALLING_MODULE_FLOW_AND_BUSINESS_LOGIC.md` §6.1.

## 2026-07-22

- Added new module **Insurance Renewal Telecalling** at route `/insurance-renewal-telecalling`, module key `insurance_renewal_telecalling`. Proactive calling queue for customers whose vehicle insurance is nearing expiry (default 30-day window before `all_service_data.last_insurance_expiry_date`).
- New dedicated tables `insurance_renewal_campaigns`/`insurance_renewal_assignments` (not reused from `telecall_campaigns`/`telecall_assignments`) — disposition set, re-attempt cadence, and reporting differ from service reminders. New concurrency-safe allotment RPC `insurance_renewal_get_next_assignment` using `FOR UPDATE SKIP LOCKED`.
- New edge function `supabase/functions/insurance-renewal-telecalling/index.ts` and page `src/pages/InsuranceRenewalTelecallingPage.tsx`, following the same pull-based `get_next` allotment shape as the existing service Telecalling module.
- Access is a new module permission (`insurance_renewal_telecalling`) granted per user via `user_module_permissions` — same mechanism as every other module, no new `employee_master` role or `users.role` value added.
- Removed the dead, unwired `insurance_expiry` `priority_mode` branch from the existing `telecalling` edge function (`create_campaign`/`preview_campaign`) and the corresponding dropdown option in `TelecallingPage.tsx` admin dashboard, now superseded by the dedicated module above.
- Full reference: `docs/web/modules/insurance-renewal-telecalling/reference/INSURANCE_RENEWAL_TELECALLING_MODULE_FLOW_AND_BUSINESS_LOGIC.md`.
- Docs updated by: new-module build session (`CHANGE_LOG.md`, new module reference doc, `TELECALLING_MODULE_FLOW_AND_BUSINESS_LOGIC.md` change log).

## 2026-07-03

- Applied per-SA EV/PV percentage differentiation to `/sa-tracker` (`src/pages/SATrackerPage.tsx`): all income calculations (SA cards, day drill-down, JC detail rows, stats bar tile, yesterday SA report) now look up each SA's `fuel_type` from `employee_master` and apply `evSharePercent` for EV SAs and `saSharePercent` (PV) for all others — matching the logic already present in the payout report. Stats bar tile label updated to `SA Income (PV x% / EV y%)`. Sub-label updated to `Income = (Labour ÷ 1.18) × x% (PV) or y% (EV)`. Both percentages are controlled by the existing Earnings % settings on the same page. `buildSAWAText` updated to show both rates in the WhatsApp report header.
- No new routes, module keys, DB tables, or RBAC changes. No mobile parity impact. `CURRENT_STATE.md` unchanged.
- Business logic change: SA income rate is now per-SA (EV vs PV), not a single flat rate.
- Docs updated by: EV/PV differentiation self-heal (`CHANGE_LOG.md`, `publication_readiness_disposition.json`).

- Fixed SA earnings formula in `/sa-tracker` (`src/pages/SATrackerPage.tsx`): `calculateSAIncome` now divides `labourAmount` by 1.18 before applying the SA% share, matching the `÷ 1.18` GST-exclusion already in `calculateTechnicianIncome` on `/technician`. The old formula applied the percentage to GST-inclusive labour, overstating SA income by exactly 18%.
- Fixed SA cards sort key: was `b.totalInvoice - a.totalIncome` (sorting by invoice total, wrong); corrected to `b.totalIncome - a.totalIncome` (sorts by actual SA income, consistent with technician page).
- Fixed stats-bar SA Income tile formula: was `totals.labour * saSharePercent / 100`; corrected to `(totals.labour / 1.18) * saSharePercent / 100`.
- Fixed display sub-label to read `Income = (Labour ÷ 1.18) × {saSharePercent}%` (was missing the `÷ 1.18` clause).
- No new routes, module keys, DB tables, or RBAC changes. No mobile parity impact. `CURRENT_STATE.md` unchanged.
- Business logic change: SA income calculation now excludes GST before applying share percentage (aligns with technician formula).
- Docs updated by: SA formula audit self-heal (`CHANGE_LOG.md`, `publication_readiness_disposition.json`).

- Added `📅 Range:` date fine-filter to `/sa-tracker` (`src/pages/SATrackerPage.tsx`), matching the existing filter already present on `/technician`.
- Filter is client-side, sub-scoped within the already-loaded Period window; filters by `invoice_date` from `job_card_closed_data` (same column used on the technician page).
- `fromDate`/`toDate` converted from retired hardcoded empty-string constants to `useState`; `dateScopedRows` updated to use `r.invoice_date.slice(0, 10)` instead of `r.dateKey` (which fell back to `closed_date_time`).
- No new routes, module keys, DB tables, or RBAC changes. No mobile parity impact. `CURRENT_STATE.md` unchanged — no new surface facts.
- Docs updated by: outgoing local-change review self-heal (`CHANGE_LOG.md`, `publication_readiness_disposition.json`).

## 2026-07-01 (upstream intake PR #16 + parts report, self-healed)

- CRE dropdowns on Service Booking (`/service-booking`) and Telecalling booking/lead forms now source options from `employee_master` where `role = 'CRE'` (replacing prior `users`-table role filters).
- Driver dropdowns on the same surfaces now source options from `employee_master` where `role = 'DRIVER'`.
- Added Parts report **Stock Discipline & Reorder** at route `/reports/parts/parts-stock-discipline` (report id `parts-stock-discipline`): 20-day cover analysis with pipeline deduction, dead-stock flag, and reorder sheet export.
- Docs updated by: incoming-change knowledge self-healing pass — `CHANGE_LOG.md`, `TELECALLING_MODULE_FLOW_AND_BUSINESS_LOGIC.md`, `CURRENT_STATE.md`, `README.md` §5.2.

## 2026-06-30

- Applied DBL-0008: global vehicle model catalog on `public.settings_model_options` — deduped cross-dealer rows (54→19), forced `dealer_code = GLOBAL`, added global unique index on normalized active model name, normalize trigger, global Settings RLS, and `get_canonical_model_names()` RPC.
- Updated web API `src/lib/api/settings.ts` to insert/read global models via `GLOBAL` dealer code and canonical RPC fallback.
- Promoted migration/check pair to `supabase/exec_success_migrations/`; refreshed schema truth via `npm run db:backup:metadata` (sha256=dc1d49909baef9d9b02562a570bec29fd8bb3100f90db4e165d68a2e7e1b149d).

## 2026-06-29 (upstream intake, audited and self-healed 2026-06-30)

- Pulled 16 upstream commits (PRs #9-#12, branches `claude/auto-service-reminder-v2` and `claude/whatsapp-service-reminders-e0evte`) via rebase onto `origin/main`. 7 files touched, all application/infra code — no overlap with `docs/`, `scripts/`, or `.github/`.
- Bodyshop Floor: removed `ELECTRICIAN`/`DET` roles, kept `DENTOR`/`PAINTER`/`TECHNICIAN`; replaced single employee_code/employee_name fields with multi-employee chip assignment.
- Added `auto_service_reminders` tracking table, `wa_agent_config` reminder-config columns, and a pg_cron daily scheduler (`invoke_auto_service_reminder_daily`) — migration `supabase/migrations/20260629100000_auto_service_reminders.sql`.
- Fixed `wa-auto-service-reminder` and `wa-webhook` edge functions (perf parallelization, Flow button component, `todayStr` ReferenceError, `auto_reply_enabled` block), `telecalling` edge function (removed nonexistent `booking_time` column references), and `ServiceBookingPage.tsx` display labels.
- Business logic change: Bodyshop Floor role model (5 roles → 3 roles + multi-employee); new automated WhatsApp service-reminder pipeline.
- Function-level contract change: `invoke_auto_service_reminder_daily()` (new), `wa-auto-service-reminder`/`wa-webhook`/`telecalling` edge function behavior.
- Data/schema change: new table `public.auto_service_reminders`; new columns on `public.wa_agent_config` (`auto_reminder_enabled`, `auto_reminder_template_id`, `auto_reminder_template_lang`, `auto_reminder_variable_map`). Additive-only.
- Docs updated by: Post-Publication Incoming Change Intake Audit + self-healing pass (2026-06-30) — added DB ledger row `DBL-0007`, added paired check `supabase/sql_checks/20260629100000_auto_service_reminders_checks.sql`, updated `CURRENT_STATE.md` WhatsApp domain table list, corrected the stale 5-role references in `Bodyshop-Flow.md` (§3.3) and `BODYSHOP-QUEUE-001_...md`.

## 2026-06-11

- Added migration to change reception branch mapping precedence so Employee Master forced location wins before SA-code fallback mapping.
- New migration file: `supabase/migrations/20260611123000_prefer_employee_master_location_in_reception_trigger.sql`.
- Updated trigger function contract: `public.apply_sa_business_mapping_on_reception()` now reads `employee_master.location` first and only falls back to `%500A840%/%3001440%/%3000840%` branch mapping when location is blank.
- Added DB ledger entry `DBL-0006` with status `PROPOSED` pending manual migration apply and verification evidence.

## 2026-05-22

- Added initial living handbook system under `docs/shared/`.
- Added full handbook (`README.md`) covering architecture, domains, RBAC/RLS, runbook, and risks.
- Added mandatory docs-sync protocol (`SYNC_PROTOCOL.md`).
- Added impact mapping matrix (`DOCS_IMPACT_MATRIX.md`).
- Added real-state snapshot file (`CURRENT_STATE.md`).

## 2026-05-23

- Added RBAC daily standup checklist: `docs/Implementation_plans/RBAC-001_DAILY_STANDUP_CHECKLIST.md`.
- Added DB governance files:
	- `docs/shared/reference/DB_CHANGE_LEDGER.md`
	- `docs/shared/reference/DB_CHANGE_PROTOCOL.md`
- Added RBAC migration foundation file: `supabase/migrations/20260523120000_add_module_permission_helper_functions.sql`.
- Added DB ledger proposal entry: `DBL-0002`.
- Added executed migration archive folder: `supabase/exec_success_migrations/` with usage README.
- Updated migration/process docs to move verified SQL files out of `supabase/migrations/`.
- Updated RBAC implementation plan and index to include compact tracker and update conditions.
- Updated sync protocol to require DB ledger/protocol use for schema/RLS/function changes.
- Updated current-state snapshot to reflect deny-by-default frontend RBAC and new DB tracking governance.
- Updated DBL-0002 status to APPLIED after SQL editor execution.
- Added paired SQL verification workflow: each migration now requires a read-only check script in `supabase/sql_checks/`.
- Added check script for DBL-0002: `supabase/sql_checks/20260523120000_add_module_permission_helper_functions_checks.sql`.
- Verified DBL-0002 using read-only checks and archived migration to `supabase/exec_success_migrations/20260523120000_add_module_permission_helper_functions.sql`.
- Deleted the temporary DBL-0002 check script from `supabase/sql_checks/` after verification evidence was captured.
- Created migration to register AutoDoc as top-level module (DBL-0005):
	- Migration file: `supabase/migrations/20260523180000_add_autodoc_module.sql`
	- AutoDoc module: name=`autodoc`, label=`AutoDoc`, route=`/autodoc`, sort_order=9, active=true
	- Enables RBAC permission assignment for vehicle documentation workflows
	- Verified with all checks passing: module_creation_check=PASS, autodoc_module_details=COMPLETE, sequence_check=PASS
	- Updated ledger: DBL-0005 → VERIFIED
- Added Phase 3.3 RBAC hardening draft migration: `supabase/migrations/20260523143000_phase33_tighten_parts_import_rls.sql`.
- Added temporary paired verification script: `supabase/sql_checks/20260523143000_phase33_tighten_parts_import_rls_checks.sql`.
- Added DB ledger proposal entry: `DBL-0004`.
- Recorded DBL-0004 SQL Editor timeout during initial apply attempt.
- Added lock-safe retry migration: `supabase/migrations/20260523153000_phase33_tighten_parts_import_rls_locksafe_retry.sql`.
- Added paired lock-safe read-only verification script: `supabase/sql_checks/20260523153000_phase33_tighten_parts_import_rls_locksafe_retry_checks.sql`.
- Recorded that first lock-safe NOWAIT retry executed as no-op under active table locks (no RLS/policy state change).
- Added lock-timeout retry migration: `supabase/migrations/20260523162000_phase33_tighten_parts_import_rls_locktimeout_retry.sql`.
- Added read-only preflight/failure diagnostics script: `supabase/sql_checks/20260523170000_phase33_preflight_and_failure_diagnostics.sql`.
- Verified DBL-0004 in production via paired read-only checks (`READY`, `legacy_count=0`, `present_count=16`, `rls_count=5`).
- Archived successful DBL-0004 migration to `supabase/exec_success_migrations/20260523162000_phase33_tighten_parts_import_rls_locktimeout_retry.sql`.
- Removed temporary DBL-0004 check scripts from `supabase/sql_checks/` after verification evidence capture.

Template for future entries:

- Date:
- Change summary:
- Impacted files:
- Business logic change:
- Function-level contract change:
- RBAC/RLS change:
- Data/schema change:
- Docs updated by: