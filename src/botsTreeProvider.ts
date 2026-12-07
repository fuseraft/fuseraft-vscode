import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as path from 'path';
import { getBinary, getFuseraftHome, getFuseraftHomeEnvOverride, runCliJson, runInTerminal } from './fuseraftUtils';
import { BotInfo, BotInboxItem, BotRun, CrewInfo, crewLine, ago, botSummary, botTooltip, runMarkdown, validateBotName, needsEnabling, enableReview } from './bots';
import { ReplPanelProvider } from './replPanelProvider';

export class BotNode extends vscode.TreeItem {
    constructor(public readonly bot: BotInfo, public readonly inbox: BotInboxItem[]) {
        super(bot.name, inbox.length || bot.lastRun ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        this.description = botSummary(bot);
        this.tooltip = new vscode.MarkdownString(botTooltip(bot));
        this.iconPath = new vscode.ThemeIcon(
            bot.busy ? 'sync~spin' : needsEnabling(bot) ? 'circle-slash' : bot.paused ? 'debug-pause' : bot.pendingInbox ? 'bell-dot' : 'hubot',
            bot.lastRun && ['failed', 'timedOut', 'judgeFailed', 'overBudget'].includes(bot.lastRun.outcome) && !bot.busy
                ? new vscode.ThemeColor('list.errorForeground') : undefined);
        this.contextValue = `bot.${needsEnabling(bot) ? 'off' : bot.paused ? 'paused' : 'running'}`;
        this.command = { command: 'fuseraft.botChat', title: 'Chat', arguments: [this] };
    }
}

export class BotInboxNode extends vscode.TreeItem {
    constructor(public readonly item: BotInboxItem) {
        super(item.description, vscode.TreeItemCollapsibleState.None);
        this.description = `${item.kind === 'question' ? 'asks' : 'wants to'} · ${ago(item.createdAt)}`;
        this.tooltip = new vscode.MarkdownString(item.kind === 'question'
            ? `**${item.bot} asks:** ${item.description}`
            : `**${item.bot} wants to:** ${item.description}` +
              (item.suggestedRule ? `\n\nApprove always adds \`${item.suggestedRule}\` to its approvals.` : '\n\nThis one can only be approved once.'));
        this.iconPath = new vscode.ThemeIcon(item.kind === 'question' ? 'question' : 'shield');
        this.contextValue = item.kind === 'question' ? 'botInbox.question' : item.suggestedRule ? 'botInbox.approval.always' : 'botInbox.approval';
    }
}

export class BotRunNode extends vscode.TreeItem {
    constructor(public readonly bot: BotInfo, run: BotRun) {
        super(`Last wake: ${run.outcome}`, vscode.TreeItemCollapsibleState.None);
        this.description = `${ago(run.startedAt)} · ${run.trigger}`;
        this.tooltip = new vscode.MarkdownString(runMarkdown(run));
        this.iconPath = new vscode.ThemeIcon('history');
        this.contextValue = 'botRun';
        this.command = { command: 'fuseraft.botLog', title: 'Show Log', arguments: [this] };
    }
}

type BotTreeNode = BotNode | BotInboxNode | BotRunNode | vscode.TreeItem;

/** The Bots view: the workspace's bots (`fuseraft bot list`), each with what it's waiting on you for and its last wake. */
export class BotsTreeProvider implements vscode.TreeDataProvider<BotTreeNode>, vscode.Disposable {
    private _onDidChangeTreeData = new vscode.EventEmitter<BotTreeNode | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
    private readonly _disposables: vscode.Disposable[] = [];
    private _timer: NodeJS.Timeout | undefined;
    private _problem: string | undefined;

    constructor(private readonly root: () => string | undefined) {
        // The bot files, and the state a wake writes (runs, inbox, locks) outside the workspace.
        const refresh = () => this.refreshSoon();
        for (const pattern of [
            new vscode.RelativePattern(vscode.Uri.file(path.join(getFuseraftHome(), 'bots')), '**/{state.json,runs.jsonl,inbox.json,wake.holder}'),
            ...(root() ? [new vscode.RelativePattern(vscode.Uri.file(root()!), '.fuseraft/bots/*.md')] : []),
        ]) {
            const w = vscode.workspace.createFileSystemWatcher(pattern);
            this._disposables.push(w, w.onDidChange(refresh), w.onDidCreate(refresh), w.onDidDelete(refresh));
        }
    }

