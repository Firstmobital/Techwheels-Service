# DMS session: one rule for every AI employee

Siebel (Tata DMS) allows **one session per login**. A session that is left behind blocks the login for 15 to 20 minutes and gives
a "Session Warning". So the system, not the AI, owns the session. The AI provider (Claude Code, Cursor, Codex, Ollama) can be changed
without changing any of this. It applies to every employee whose browser `start_url` is a Siebel address.

| Step | Where |
|---|---|
| The login is reserved for one session, renewed every minute (5 minutes long) | `agent-server/src/dmsLogin.js`, `ai_os_dms_lease` (DBL-0379) |
| One task per login at a time, and first all due tasks of the employee who is signed in | `ai_os_runner_claim_tasks` (DBL-0378, DBL-0379) |
| What an interrupted run left behind is ended first, then the system signs in, then the AI starts | `dmsLogin.js`, `browser-host/src/session.js` |
| The next due task of the same employee continues in the same session. Another employee gets its own sign-in, after a proven sign-out | `dmsLogin.js` |
| Sign-out is proven: after Logoff the start page must ask for a new sign-in | `browser-host/src/session.js` |
| The login is given back only after that proof; otherwise it stays reserved until the lease runs out | `dmsLogin.js` |

- A task that failed or left unsaved fields does not hand its page on: the next task gets a fresh sign-in.
- Closing, clearing, idle clean-up and stopping the browser server sign out first. After a crash the saved cookies are used to end the old session.
- Someone else's session is never ended. A job card task reports WAITING; other tasks go back to the queue.
- A login in use by another AI server or taken over by a person: back to the queue, not counted as a try, 2 to 60 minutes later each time. After about five hours the task fails so a person hears about it.
- The fixed look-ups (estimate) go on in one session for the whole task (`dmsSession.js`). The invoice script signs out after each car, because the DMS opens its report window once per sign-in.
- A refused password is tried once only, then not again for 30 minutes (a second try can lock the Tata account).
- The `SIGNED_OUT:` line of a report is written by the system. Proof is in the activity log: `dms.signed_in`, `dms.session_continued`, `dms.signed_out`, `dms.sign_out_failed`, `dms.waiting`.
- A resumed run is told to search the DMS again before it creates anything. The transaction ledger still blocks a second New click.

## Accident job cards: pick lists and lost rows (DBL-0380)

- `browser_siebel_lov` (`browser-host/src/lov.js`) opens the field's own list, clicks the exact value and then reads the cell again. Tab replaces the box by text, so the box itself is no proof. If the value is not offered, the error names the choices of the DMS. It never presses Escape: in a list row that throws the row away.
- "Service Requests:New" works once per car. If its row was never saved, `job_card_draft_check` searches the DMS by registration and chassis, all pages. No SR on or after the day of the click: New is allowed once more. An SR found: the run goes on with it. Anything unclear: New stays blocked. Words in the AI's report never clear the record.
- A technical failure is tried again by itself after 5, 20, 60 and 180 minutes, without an alert. Staff hear about real reasons (another open SR, wrong KM or chassis) and about a car that still fails after that.

Restarts: `deploy.sh` waits until no AI task runs (at most 10 minutes, then it stops without deploying). On a normal stop the agent servers
finish their running tasks (up to 13 minutes) and the browser server signs out. Never restart `browser-host` alone while a task runs.

Cause of the warnings of 30 Dec 2026: the browser server was replaced by a deploy one second after an employee clicked New; the reopened
browser loaded the last page and so opened a second session. "Recover browser" and a sign-out that was never checked did the same.

### The question behind "Accident" (31 Dec 2026)

When Service Type "Accident" is picked, the DMS asks "Kindly Ensure to re-check correct contact details of this Customer (Contact No & Email id)…". With Cancel it takes the choice back, and the save then says "'Service Type' is a required field". The pick list step answers this one reminder with OK (`LOV_REMINDERS` in `browser-host/src/lov.js`) and tells the employee, who writes it in the report. Every other question is still answered with Cancel, and the error names it.
