// Runs under both `node --test` and `vitest run`.
const { test } = globalThis.process?.env?.VITEST ? await import("vitest") : await import("node:test");
import assert from 'node:assert/strict';
import { parseCron, nextRun, nextRuns, isValidCron, expandCronMacro } from './cron.js';
import { validateSteps, readySteps, runOutcome, renderTemplate, eventMatches, hasCycle } from './workflow.js';
import { costUsd, budgetState, checkOperation, checkDelegation, checkMessaging, branchScope, moduleAllowed, runnerHealth, monthSpend } from './policy.js';
import {
  emptyAgent, validateAgent, validateAgentBasics, validateAgentSecurity, agentSecurityPatch, safeAgentSecurity, parseCsvList, parseHostList,
  httpsHost, validateGuardrails, DEFAULT_GUARDRAILS, AGENT_SECURITY_FIELDS,
} from './constants.js';

// ── cron ──────────────────────────────────────────────────────────────────────
test('cron parses lists, ranges, steps and names', () => {
  const c = parseCron('*/15 9-17 * JAN,MAR MON-FRI');
  assert.deepEqual([...c.minute].sort((a, b) => a - b), [0, 15, 30, 45]);
  assert.equal(c.hour.size, 9);
  assert.deepEqual([...c.month].sort(), [1, 3]);
  assert.deepEqual([...c.dow].sort(), [1, 2, 3, 4, 5]);
  assert.ok(parseCron('0 0 * * 7').dow.has(0), '7 means Sunday');
  assert.equal(isValidCron('@daily'), true);
  for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '5-1 * * * *', '*/0 * * * *', 'x * * * *']) {
    assert.equal(isValidCron(bad), false, bad);
  }
});

test('cron next run honours Asia/Kolkata wall clock', () => {
  // 2026-12-15 03:00Z = 08:30 IST (Tuesday). Next "30 9 * * 1-6" is 09:30 IST same day = 04:00Z.
  const from = new Date('2026-12-15T03:00:00Z');
  assert.equal(nextRun('30 9 * * 1-6', from, 'Asia/Kolkata').toISOString(), '2026-12-15T04:00:00.000Z');
  // Strictly after: at exactly 04:00Z the next run is the following day.
  assert.equal(nextRun('30 9 * * 1-6', new Date('2026-12-15T04:00:00Z'), 'Asia/Kolkata').toISOString(), '2026-12-16T04:00:00.000Z');
  // Saturday 2026-12-19 09:30 IST, then skip Sunday to Monday 21st.
  const runs = nextRuns('30 9 * * 1-6', 3, new Date('2026-12-18T05:00:00Z'), 'Asia/Kolkata').map((d) => d.toISOString());
  assert.deepEqual(runs, ['2026-12-19T04:00:00.000Z', '2026-12-21T04:00:00.000Z', '2026-12-22T04:00:00.000Z']);
});

test('cron handles month rollover, DOM/DOW OR rule and DST zones', () => {
  assert.equal(nextRun('0 9 1 * *', new Date('2026-12-15T00:00:00Z'), 'UTC').toISOString(), '2027-01-01T09:00:00.000Z');
  // "13th OR Friday": from Mon 2026-12-07, Friday 11th comes before the 13th.
  assert.equal(nextRun('0 0 13 * 5', new Date('2026-12-07T00:00:00Z'), 'UTC').toISOString(), '2026-12-11T00:00:00.000Z');
  // New York: 9am EST = 14:00Z in winter, 9am EDT = 13:00Z in summer.
  assert.equal(nextRun('0 9 * * *', new Date('2026-12-15T00:00:00Z'), 'America/New_York').toISOString(), '2026-12-15T14:00:00.000Z');
  assert.equal(nextRun('0 9 * * *', new Date('2026-07-15T00:00:00Z'), 'America/New_York').toISOString(), '2026-07-15T13:00:00.000Z');
  assert.equal(nextRun('0 0 30 2 *', new Date('2026-01-01T00:00:00Z'), 'UTC'), null, 'Feb 30 never happens');
});

