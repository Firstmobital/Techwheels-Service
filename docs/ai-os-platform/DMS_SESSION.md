# DMS session: one rule for every AI employee

Siebel (Tata DMS) allows **one session per login**. A session that is left behind blocks the login for 15 to 20 minutes and gives
a "Session Warning". So the system, not the AI, owns the session. The AI provider (Claude Code, Cursor, Codex, Ollama) can be changed
without changing any of this. It applies to every employee whose browser `start_url` is a Siebel address.

| Step | Where |
|---|---|
| The login is reserved for one session, renewed every minute (5 minutes long) | `agent-server/src/dmsSession.js`, `ai_os_dms_lease` (DBL-0378) |
| Only one task per login is taken from the queue | `ai_os_runner_claim_tasks` (DBL-0378) |
| What an interrupted run left behind is ended first, then the system signs in, then the AI starts | `dmsSession.js`, `browser-host/src/session.js` |
| The next due task of the same login continues in the same session, also for another employee | `dmsSession.js` |
| Sign-out is proven: after Logoff the start page must ask for a new sign-in | `browser-host/src/session.js` |
| The login is given back only after that proof; otherwise it stays reserved until the lease runs out | `dmsSession.js` |

- A task that failed or left unsaved fields does not hand its page on: the next task gets a fresh sign-in.
- Closing, clearing, idle clean-up and stopping the browser server sign out first. After a crash the saved cookies are used to end the old session.
- Someone else's session is never ended. A job card task reports WAITING; other tasks go back to the queue for 15 minutes.
- A login in use by another AI server or taken over by a person: back to the queue for 2 minutes, not counted as a try. After six hours the task fails so a person hears about it.
- A refused password is tried once only (a second try can lock the Tata account).
- The `SIGNED_OUT:` line of a report is written by the system. Proof is in the activity log: `dms.signed_in`, `dms.session_continued`, `dms.signed_out`, `dms.sign_out_failed`, `dms.waiting`.
- A resumed run is told to search the DMS again before it creates anything. The transaction ledger still blocks a second New click.

Restarts: `deploy.sh` waits until no AI task runs (at most 10 minutes, then it stops without deploying). On a normal stop the agent servers
finish their running tasks (up to 13 minutes) and the browser server signs out. Never restart `browser-host` alone while a task runs.

Cause of the warnings of 30 Dec 2026: the browser server was replaced by a deploy one second after an employee clicked New; the reopened
browser loaded the last page and so opened a second session. "Recover browser" and a sign-out that was never checked did the same.
