// The bots of a workspace as the CLI describes them (`fuseraft bot list|inbox|log --json`, docs/protocol.md#bot),
// and how the Bots view words them. No vscode import, so the wording is testable under plain node.

export interface BotRun {
    id: string;
    trigger: string;
    startedAt: string;
    endedAt: string | null;
    sessionId: string | null;
    outcome: string;
    score: number | null;
    missing: string | null;
    report: string | null;
    toolCalls: number;
    inputTokens: number;
    outputTokens: number;
    denied: string[];
    filesChanged: string[];
    error: string | null;
}

export interface BotTrigger {
    kind: 'cron' | 'event';
    cron: string | null;
    event: string | null;
    description: string;
    next: string | null;
}

export interface BotInfo {
    name: string;
    description: string;
    goal: string;
    model: string | null;
    tools: string[] | null;
    triggers: BotTrigger[];
    allow: string[];
    /** approvals.ask: a person approves each time (CLI 1.41.0+). */
    ask?: string[];
    /** approvals.deny: refused outright (CLI 1.41.0+). */
    deny?: string[];
    /** approvals.approvers: who may approve each ask rule that names anyone (CLI 1.41.0+). */
    approvers?: Record<string, string[]>;
    workspace: 'shared' | 'worktree';
    budget: { maxWakesPerDay: number; maxAudits: number; maxMinutes: number; maxTokens?: number; maxTokensPerDay?: number };
    paused: boolean;
    busy: string | null;
    wakesToday: number;
    lastRun: BotRun | null;
    pendingInbox: number;
    unreadMail: number;
    sessionId: string | null;
    sourcePath: string;
    stateDir: string;
    /** Whether a person has enabled the bot here, and its file is unchanged since (CLI 1.40+; absent means enabled). */
    enablement?: 'enabled' | 'notEnabled' | 'changed';
    tokensToday?: number;
    /** A personal bot: it runs on the machine it's defined on, outside the project's crew (CLI 1.41+). */
    personal?: boolean;
}

/** Where the project's shared bots run, as `crew status --json` says (CLI 1.41+). */
export interface CrewInfo {
    mode: 'local' | 'here' | 'elsewhere' | 'unavailable';
    holder: string | null;
    renewedAt: string | null;
    expiresAt: string | null;
    problem: string | null;
    leaseOff: boolean;
    tookOverFrom: string | null;
}

/** The crew's line in the Bots view; null when there's nothing to say (no shared crew). */
export function crewLine(crew: CrewInfo, now = Date.now()): { label: string; detail: string } | null {
    switch (crew.mode) {
        case 'here':
            return { label: 'Crew: this machine', detail: 'The shared bots run here, and on no other machine.' };
        case 'elsewhere':
            return {
                label: `Crew: ${crew.holder ?? 'another machine'}`,
                detail: `The shared bots run on ${crew.holder ?? 'another machine'}${crew.renewedAt ? `, checked in ${ago(crew.renewedAt, now)}` : ''}. They don't wake here; personal bots do.`,
            };
        case 'unavailable':
            return { label: 'Crew: unknown', detail: `${crew.problem ?? "Where the crew runs couldn't be checked."} Shared bots don't wake until it can be.` };
        default:
            return null;
    }
}

/** True when nothing wakes the bot until a person enables it (again). */
export function needsEnabling(bot: BotInfo): boolean {
    return bot.enablement === 'notEnabled' || bot.enablement === 'changed';
}

export interface BotInboxItem {
    bot: string;
    id: string;
    kind: 'approval' | 'question';
    status: string;
    description: string;
    suggestedRule: string | null;
    createdAt: string;
}

/** "5m ago", "3h ago", "2d ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
    if (!iso) { return 'never'; }
    const mins = Math.floor((now - Date.parse(iso)) / 60_000);
    if (!Number.isFinite(mins)) { return ''; }
    if (mins < 1) { return 'just now'; }
    if (mins < 60) { return `${mins}m ago`; }
    if (mins < 24 * 60) { return `${Math.floor(mins / 60)}h ago`; }
    return `${Math.floor(mins / (24 * 60))}d ago`;
}

/** The line beside a bot's name: what it's doing or how its last wake went, and what's waiting for you. */
export function botSummary(bot: BotInfo, now = Date.now()): string {
    const parts: string[] = [];
    if (bot.personal) { parts.push('personal'); }
    if (needsEnabling(bot) && !bot.busy) { parts.push(bot.enablement === 'changed' ? 'changed: enable again' : 'not enabled'); }
    else if (bot.busy) { parts.push(bot.busy.startsWith('a chat') ? 'in a chat' : 'awake'); }
    else if (bot.paused) { parts.push('paused'); }
    else if (bot.lastRun) { parts.push(`${bot.lastRun.outcome} ${ago(bot.lastRun.startedAt, now)}`); }
    else { parts.push('never woken'); }
    if (bot.pendingInbox > 0) { parts.push(`${bot.pendingInbox} waiting on you`); }
    return parts.join(' · ');
}

/** The hover for a bot: goal, triggers, budget, approvals. */
/** An ask rule, with who may approve it when the bot file names anyone. */
function askRule(bot: BotInfo, rule: string, code: boolean): string {
    const who = bot.approvers?.[rule];
    const text = code ? `\`${rule}\`` : rule;
    return who?.length ? `${text} (approved by ${who.join(', ')})` : text;
}