// ── workflows ────────────────────────────────────────────────────────────────
const steps = [
  { key: 'collect', agent_id: 'a1', instruction: 'Collect overdue follow-ups for {{input.branch}}' },
  { key: 'review', agent_id: 'a2', instruction: 'Review: {{steps.collect.output}}', depends_on: ['collect'] },
  { key: 'notify', agent_id: 'a3', instruction: 'Notify about {{steps.review.output}} and {{steps.collect.output}}', depends_on: ['review'], requires_approval: true },
];

test('workflow validation catches structural problems', () => {
  assert.deepEqual(validateSteps(steps, new Set(['a1', 'a2', 'a3'])), []);
  assert.match(validateSteps([]).join(), /at least one step/);
  assert.match(validateSteps([{ key: 'A', agent_id: 'x', instruction: 'y' }]).join(), /lowercase/);
  assert.match(validateSteps([...steps, { ...steps[0] }]).join(), /duplicate key/);
  assert.match(validateSteps(steps, new Set(['a1'])).join(), /no longer exists/);
  assert.match(validateSteps([{ key: 'a', agent_id: 'x', instruction: 'x', depends_on: ['zz'] }]).join(), /unknown step/);
  assert.match(validateSteps([{ key: 'a', agent_id: 'x', instruction: '{{steps.b.output}}' }, { key: 'b', agent_id: 'x', instruction: 'x' }]).join(), /does not depend/);
  const loop = [{ key: 'a', agent_id: 'x', instruction: 'x', depends_on: ['b'] }, { key: 'b', agent_id: 'x', instruction: 'x', depends_on: ['a'] }];
  assert.equal(hasCycle(loop), true);
  assert.match(validateSteps(loop).join(), /loop/);
});

test('workflow progression and outcome', () => {
  assert.deepEqual(readySteps(steps, {}).map((s) => s.key), ['collect']);
  assert.deepEqual(readySteps(steps, { collect: { status: 'running' } }), []);
  assert.deepEqual(readySteps(steps, { collect: { status: 'completed' } }).map((s) => s.key), ['review']);
  assert.equal(runOutcome(steps, { collect: { status: 'completed' } }), 'running');
  assert.equal(runOutcome(steps, { collect: { status: 'failed' } }), 'failed');
  assert.equal(runOutcome(steps, Object.fromEntries(steps.map((s) => [s.key, { status: 'completed' }]))), 'completed');
});

test('templates render paths and never execute code', () => {
  const ctx = { input: { branch: 'Jaipur', n: 3 }, steps: { collect: { output: 'five cases' } } };
  assert.equal(renderTemplate(steps[0].instruction, ctx), 'Collect overdue follow-ups for Jaipur');
  assert.equal(renderTemplate('{{ input.n }} {{steps.collect.output}} {{missing.x}} {{constructor.name}}', ctx), '3 five cases  ');
  assert.equal(renderTemplate('{{input}}', { input: { a: 1 } }), '{"a":1}');
  assert.equal(renderTemplate('{{input.long}}', { input: { long: 'x'.repeat(20) } }, 5), 'xxxxx…');
});

test('event matching with wildcard and filters', () => {
  const ev = { event_type: 'booking.created', payload: { location_id: 4 } };
  assert.equal(eventMatches({ events: ['booking.created'] }, ev), true);
  assert.equal(eventMatches({ events: ['booking.*'] }, ev), true);
  assert.equal(eventMatches({ events: ['lead.created'] }, ev), false);
  assert.equal(eventMatches({ events: ['booking.created'], filter: { location_id: 4 } }, ev), true);
  assert.equal(eventMatches({ events: ['booking.created'], filter: { location_id: 5 } }, ev), false);
  assert.equal(eventMatches({}, ev), false);
});

