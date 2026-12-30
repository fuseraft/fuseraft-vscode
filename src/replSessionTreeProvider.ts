import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { ReplSessionInfo, readReplSessions, formatRelativeTime, getReplSessionsDir, filterReplSessionsToWorkspace, sessionTitle } from './fuseraftUtils';

export { sessionTitle };
import { ReplPanelProvider } from './replPanelProvider';

export class ReplSessionTreeProvider implements vscode.TreeDataProvider<ReplSessionItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<ReplSessionItem | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private watcher: fs.FSWatcher | undefined;
    private readonly titleListener: vscode.Disposable;

    constructor() {
        this.watchSessionsDir();
        // A chat renamed mid-reply only reaches its snapshot when the reply ends; open chats are marked as such.
        this.titleListener = ReplPanelProvider.onDidChangeChats(() => this.refresh());
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    dispose(): void {
        this.watcher?.close();
        this.titleListener.dispose();
    }

    /** Re-arms the watcher against the current sessions dir (e.g. after fuseraft.homeDir changes) and refreshes. */
    resetWatcher(): void {
        this.watcher?.close();
        this.watcher = undefined;
        this.watchSessionsDir();
        this.refresh();
    }

    private watchSessionsDir(): void {
        const dir = getReplSessionsDir();
        try {
            // The CLI creates the dir on the first save, so make it now to have something to watch.
            fs.mkdirSync(dir, { recursive: true });
            this.watcher = fs.watch(dir, () => this.refresh());
        } catch {
            // sessions dir not available
        }
    }

    getTreeItem(element: ReplSessionItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ReplSessionItem): ReplSessionItem[] {
        if (element) { return []; }
        // The CLI snapshots a chat even if it was closed before anything was sent; those aren't worth listing.
        // An empty list lets the viewsWelcome content show instead.
        return filterReplSessionsToWorkspace(readReplSessions())
            // A bot's conversation belongs to the bot (fuseraft web, or `fuseraft repl --bot`); resumed here it would run without it.
            .filter(s => !s.bot && (s.turnIndex > 0 || s.firstUserMessage))
            .map(s => new ReplSessionItem(withLiveTitle(s)));
    }
}

function withLiveTitle(session: ReplSessionInfo): ReplSessionInfo {
    const live = ReplPanelProvider.liveTitle(session.sessionId);
    if (live === undefined) { return session; }
    return { ...session, title: live.title ?? undefined, autoTitle: live.autoTitle ?? session.autoTitle };
}

export class ReplSessionItem extends vscode.TreeItem {
    constructor(public readonly session: ReplSessionInfo) {
        super(sessionTitle(session), vscode.TreeItemCollapsibleState.None);

        const turns = `${session.turnIndex} turn${session.turnIndex === 1 ? '' : 's'}`;
        this.contextValue = 'replSession';
        const open = ReplPanelProvider.isOpen(session.sessionId);
        this.description = `${open ? 'open · ' : ''}${formatRelativeTime(session.lastUpdatedAt)} · ${turns}`;
        this.iconPath = open ? new vscode.ThemeIcon('comment-discussion', new vscode.ThemeColor('charts.green'))
            : new vscode.ThemeIcon('comment-discussion');
        this.tooltip = new vscode.MarkdownString(
            `**${session.sessionId}** · \`${session.modelId || 'default model'}\`\n\n` +
            `${session.firstUserMessage.slice(0, 300)}${session.firstUserMessage.length > 300 ? '…' : ''}\n\n` +
            `---\n` +
            `${turns} · last active ${session.lastUpdatedAt ? new Date(session.lastUpdatedAt).toLocaleString() : 'unknown'}\n\n` +
            `Folder: \`${session.cwd}\``
        );
        this.command = {
            command: 'fuseraft.replResume',
            title: 'Resume Chat',
            arguments: [this],
        };
    }
}