export function botTooltip(bot: BotInfo): string {
    const lines = [`**${bot.name}**: ${bot.description}`, '', `**Goal:** ${bot.goal}`, ''];
    lines.push(bot.triggers.length
        ? `**Wakes on:** ${bot.triggers.map(t => t.description + (t.next ? ` (next ${new Date(t.next).toLocaleString()})` : '')).join('; ')}`
        : '**Wakes on:** nothing yet, only when you wake it');
    lines.push('', `**Tools:** ${bot.tools === null ? 'read-only' : bot.tools.includes('*') ? 'all' : bot.tools.join(', ')}`);
    lines.push('', `**Allowed unattended:** ${bot.allow.length ? bot.allow.map(a => `\`${a}\``).join(', ') : 'nothing that needs approval'}`);
    if (bot.ask?.length) { lines.push('', `**Asks you every time:** ${bot.ask.map(a => askRule(bot, a, true)).join(', ')}`); }
    if (bot.deny?.length) { lines.push('', `**Refused:** ${bot.deny.map(a => `\`${a}\``).join(', ')}`); }
    const tokens = bot.budget.maxTokensPerDay ? ` · ${(bot.tokensToday ?? 0).toLocaleString()}/${bot.budget.maxTokensPerDay.toLocaleString()} tokens today` : '';
    lines.push('', `**Budget:** ${bot.wakesToday}/${bot.budget.maxWakesPerDay} wakes${tokens} · ${bot.budget.maxMinutes} min per wake`);
    if (needsEnabling(bot)) {
        lines.push('', bot.enablement === 'changed'
            ? '**Off:** what it may do changed since it was enabled. Enable it again to let it run.'
            : '**Off:** nothing wakes it until you enable it here.');
    }
    lines.push('', `**Workspace:** ${bot.workspace === 'worktree' ? `its own worktree (branch bots/${bot.name})` : 'this checkout'}`);
    return lines.join('\n');
}

/** What enabling a bot agrees to, for the confirmation before `bot enable`. */
export function enableReview(bot: BotInfo): string {
    const anyShell = bot.allow.some(a => /^\s*(shell|shell_run)\s*$/i.test(a));
    const lines = [
        `Model: ${bot.model ?? 'the default'}`,
        `Tools: ${bot.tools === null ? 'read-only' : bot.tools.includes('*') ? 'all' : bot.tools.join(', ')}`,
        `Allowed with nobody asked: ${bot.allow.length ? bot.allow.join(', ') : 'nothing that needs approval'}`,
        ...(bot.ask?.length ? [`A person approves every time: ${bot.ask.map(a => askRule(bot, a, false)).join(', ')}`] : []),
        ...(bot.deny?.length ? [`Refused outright: ${bot.deny.join(', ')}`] : []),
        `Wakes on: ${bot.triggers.length ? bot.triggers.map(t => t.description).join('; ') : 'only when woken by hand'}`,
        `Works in: ${bot.workspace === 'worktree' ? `its own worktree (branch bots/${bot.name})` : 'this checkout'}`,
        `Budget: ${bot.budget.maxWakesPerDay} wakes a day, ${bot.budget.maxMinutes} min per wake` +
            (bot.budget.maxTokens ? `, ${bot.budget.maxTokens.toLocaleString()} tokens per wake` : ''),
    ];
    if (anyShell) { lines.push('', 'It may run any shell command with nobody asked.'); }
    if (bot.tools !== null && bot.triggers.some(t => t.event === 'ciFailed' || t.event === 'issueOpened')) {
        lines.push('', 'GitHub events wake it, and anyone who can open an issue or push a branch writes their text. Keep its approvals narrow.');
    }
    return lines.join('\n');
}

/** A run as Markdown, for the log document. */
export function runMarkdown(run: BotRun): string {
    const took = run.endedAt ? `${((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 60_000).toFixed(1)} min` : 'running';
    const out = [`## ${new Date(run.startedAt).toLocaleString()}: ${run.outcome}`, '',
        `Woken by ${run.trigger} · ${took} · ${run.toolCalls} tool calls · ${(run.inputTokens + run.outputTokens).toLocaleString()} tokens`, ''];
    if (run.score !== null && run.outcome !== 'complete' && run.missing) { out.push(`> Judge (${Math.round(run.score * 100)}%): ${run.missing}`, ''); }
    for (const d of run.denied) { out.push(`- Denied: ${d}`); }
    if (run.filesChanged.length) { out.push(`- Changed: ${run.filesChanged.map(f => `\`${f}\``).join(', ')}`); }
    if (run.error) { out.push(`- Error: ${run.error}`); }
    if (run.denied.length || run.filesChanged.length || run.error) { out.push(''); }
    if (run.report) { out.push(run.report, ''); }
    return out.join('\n');
}

/** A name `fuseraft bot new` takes, or the reason it doesn't. */
export function validateBotName(name: string): string | undefined {
    return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name.trim())
        ? undefined
        : 'Lowercase letters, digits, - or _ (starting with a letter or digit).';
}