// ── policy ───────────────────────────────────────────────────────────────────
const agent = {
  name: 'Sales Auditor',
  access: { branches: ['Sitapura', ' Ajmer Road '], modules: ['job_cards'], operations: ['read', 'delegate', 'external_send'] },
  approval_required: ['external_send'],
  can_delegate_to: ['coo'],
  can_message: ['coo'],
};

test('operation, delegation and messaging policy', () => {
  assert.deepEqual(checkOperation(agent, 'read'), { allowed: true, approval: false });
  assert.deepEqual(checkOperation(agent, 'external_send'), { allowed: true, approval: true });
  assert.equal(checkOperation(agent, 'crm_write').allowed, false);
  assert.equal(checkDelegation(agent, 'coo', 0, 3).allowed, true);
  assert.equal(checkDelegation(agent, 'dev', 0, 3).allowed, false);
  assert.equal(checkDelegation(agent, 'coo', 3, 3).allowed, false, 'depth limit');
  assert.equal(checkMessaging(agent, 'coo').allowed, false, 'message op not granted');
  assert.deepEqual(branchScope(agent), ['Sitapura', 'Ajmer Road']);
  assert.equal(branchScope({ access: { branches: [] } }), null);
  assert.equal(moduleAllowed(agent, 'job_cards'), true);
  assert.equal(moduleAllowed(agent, 'parts'), false);
});

test('cost and budget', () => {
  assert.deepEqual(costUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 100_000 }), { cost: 6, priced: true });
  assert.deepEqual(costUsd('claude-opus-5-5', { cache_read_tokens: 1_000_000 }), { cost: 0.2, priced: true });
  assert.deepEqual(costUsd('unknown-model', { input_tokens: 5 }), { cost: 0, priced: false });
  assert.equal(budgetState(5, 25).state, 'ok');
  assert.equal(budgetState(21, 25).state, 'warning');
  assert.equal(budgetState(25, 25).state, 'exceeded');
  assert.equal(budgetState(0, 0).state, 'exceeded', 'zero budget blocks paid execution');
});

test('runner health', () => {
  const now = Date.parse('2026-12-15T10:00:00Z');
  assert.equal(runnerHealth({ status: 'online', last_heartbeat_at: '2026-12-15T09:59:40Z' }, now), 'online');
  assert.equal(runnerHealth({ status: 'online', last_heartbeat_at: '2026-12-15T09:58:30Z' }, now), 'degraded');
  assert.equal(runnerHealth({ status: 'online', last_heartbeat_at: '2026-12-15T09:50:00Z' }, now), 'offline');
  assert.equal(runnerHealth(null, now), 'offline');
});

test('agent validation', () => {
  const a = { ...emptyAgent(), name: 'X', instructions: 'Do things' };
  assert.deepEqual(validateAgent(a), []);
  assert.match(validateAgent({ ...a, name: '' }).join(), /Name is required/);
  assert.match(validateAgent({ ...a, can_delegate_to: ['y'] }).join(), /delegate/);
  assert.match(validateAgent({ ...a, execution_mode: 'continuous', trigger_config: {} }).join(), /interval/);
  assert.match(validateAgent({ ...a, execution_mode: 'event' }).join(), /event type/);
  assert.match(validateAgent({ ...a, provider: 'Custom' }).join(), /endpoint/);
  assert.deepEqual(validateAgent({ ...a, provider: 'Cursor', execution_environment: 'switch' }), []);
  assert.match(validateAgent({ ...a, engine_config: { endpoint_url: 'http://x' } }).join(), /https/);
  assert.match(validateAgent({ ...a, engine_config: { secret_env: 'SUPABASE_SERVICE_ROLE_KEY' } }).join(), /AI_OS_SECRET_/);
  assert.match(validateAgent({ ...a, timeout_seconds: 5 }).join(), /Timeout/);
});