    refresh(): void { this._onDidChangeTreeData.fire(); }

    refreshSoon(): void {
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.refresh(), 400);
    }

    getTreeItem(node: BotTreeNode): vscode.TreeItem { return node; }

    async getChildren(node?: BotTreeNode): Promise<BotTreeNode[]> {
        if (node instanceof BotNode) {
            const children: BotTreeNode[] = node.inbox.map(i => new BotInboxNode(i));
            if (node.bot.lastRun) { children.push(new BotRunNode(node.bot, node.bot.lastRun)); }
            return children;
        }
        if (node) { return []; }

        const cwd = this.root();
        if (!cwd) { return []; }
        const [bots, inbox, crew] = await Promise.all([
            runCliJson<BotInfo[]>(['bot', 'list'], { cwd }),
            runCliJson<BotInboxItem[]>(['bot', 'inbox'], { cwd }),
            runCliJson<CrewInfo>(['crew', 'status', '--cached'], { cwd }),
        ]);
        if ('unsupported' in bots) {
            this._problem = 'This fuseraft is too old for bots. Update it (fuseraft update).';
            return [new vscode.TreeItem(this._problem)];
        }
        if ('error' in bots) { return [new vscode.TreeItem(bots.error)]; }
        this._problem = undefined;
        const items = 'data' in inbox ? inbox.data : [];
        const nodes: BotTreeNode[] = bots.data.map(b => new BotNode(b, items.filter(i => i.bot === b.name)));
        // A CLI from before crews has no crew command: then there's no line.
        const standing = 'data' in crew ? crew.data : undefined;
        const line = standing && bots.data.some(b => !b.personal) ? crewLine(standing) : null;
        if (standing && line) {
            const node = new vscode.TreeItem(line.label);
            node.tooltip = line.detail;
            node.iconPath = new vscode.ThemeIcon(standing.mode === 'here' ? 'broadcast' : standing.mode === 'unavailable' ? 'warning' : 'remote');
            node.contextValue = `crew.${standing.mode}`;
            nodes.unshift(node);
        }
        return nodes;
    }

    dispose(): void {
        clearTimeout(this._timer);
        this._disposables.forEach(d => d.dispose());
    }
}

