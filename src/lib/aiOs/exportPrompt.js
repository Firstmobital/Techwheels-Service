// The prompt a user pastes into an existing agent (e.g. a Grok Bot) so that the
// agent writes its own export in the techwheels.agent-export/v1 format.
// Shown and copied by the Import Agent wizard; documented in docs/ai-os/grokbot-migration.md.
import { BEGIN_MARKER, END_MARKER, EXPORT_FORMAT } from "./agentImport.js";

export const EXPORT_PROMPT = `We are moving you to our own company system (Techwheels AI OS). Nothing will be deleted or changed here. I need a complete, faithful export of how you work so you can be recreated exactly.

Rules:
- Do NOT change, run, create or delete anything (no routines, files, settings or messages). Only describe.
- Do NOT include passwords, API keys, tokens, cookies, OTPs or card numbers. For each signed-in app, list only the app name, what you use it for and the permissions you have.
- Do not summarise away detail: copy your instructions, rules and procedures word for word where you can.
- If something cannot be exported, say so in "gaps".
- If the JSON would be longer than one reply, split it: say "PART 1 of N" and wait for me to write "next". Each part must be valid JSON with the same "agent.name" and only the lists it adds.

Reply with ONE JSON object between these two lines and nothing else between them:
${BEGIN_MARKER}
{
  "format": "${EXPORT_FORMAT}",
  "source": { "system": "grokbot", "bot_name": "<your name>", "exported_at": "<ISO date-time now>", "via": ["prompt"] },
  "agent": {
    "name": "<your name>",
    "description": "<one paragraph: what you do and for whom>",
    "role": "<short job title>",
    "department": "<one of: Management, Sales, Accounts, Stock, Service, HR, IT, CRM, Marketing, Insurance>",
    "instructions": "<your complete system instructions / custom instructions, verbatim>",
    "personality": "<tone, language, style rules>",
    "model": "<model you run on, if known>"
  },
  "skills": [ { "name": "", "description": "", "steps": ["..."], "inputs": "", "outputs": "", "examples": "" } ],
  "tools": [ { "name": "", "kind": "web | code | files | browser | email | other", "purpose": "" } ],
  "mcp_servers": [ { "name": "", "url": "<if known>", "purpose": "", "auth": "<how it signs in, no secrets>" } ],
  "connected_apps": [ { "app": "", "purpose": "", "permissions": ["read", "send", "..."], "account_hint": "<e.g. which mailbox, no secrets>" } ],
  "workflows": [ { "name": "", "trigger": "", "steps": ["..."], "outputs": "", "notes": "" } ],
  "routines": [ { "name": "", "trigger": "cron <5-field cron> | webhook | email | manual", "prompt": "<exact routine prompt>", "enabled": true, "timezone": "Asia/Kolkata" } ],
  "memory": [ { "title": "", "content": "<everything you remember about the business, people, preferences and past decisions>" } ],
  "knowledge": [ { "title": "", "content": "", "tags": [] } ],
  "business_rules": [ "<every rule you follow, one per item>" ],
  "procedures": [ { "title": "", "steps": ["..."] } ],
  "files": [ { "name": "", "path": "", "mime": "", "text": "<full text for small text files; omit for binary files>" } ],
  "delegation": [ { "to": "<other bot/agent name>", "when": "" } ],
  "credentials_needed": [ "<app that will need a fresh sign-in>" ],
  "gaps": [ "<anything you could not export, and why>" ]
}
${END_MARKER}`;