// ── security split, spend, parsing helpers ───────────────────────────────────
test('cron macros expand to 5-field expressions before saving', () => {
  assert.equal(expandCronMacro('@daily'), '0 0 * * *');
  assert.equal(expandCronMacro(' @HOURLY '), '0 * * * *');
  assert.equal(expandCronMacro('30 9 * * 1-6'), '30 9 * * 1-6');
  for (const m of ['@hourly', '@daily', '@weekly', '@monthly', '@midnight']) assert.ok(expandCronMacro(m).length >= 9, m);
});

test('agent validation splits basics from security fields', () => {
  const a = { ...emptyAgent(), name: 'X', instructions: 'Do' };
  assert.deepEqual(validateAgentBasics({ ...a, provider: 'Custom' }), [], 'endpoint is a security field');
  assert.match(validateAgentSecurity({ ...a, provider: 'Custom' }).join(), /endpoint/);
  const withEngine = { ...a, provider: 'Custom', engine_config: { endpoint_url: 'https://Agents.Example.com/run' } };
  assert.deepEqual(validateAgentSecurity(withEngine, { allowedEngineHosts: ['agents.example.com'] }), []);
  assert.match(validateAgentSecurity(withEngine, { allowedEngineHosts: [] }).join(), /not in the allowed engine hosts/);
  assert.deepEqual(validateAgentSecurity(withEngine), [], 'host list unknown: server decides');
  assert.equal(httpsHost('http://x.com'), null);
  assert.equal(httpsHost('https://A.b.com:8443/x'), 'a.b.com');
});

test('agentSecurityPatch sends every field for new agents, only changes otherwise', () => {
  const draft = { ...emptyAgent(), approval_required: ['delegate'] };
  const full = agentSecurityPatch(draft, null, ['crm_write', 'external_send']);
  assert.deepEqual(Object.keys(full).sort(), [...AGENT_SECURITY_FIELDS].sort());
  assert.deepEqual(full.approval_required, ['crm_write', 'delegate', 'external_send']);
  const saved = { ...emptyAgent(), access: { operations: ['read'], modules: [], branches: [] }, monthly_budget_usd: '25.00' };
  const same = { ...saved, access: { branches: [], modules: [], operations: ['read'] }, tools: [...saved.tools].reverse() };
  assert.deepEqual(agentSecurityPatch(same, saved, []), {}, 'key order, array order and numeric strings are not changes');
  assert.deepEqual(agentSecurityPatch({ ...same, monthly_budget_usd: '40' }, saved, []), { monthly_budget_usd: 40 });
  const p = agentSecurityPatch({ ...same, engine_config: { endpoint_url: '', effort: 'max' } }, saved, []);
  assert.deepEqual(p, { engine_config: { effort: 'max' } }, 'empty engine values are dropped');
  const safe = safeAgentSecurity(['github_write', 'crm_write']);
  assert.deepEqual(safe.approval_required, ['crm_write', 'github_write']);
  assert.equal(safe.access.include_contact_details, false);
  assert.deepEqual(safe.tools, []);
});

test('list, host and guardrail parsing', () => {
  assert.deepEqual(parseCsvList('booking.created, lead.*,, '), ['booking.created', 'lead.*']);
  assert.deepEqual(parseHostList('b.example.com\nA.example.com, a.example.com').hosts, ['a.example.com', 'b.example.com']);
  assert.equal(parseHostList('https://x.com/path').errors.length, 1);
  assert.equal(parseHostList('').hosts.length, 0);
  assert.deepEqual(validateGuardrails(DEFAULT_GUARDRAILS), []);
  assert.match(validateGuardrails({ ...DEFAULT_GUARDRAILS, max_chars: 50 }).join(), /100–20000/);
  assert.match(validateGuardrails({ ...DEFAULT_GUARDRAILS, enabled: 'yes' }).join(), /enabled/);
});

test('month spend normalisation', () => {
  const m = monthSpend({ month_start: '2026-12-01', org_usd: '612.5', agents: { a: 600, b: '12.5' } });
  assert.equal(m.org, 612.5);
  assert.equal(m.of('b'), 12.5);
  assert.equal(m.of('missing'), 0);
  assert.equal(monthSpend(null).org, 0);
});