/** Registers the Bots view and its commands. */
export function registerBots(context: vscode.ExtensionContext, root: () => string | undefined): BotsTreeProvider {
    const provider = new BotsTreeProvider(root);
    context.subscriptions.push(
        provider,
        vscode.window.createTreeView('fuseraft.bots', { treeDataProvider: provider }),
        ReplPanelProvider.onDidEndBotChat(() => provider.refreshSoon()),
    );

    const needRoot = (): string | undefined => {
        const cwd = root();
        if (!cwd) { vscode.window.showWarningMessage('Open a folder to use bots: they belong to a project.'); }
        return cwd;
    };
    const botOf = async (arg?: BotNode | BotRunNode): Promise<BotInfo | undefined> => {
        if (arg instanceof BotNode || arg instanceof BotRunNode) { return arg.bot; }
        const cwd = needRoot();
        if (!cwd) { return undefined; }
        const list = await runCliJson<BotInfo[]>(['bot', 'list'], { cwd });
        if (!('data' in list) || list.data.length === 0) {
            vscode.window.showInformationMessage('No bots yet. Create one with fuseraft: New Bot.');
            return undefined;
        }
        const pick = await vscode.window.showQuickPick(list.data.map(b => ({ label: b.name, description: b.description, bot: b })), { placeHolder: 'Which bot?' });
        return pick?.bot;
    };
    const report = (result: { error: string } | { unsupported: true } | { data: unknown }): boolean => {
        if ('error' in result) { vscode.window.showErrorMessage(result.error); return false; }
        if ('unsupported' in result) { vscode.window.showErrorMessage('This fuseraft is too old for bots. Update it (fuseraft update).'); return false; }
        return true;
    };
    const resolve = async (node: BotInboxNode | undefined, verb: 'approve' | 'deny' | 'answer', extra: string[] = []) => {
        const cwd = needRoot();
        if (!node || !cwd) { return; }
        if (report(await runCliJson<BotInboxItem>(['bot', verb, node.item.bot, node.item.id, ...extra], { cwd }))) {
            provider.refresh();
            const wake = await vscode.window.showInformationMessage(
                `${node.item.bot} hears about it at its next wake.`, 'Wake It Now');
            if (wake) { void vscode.commands.executeCommand('fuseraft.botWake', undefined, node.item.bot); }
        }
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('fuseraft.refreshBots', () => provider.refresh()),

        vscode.commands.registerCommand('fuseraft.botNew', async () => {
            const cwd = needRoot();
            if (!cwd) { return; }
            const name = await vscode.window.showInputBox({ prompt: 'Bot name', placeHolder: 'ci-medic', validateInput: validateBotName });
            if (!name) { return; }
            const description = await vscode.window.showInputBox({ prompt: `What is ${name} for? (one line)`, placeHolder: 'Keeps main green' });
            if (!description) { return; }
            const goal = await vscode.window.showInputBox({ prompt: 'What ongoing goal does it work toward?', placeHolder: "main's CI passes, and every failure has a fix or an issue" });
            if (!goal) { return; }
            const tools = await vscode.window.showQuickPick([
                { label: 'Read-only', description: 'Reads, searches and reports; changes nothing', value: '' },
                { label: 'Full tools', description: 'Files, shell and git: what a chat has (approvals still apply)', value: '*' },
            ], { placeHolder: 'What can it use?' });
            if (!tools) { return; }
            const wakes = await vscode.window.showQuickPick([
                { label: 'Only when I wake it', value: [] as string[] },
                { label: 'Every weekday morning', description: '0 9 * * 1-5', value: ['--cron', '0 9 * * 1-5'] },
                { label: 'When CI fails', description: 'needs the gh CLI', value: ['--event', 'ciFailed'] },
                { label: 'When an issue is opened', description: 'needs the gh CLI', value: ['--event', 'issueOpened'] },
                { label: 'When another bot messages it', value: ['--event', 'mail'] },
            ], { placeHolder: 'What wakes it?', canPickMany: true });
            if (!wakes) { return; }
            const args = ['bot', 'new', name.trim(), '--description', description, '--goal', goal,
                ...(tools.value ? ['--tools', tools.value] : []), ...wakes.flatMap(w => w.value)];
            const result = await runCliJson<BotInfo>(args, { cwd });
            if (!report(result) || !('data' in result)) { return; }
            provider.refresh();
            await vscode.window.showTextDocument(vscode.Uri.file(result.data.sourcePath));
            vscode.window.showInformationMessage(
                `Created ${name}. Write its instructions here, and list what it may do unattended under approvals.allow.`);
        }),

        vscode.commands.registerCommand('fuseraft.botChat', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (!bot) { return; }
            if (bot.busy && !bot.busy.startsWith('a chat')) {
                vscode.window.showWarningMessage(`${bot.name} is awake (${bot.busy}). Chat when the wake is done.`);
                return;
            }
            ReplPanelProvider.showBot(bot.name, bot.sessionId ?? undefined, root());
        }),

        vscode.commands.registerCommand('fuseraft.botWake', async (arg?: BotNode, name?: string) => {
            const cwd = needRoot();
            const bot = name ? { name } : await botOf(arg);
            if (!bot || !cwd) { return; }
            const message = await vscode.window.showInputBox({
                prompt: `Wake ${bot.name}: what should it do? Leave empty to have it check on its goal.`,
                placeHolder: 'Look at the flaky ShellPlugin test',
            });
            if (message === undefined) { return; }
            await wake(bot.name, message, cwd, provider);
        }),

        vscode.commands.registerCommand('fuseraft.botLog', async (arg?: BotNode | BotRunNode, name?: string) => {
            const bot = name ? { name } : await botOf(arg);
            const cwd = root();
            if (!bot || !cwd) { return; }
            const runs = await runCliJson<BotRun[]>(['bot', 'log', bot.name, '-n', '20'], { cwd });
            if (!report(runs) || !('data' in runs)) { return; }
            const body = runs.data.length ? runs.data.map(runMarkdown).join('\n---\n\n') : '_No wakes yet._';
            const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# ${bot.name}: wakes\n\n${body}` });
            await vscode.commands.executeCommand('markdown.showPreview', doc.uri);
        }),

        vscode.commands.registerCommand('fuseraft.botNotes', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (bot) { await vscode.window.showTextDocument(vscode.Uri.file(path.join(bot.stateDir, 'notes.md'))); }
        }),

        vscode.commands.registerCommand('fuseraft.botOpenFile', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (bot) { await vscode.window.showTextDocument(vscode.Uri.file(bot.sourcePath)); }
        }),

        vscode.commands.registerCommand('fuseraft.botSend', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            const cwd = root();
            if (!bot || !cwd) { return; }
            const message = await vscode.window.showInputBox({ prompt: `Message for ${bot.name}, given to it at its next wake` });
            if (!message) { return; }
            cp.execFile(getBinary(), ['bot', 'send', bot.name, message], { cwd, env: { ...process.env, ...getFuseraftHomeEnvOverride() } }, err => {
                if (err) { vscode.window.showErrorMessage(`Couldn't send it: ${err.message}`); }
                else { provider.refresh(); vscode.window.showInformationMessage(`Sent to ${bot.name}.`); }
            });
        }),

        vscode.commands.registerCommand('fuseraft.botEnable', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (!bot) { return; }
            const choice = await vscode.window.showWarningMessage(
                `Let ${bot.name} run here?`,
                { modal: true, detail: enableReview(bot) + '\n\nA change to any of these turns it off until you enable it again.' },
                'Enable');
            if (choice === 'Enable' && report(await runCliJson<BotInfo>(['bot', 'enable', bot.name], { cwd: root() }))) { provider.refresh(); }
        }),

        vscode.commands.registerCommand('fuseraft.botPause', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (bot && report(await runCliJson<BotInfo>(['bot', 'pause', bot.name], { cwd: root() }))) { provider.refresh(); }
        }),

        vscode.commands.registerCommand('fuseraft.botResume', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            if (bot && report(await runCliJson<BotInfo>(['bot', 'resume', bot.name], { cwd: root() }))) { provider.refresh(); }
        }),

        vscode.commands.registerCommand('fuseraft.botRemove', async (arg?: BotNode) => {
            const bot = await botOf(arg);
            const cwd = root();
            if (!bot || !cwd) { return; }
            const choice = await vscode.window.showWarningMessage(
                `Remove ${bot.name}? Its file, notes, run log and inbox are deleted. A worktree with uncommitted changes is kept.`,
                { modal: true }, 'Remove', 'Remove File Only');
            if (!choice) { return; }
            const args = ['bot', 'rm', bot.name, '--yes', ...(choice === 'Remove File Only' ? ['--keep-state'] : [])];
            cp.execFile(getBinary(), args, { cwd, env: { ...process.env, ...getFuseraftHomeEnvOverride() } }, (err, stdout) => {
                if (err) { vscode.window.showErrorMessage(`Couldn't remove ${bot.name}: ${stdout || err.message}`); }
                provider.refresh();
            });
        }),

        vscode.commands.registerCommand('fuseraft.botApprove', (node?: BotInboxNode) => resolve(node, 'approve')),
        vscode.commands.registerCommand('fuseraft.botApproveAlways', (node?: BotInboxNode) => resolve(node, 'approve', ['--always'])),
        vscode.commands.registerCommand('fuseraft.crewTake', async () => {
            const cwd = needRoot();
            if (!cwd) { return; }
            const now = await runCliJson<CrewInfo>(['crew', 'status'], { cwd, timeout: 60000 });
            if ('data' in now && now.data.mode === 'elsewhere') {
                const ok = await vscode.window.showWarningMessage(
                    `The crew runs on ${now.data.holder ?? 'another machine'}. Run it here instead? Its shared bots stop waking there at its next check.`,
                    { modal: true }, 'Run It Here');
                if (!ok) { return; }
            }
            const r = await runCliJson<CrewInfo>(['crew', 'take', '--yes'], { cwd, timeout: 60000 });
            if ('error' in r) { vscode.window.showWarningMessage(r.error); }
            else if ('data' in r) { vscode.window.showInformationMessage("The crew runs on this machine now, while something here runs the bots (fuseraft bot tick --watch, or bot serve)."); }
            provider.refresh();
        }),
        vscode.commands.registerCommand('fuseraft.crewRelease', async () => {
            const cwd = needRoot();
            if (!cwd) { return; }
            const r = await runCliJson<CrewInfo>(['crew', 'release'], { cwd, timeout: 60000 });
            if ('error' in r) { vscode.window.showWarningMessage(r.error); }
            else { vscode.window.showInformationMessage('Handed off: the next machine running the bots takes the crew at its next check.'); }
            provider.refresh();
        }),
        vscode.commands.registerCommand('fuseraft.botDeny', async (node?: BotInboxNode) => {
            if (!node) { return; }
            const reason = await vscode.window.showInputBox({ prompt: `Why not? (optional, passed to ${node.item.bot})`, placeHolder: 'Open a PR instead of pushing to main' });
            if (reason === undefined) { return; }
            await resolve(node, 'deny', reason ? [reason] : []);
        }),
        vscode.commands.registerCommand('fuseraft.botAnswer', async (node?: BotInboxNode) => {
            if (!node) { return; }
            const answer = await vscode.window.showInputBox({ prompt: node.item.description, placeHolder: 'Your answer' });
            if (answer) { await resolve(node, 'answer', [answer]); }
        }),

        vscode.commands.registerCommand('fuseraft.botTick', () => {
            if (!needRoot()) { return; }
            runInTerminal('fuseraft bot tick --watch', 'fuseraft bots', true);
        }),
    );
    return provider;
}

