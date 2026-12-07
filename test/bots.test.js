// Tests for src/bots.ts, the Bots view's wording. Run with `npm test` (which compiles first).
const test = require('node:test');
const assert = require('node:assert/strict');
const { ago, botSummary, botTooltip, runMarkdown, validateBotName, enableReview, needsEnabling, crewLine } = require('../out/bots.js');

const now = Date.parse('2026-12-06T12:00:00Z');
const run = (over = {}) => ({
  id: 'r1', trigger: 'a failed CI run', startedAt: '2026-12-06T11:55:00Z', endedAt: '2026-12-06T11:57:00Z',
  sessionId: 's', outcome: 'complete', score: 0.9, missing: null, report: 'Fixed it.', toolCalls: 4,
  inputTokens: 1000, outputTokens: 200, denied: [], filesChanged: [], error: null, ...over,
});
const bot = (over = {}) => ({
  name: 'medic', description: 'Keeps main green', goal: 'CI passes', model: null, tools: null,
  triggers: [], allow: [], workspace: 'shared', budget: { maxWakesPerDay: 24, maxAudits: 5, maxMinutes: 30 },
  paused: false, busy: null, wakesToday: 2, lastRun: null, pendingInbox: 0, unreadMail: 0,
  sessionId: null, sourcePath: '/p/.fuseraft/bots/medic.md', stateDir: '/h/bots/p/medic', ...over,
});

test('ago counts minutes, hours and days', () => {
  assert.equal(ago(null, now), 'never');
  assert.equal(ago('2026-12-06T11:59:40Z', now), 'just now');
  assert.equal(ago('2026-12-06T11:55:00Z', now), '5m ago');
  assert.equal(ago('2026-12-06T09:00:00Z', now), '3h ago');
  assert.equal(ago('2026-12-04T12:00:00Z', now), '2d ago');
});

test('the summary says what the bot is doing, then what waits on you', () => {
  assert.equal(botSummary(bot(), now), 'never woken');
  assert.equal(botSummary(bot({ lastRun: run() }), now), 'complete 5m ago');
  assert.equal(botSummary(bot({ lastRun: run(), pendingInbox: 2 }), now), 'complete 5m ago · 2 waiting on you');
  assert.equal(botSummary(bot({ busy: 'a wake (pid 1, since 11:58)' }), now), 'awake');
  assert.equal(botSummary(bot({ busy: 'a chat (pid 1, since 11:58)' }), now), 'in a chat');
  assert.equal(botSummary(bot({ paused: true, lastRun: run() }), now), 'paused');
});

test('the tooltip names tools, approvals and workspace in words', () => {
  const t = botTooltip(bot({ tools: ['*'], allow: ['shell: dotnet test'], workspace: 'worktree' }));
  assert.match(t, /\*\*Tools:\*\* all/);
  assert.match(t, /`shell: dotnet test`/);
  assert.match(t, /branch bots\/medic/);
  assert.match(botTooltip(bot()), /read-only/);
  assert.match(botTooltip(bot()), /nothing that needs approval/);
});

test('a run renders its outcome, denials, changes and report', () => {
  const md = runMarkdown(run({ outcome: 'blocked', score: 0.4, missing: 'Needs a token', denied: ['run `git push`'], filesChanged: ['a.cs'] }));
  assert.match(md, /: blocked/);
  assert.match(md, /2\.0 min · 4 tool calls · 1,200 tokens/);
  assert.match(md, /Judge \(40%\): Needs a token/);
  assert.match(md, /Denied: run `git push`/);
  assert.match(md, /Changed: `a\.cs`/);
  assert.match(md, /Fixed it\./);
});

test('bot names follow the CLI rule', () => {
  assert.equal(validateBotName('ci-medic'), undefined);
  assert.ok(validateBotName('CI Medic'));
  assert.ok(validateBotName('-x'));
});

test('a bot that is not enabled says so before anything else', () => {
  assert.equal(needsEnabling(bot()), false);
  assert.equal(needsEnabling(bot({ enablement: 'enabled' })), false);
  assert.equal(botSummary(bot({ enablement: 'notEnabled', lastRun: run(), pendingInbox: 1 }), now), 'not enabled · 1 waiting on you');
  assert.equal(botSummary(bot({ enablement: 'changed' }), now), 'changed: enable again');
  assert.match(botTooltip(bot({ enablement: 'changed' })), /\*\*Off:\*\* what it may do changed/);
});

test('the enable review names what the bot may do and warns about the risky parts', () => {
  const quiet = enableReview(bot());
  assert.match(quiet, /Tools: read-only/);
  assert.match(quiet, /Allowed with nobody asked: nothing that needs approval/);
  assert.doesNotMatch(quiet, /any shell command/);

  const loud = enableReview(bot({
    tools: ['*'], allow: ['shell', 'write_file'], workspace: 'worktree',
    triggers: [{ kind: 'event', cron: null, event: 'ciFailed', description: 'a failed CI run on main', next: null }],
    budget: { maxWakesPerDay: 24, maxAudits: 5, maxMinutes: 30, maxTokens: 6000000, maxTokensPerDay: 30000000 },
  }));
  assert.match(loud, /Tools: all/);
  assert.match(loud, /its own worktree \(branch bots\/medic\)/);
  assert.match(loud, /6,000,000 tokens per wake/);
  assert.match(loud, /any shell command/);
  assert.match(loud, /GitHub events wake it/);
});

test('ask and deny rules show in the tooltip and the enable review, and are left out when absent', () => {
  const b = bot({ ask: ['shell: gh release'], deny: ['path: infra/**'] });
  assert.match(botTooltip(b), /\*\*Asks you every time:\*\* `shell: gh release`/);
  assert.match(botTooltip(b), /\*\*Refused:\*\* `path: infra\/\*\*`/);
  assert.match(enableReview(b), /A person approves every time: shell: gh release/);
  assert.match(enableReview(b), /Refused outright: path: infra\/\*\*/);
  assert.doesNotMatch(botTooltip(bot()), /Refused|Asks you/);
});

test('an ask rule shows who may approve it when the bot file names anyone', () => {
  const b = bot({ ask: ['shell: gh release', 'shell: terraform'], approvers: { 'shell: terraform': ['owner', 'sam'] } });
  assert.match(botTooltip(b), /`shell: gh release`, `shell: terraform` \(approved by owner, sam\)/);
  assert.match(enableReview(b), /A person approves every time: shell: gh release, shell: terraform \(approved by owner, sam\)/);
});

test('a personal bot says so first', () => {
  assert.equal(botSummary(bot({ personal: true }), now), 'personal · never woken');
});

test('the crew line says where the shared bots run, and nothing without a shared crew', () => {
  const crew = (over = {}) => ({ mode: 'local', holder: null, renewedAt: null, expiresAt: null, problem: null, leaseOff: false, tookOverFrom: null, ...over });
  assert.equal(crewLine(crew(), now), null);
  assert.equal(crewLine(crew({ mode: 'here' }), now).label, 'Crew: this machine');
  const elsewhere = crewLine(crew({ mode: 'elsewhere', holder: 'scott on desktop', renewedAt: '2026-12-06T11:55:00Z' }), now);
  assert.equal(elsewhere.label, 'Crew: scott on desktop');
  assert.match(elsewhere.detail, /checked in 5m ago.*personal bots do/);
  assert.match(crewLine(crew({ mode: 'unavailable', problem: "couldn't reach origin." }), now).detail, /couldn't reach origin\. Shared bots don't wake/);
});
