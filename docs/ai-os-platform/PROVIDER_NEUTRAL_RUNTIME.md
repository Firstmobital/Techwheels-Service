# AI employees work the same with every AI provider (DBL-0378)

An employee is its instructions, its tools and its rules. The provider (Claude Code, Cursor, Codex, ...) only thinks.
What a provider cannot do is handled in the AI OS, never in the employee.

## What went wrong when four employees moved from Claude Code to Cursor (30 Dec 2026)

| Seen | Cause | Now |
|---|---|---|
| Planning text, no saved result | Cursor was started with `--mode plan`, a read-only mode | Normal mode; shell and file writing denied in `.cursor/cli.json` |
| The same look-up again and again, two at once in one browser | Cursor drops a tool call after 60 seconds; DMS look-ups take minutes | A slow tool answers with a ticket, `wait_for_result` collects it; calls run one at a time; the same open question is asked once |
| Same photos looked at many times | Each reminder started a new chat without memory | The same chat goes on (`--resume`); else the newest results are given in full |
| A made-up "Test line" became a draft | Lists sent as text crashed the save tool; a trial with 2 lines was then accepted | `toolInput.js` shapes the arguments for all providers; trial drafts are refused |
| Task "finished" without a result | The end was judged by the name of a tool that was called | Only a successful save (`final: true`) ends an estimate; nothing runs after it |
| Many sign-ins, Session Warnings | Sign-in per look-up; EV Estimate and the live view used a second browser; sign-out after the login was given back; browser closed without sign-out | One browser and one session per login (`DMS_SESSION.md`), handed only to the next task of the same employee, signed out with proof at the end |
| Estimate failed because the login was busy | A busy login was an error | The task keeps its work and goes on later (2 to 60 minutes, 10 times, about 5 hours), then a person is told |
| "At most 20 searches" | Fixed limits in the tools | No limit; a call reads for 10 minutes, keeps what it has and says what is still to read |

## Adding or updating a provider

1. Add its profile in `agent-server/src/runtimes/profiles.js`. Say what it cannot do: `toolCallLimitMs` (drops slow calls), `canResume`.
2. `agent-server/test/providerParity.test.js` runs over all profiles and must pass.
3. After a new CLI version: check `--help` for its modes and its tool time.

## Rules for tools

- `final: true`: the work is saved, the task is done.
- `later: "why"`: something outside is in the way; an estimate goes on by itself later.
- No fixed "at most N": read what fits in the time, keep it, say what is left.
- All DMS work goes through `createDmsSession`. No tool signs in or out by itself.