/** One wake in the background, with its progress in a notification. Cancelling stops it. */
function wake(name: string, message: string, cwd: string, provider: BotsTreeProvider): Thenable<void> {
    return vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Waking ${name}`,
        cancellable: true,
    }, (progress, token) => new Promise<void>(done => {
        const args = ['bot', 'wake', name, ...(message ? [message] : []), '--json'];
        const proc = cp.spawn(getBinary(), args, { cwd, env: { ...process.env, ...getFuseraftHomeEnvOverride() } });
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
        proc.stderr.on('data', (b: Buffer) => {
            stderr += b.toString();
            const last = stderr.trim().split(/\r?\n/).pop();
            if (last) { progress.report({ message: last.replace(/^\S+:\s*/, '') }); }
        });
        token.onCancellationRequested(() => proc.kill('SIGINT'));
        proc.on('close', () => {
            done();
            provider.refresh();
            let doc: { item?: BotRun; error?: string } = {};
            try { doc = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '{}'); } catch { /* reported below */ }
            if (doc.error) { vscode.window.showWarningMessage(doc.error); return; }
            const run = doc.item;
            if (!run) { vscode.window.showErrorMessage(`The wake didn't report back. ${stderr.trim().split(/\r?\n/).pop() ?? ''}`); return; }
            const summary = `${name}: ${run.outcome}. ${(run.report ?? run.error ?? '').split('\n')[0]}`;
            const show = run.outcome === 'complete' ? vscode.window.showInformationMessage
                : ['failed', 'timedOut', 'judgeFailed'].includes(run.outcome) ? vscode.window.showErrorMessage
                : vscode.window.showWarningMessage;
            void show(summary, 'Show Log').then(choice => {
                if (choice) { void vscode.commands.executeCommand('fuseraft.botLog', undefined, name); }
            });
        });
    }));
}

