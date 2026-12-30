import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileIndex } from './fileSuggestions';
import {
    getBinary, readApiKeyFromConfig, fetchModelsViaCli, getFuseraftHomeEnvOverride, readReplSessions, getFuseraftHome, getGlobalConfigPath,
    filterReplSessionsToWorkspace, sessionTitle, formatRelativeTime, logToChannel,
} from './fuseraftUtils';
import { chatSkillNames } from './skillsTreeProvider';
import { showDiffPreview, closeDiffPreview } from './diffContentProvider';
import { EditorTracker, SelectionAttachment } from './editorContext';
import { isConfigured } from './setupWizard';
import { imageDataUrl } from './imageThumb';

/** How much of what the chat's CLI wrote to stderr is kept, to show when it stops before the chat is ready. */
const STDERR_TAIL_CHARS = 2000;

const VIEW_TYPE = 'fuseraftRepl';

// A tab's webview view type carries a prefix VS Code adds (mainThreadWebview-fuseraftRepl).
function isChatTab(tab: vscode.Tab): boolean {
    return tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(VIEW_TYPE);
}
/** The open chats' sessions, kept for a reload; SESSION_KEY held the one chat before there could be several. */
const OPEN_CHATS_KEY = 'fuseraft.openChats';
const SESSION_KEY = 'fuseraft.chatSession';

/** How many file paths one check_paths message may ask about; the webview sends them in batches of this size. */
const MAX_PATH_CHECKS = 200;

interface ReplEvent {
    type: string;
    [key: string]: unknown;
}

export class ReplPanelProvider {
    /** Every open chat tab, the one used least recently first. */
    private static readonly _chats: ReplPanelProvider[] = [];
    static extensionUri: vscode.Uri;
    static editors: EditorTracker;
    /** The workspace's state, where the open chats' sessions are kept for a reload (see show). */
    static memento: vscode.Memento | undefined;

    /** The chat used last: where Add to Chat, Fix with fuseraft and the sidebar's commands go. */
    private static get _target(): ReplPanelProvider | undefined {
        return ReplPanelProvider._chats[ReplPanelProvider._chats.length - 1];
    }

    /** The chat Open Chat and the status bar go to: one waiting on you, else the one used last. */
    private static get _attention(): ReplPanelProvider | undefined {
        return [...ReplPanelProvider._chats].reverse().find(c => c._alive && c._status.waiting) ?? ReplPanelProvider._target;
    }

    /** Whether a chat panel is the active editor tab. */
    static get isActive(): boolean {
        return ReplPanelProvider._chats.some(c => c._panel.active);
    }

    /** The session of the chat used last, while it's running. */
    static get liveSessionId(): string | undefined {
        const cur = ReplPanelProvider._target;
        return cur?._alive ? cur._sessionId : undefined;
    }

    /** Whether any chat is running. */
    static get hasLiveChat(): boolean {
        return ReplPanelProvider._chats.some(c => c._alive);
    }

    /** Whether the session is running in a chat tab. */
    static isOpen(sessionId: string): boolean {
        return ReplPanelProvider._chats.some(c => c._alive && c._sessionId === sessionId);
    }

    /** A running chat's titles as its CLI last reported them (null: none), ahead of the snapshot that saves them; undefined when unknown. */
    static liveTitle(sessionId: string): { title: string | null; autoTitle: string | null } | undefined {
        const cur = ReplPanelProvider._chats.find(c => c._alive && c._sessionId === sessionId);
        return cur && cur._title !== undefined ? { title: cur._title, autoTitle: cur._autoTitle } : undefined;
    }

    /** The chat the status bar shows (one waiting on you, else the one used last), and how many are running; undefined when none is. */
    static get liveStatus(): LiveStatus | undefined {
        const running = ReplPanelProvider._chats.filter(c => c._alive);
        const attention = ReplPanelProvider._attention;
        const cur = attention?._alive ? attention : running[running.length - 1];
        if (!cur) { return undefined; }
        return { ...cur._status, title: cur._title ?? cur._autoTitle ?? undefined, chats: running.length };
    }

    private static readonly _onDidChangeStatus = new vscode.EventEmitter<void>();
    static readonly onDidChangeStatus = ReplPanelProvider._onDidChangeStatus.event;

    /** A chat opened, closed, started, ended or was renamed. */
    private static readonly _onDidChangeChats = new vscode.EventEmitter<void>();
    static readonly onDidChangeChats = ReplPanelProvider._onDidChangeChats.event;

    /** Whether a chat panel is open. */
    static get hasChat(): boolean {
        return ReplPanelProvider._chats.length > 0;
    }

    /** Closes every chat panel, resolving once their CLIs have exited (or after 5 s), so nothing still holds the CLI open. */
    static closeChats(): Promise<void> {
        return Promise.all([...ReplPanelProvider._chats].map(cur => {
            const proc = cur._proc;
            const exited = !proc || proc.exitCode !== null || proc.signalCode !== null
                ? Promise.resolve()
                : new Promise<void>(resolve => {
                    const timer = setTimeout(resolve, 5000);
                    proc.once('exit', () => { clearTimeout(timer); resolve(); });
                });
            cur._panel.dispose();
            return exited;
        })).then(() => undefined);
    }

    /** Forgets the chats this workspace reopens after a reload, once their sessions have been deleted. */
    static forgetChats(): void {
        void ReplPanelProvider.memento?.update(OPEN_CHATS_KEY, undefined);
        void ReplPanelProvider.memento?.update(SESSION_KEY, undefined);
    }

    /** Renames a running chat through its CLI; an empty title clears it. */
    static setLiveTitle(sessionId: string, title: string): void {
        ReplPanelProvider._chats.find(c => c._alive && c._sessionId === sessionId)
            ?._send({ type: 'user_input', text: title ? `/title ${title}` : '/title --clear' });
    }

    /** `fresh` opens a new chat beside the open ones instead of going to one. */
    private static _waitingForSetup: {
        model: string; resumeId?: string; cwd?: string; fresh: boolean; column?: vscode.ViewColumn;
    } | undefined;

    static cancelSetup(): void {
        ReplPanelProvider._waitingForSetup = undefined;
    }

    /** The model setup just saved, for the chat show opens next: it wins over a resumed session's own model. */
    private static _setupModel: string | undefined;

    /**
     * Continue the requested chat, or retry restored chats that failed before they were ready. Either runs on
     * <paramref name="modelId"/>, the model setup saved: a session's old one may belong to the provider it replaced.
     */
    static afterSetup(modelId?: string): boolean {
        const model = modelId || undefined;
        const waiting = ReplPanelProvider._waitingForSetup;
        ReplPanelProvider._waitingForSetup = undefined;
        if (waiting) {
            ReplPanelProvider._setupModel = model;
            try {
                ReplPanelProvider.show(model ?? waiting.model, waiting.resumeId, waiting.cwd, waiting.fresh, waiting.column);
            } finally {
                ReplPanelProvider._setupModel = undefined;
            }
            return true;
        }
        const failed = ReplPanelProvider._chats.filter(c => c._startupFailed);
        failed.forEach(c => c._retryStartup(model));
        return failed.length > 0;
    }

    /**
     * Goes to a chat, or opens one. A session that's open is never started a second time: its tab comes forward. With no
     * session, `fresh` opens a new chat, and otherwise the chat waiting on you, or the one used last, comes forward.
     */
    static show(model: string, resumeId?: string, cwd?: string, fresh = false, column?: vscode.ViewColumn): void {
        if (ReplPanelProvider._opening) { return; }
        // Without a provider the CLI exits as soon as it starts, leaving a chat you can't type in; set one up first.
        // Remember the requested chat until the wizard has saved the configuration.
        if (!ReplPanelProvider._chats.some(c => !c._exited) && !isConfigured()) {
            ReplPanelProvider._waitingForSetup = { model, resumeId, cwd, fresh, column };
            void vscode.commands.executeCommand('fuseraft.setup');
            return;
        }
        ReplPanelProvider._waitingForSetup = undefined;
        const at = column ?? ReplPanelProvider._target?._panel.viewColumn ?? vscode.ViewColumn.Beside;
        const existing = resumeId ? ReplPanelProvider._chats.find(c => c._sessionId === resumeId)
            : fresh ? undefined : ReplPanelProvider._attention;
        if (existing && !existing._exited) {
            // Brought into view in the column it's already in.
            existing._reveal();
            return;
        }
        if (existing) {
            // Its CLI has ended: a working chat takes its place.
            const where = existing._panel.viewColumn ?? at;
            existing._panel.dispose();
            ReplPanelProvider._open(model || existing._model, resumeId, cwd, where);
            return;
        }
        if (resumeId) {
            // A tab a reload kept but hasn't restored yet, named for this chat, is closed: it would resume it a second time.
            const saved = readReplSessions().find(s => s.sessionId === resumeId);
            const named = saved?.title || saved?.autoTitle;
            const label = named ? `fuseraft · ${named}` : undefined;
            const leftover = label && !ReplPanelProvider._chats.some(c => c._panel.title === label)
                ? vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => isChatTab(t) && t.label === label) : [];
            if (leftover.length > 0) {
                const opening: { then: ((cur: ReplPanelProvider) => void)[] } = { then: [] };
                ReplPanelProvider._opening = opening;
                const where = leftover[0].group.viewColumn;
                void Promise.resolve(vscode.window.tabGroups.close(leftover)).then(() => true, () => false).then(() => {
                    ReplPanelProvider._opening = undefined;
                    const cur = ReplPanelProvider._open(model, resumeId, cwd, where);
                    opening.then.forEach(f => f(cur));
                });
                return;
            }
        }
        if (!resumeId && !fresh && ReplPanelProvider._chats.length === 0) {
            // VS Code restores a chat tab kept across a reload only once the tab is shown. Until then those tabs are
            // this workspace's chats all the same, so rather than start another beside them, they're opened again here.
            const stale = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(isChatTab);
            if (stale.length > 0 && ReplPanelProvider._remembered().length > 0) {
                ReplPanelProvider._reopen(stale, model, cwd, column ?? stale[0].group.viewColumn);
                return;
            }
        }
        ReplPanelProvider._open(model, resumeId, cwd, at);
    }

    /** While show waits for old chat tabs to close: what to do with the chat used last once they're open again. */
    private static _opening: { then: ((cur: ReplPanelProvider) => void)[] } | undefined;

    /** The chats that were open, the one used last at the end, as the workspace saved them (one, from a version before several). */
    private static _remembered(): string[] {
        const saved = readReplSessions();
        const ids = ReplPanelProvider.memento?.get<string[]>(OPEN_CHATS_KEY)
            ?? [ReplPanelProvider.memento?.get<string>(SESSION_KEY)].filter((id): id is string => !!id);
        return ids.filter(id => saved.some(s => s.sessionId === id && !s.bot));
    }

    /** Closes chat tabs nothing is behind, and opens their chats again in working ones. */
    private static _reopen(stale: vscode.Tab[], model: string, cwd: string | undefined, column: vscode.ViewColumn): void {
        const ids = ReplPanelProvider._remembered();
        const setupModel = ReplPanelProvider._setupModel;
        const opening: { then: ((cur: ReplPanelProvider) => void)[] } = { then: [] };
        ReplPanelProvider._opening = opening;
        // The old tabs are closed before the new panels open: closed after, they can take the new ones with them.
        void Promise.resolve(vscode.window.tabGroups.close(stale)).then(() => true, () => false).then(() => {
            ReplPanelProvider._opening = undefined;
            const saved = readReplSessions();
            for (const id of ids) {
                if (ReplPanelProvider._chats.some(c => c._sessionId === id)) { continue; }
                const session = saved.find(s => s.sessionId === id);
                ReplPanelProvider._open(setupModel ?? session?.modelId ?? model, id, cwd, column);
            }
            const cur = ReplPanelProvider._target;
            if (cur) { opening.then.forEach(f => f(cur)); }
        });
    }

    private static _open(model: string, resumeId: string | undefined, cwd: string | undefined, column: vscode.ViewColumn): ReplPanelProvider {
        const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            'fuseraft',
            column,
            { ...ReplPanelProvider._webviewOptions(), retainContextWhenHidden: true, enableFindWidget: true }
        );
        return new ReplPanelProvider(panel, model, resumeId, cwd);
    }

    /** Sessions whose tabs were closed in this window: no longer open, though a reload may not have restored them yet. */
    private static readonly _closed = new Set<string>();

    /**
     * Saves which chats are open, for a reload to bring back. After a reload, a chat whose tab hasn't been shown yet isn't
     * running, so the saved ones are kept, but never more than there are chat tabs.
     */
    private static _saveOpen(): void {
        const live = [...new Set(ReplPanelProvider._chats.map(c => c._sessionId).filter((id): id is string => !!id))];
        const kept = (ReplPanelProvider.memento?.get<string[]>(OPEN_CHATS_KEY) ?? [])
            .filter(id => !live.includes(id) && !ReplPanelProvider._closed.has(id));
        const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(isChatTab).length;
        const ids = [...kept, ...live].slice(-Math.max(tabs, live.length));
        void ReplPanelProvider.memento?.update(OPEN_CHATS_KEY, ids.length > 0 ? ids : undefined);
    }

    /**
     * A chat panel VS Code kept across a window reload: its chat is resumed in it. One that never got as far as a
     * saved session starts a new chat instead, since there's nothing to resume. A bot chat kept by an older version is
     * closed: resumed here it would run the bot's session without the bot. So is one whose chat is already open.
     */
    static restore(panel: vscode.WebviewPanel, state: { sessionId?: unknown; bot?: unknown } | undefined, cwd?: string): void {
        const id = typeof state?.sessionId === 'string' ? state.sessionId : undefined;
        const open = id ? ReplPanelProvider._chats.find(c => c._sessionId === id) : undefined;
        if (open || ReplPanelProvider._opening || (typeof state?.bot === 'string' && state.bot)) {
            panel.dispose();
            open?._reveal();
            return;
        }
        panel.webview.options = ReplPanelProvider._webviewOptions();
        const saved = id ? readReplSessions().find(s => s.sessionId === id && !s.bot) : undefined;
        new ReplPanelProvider(panel, saved?.modelId ?? '', saved?.sessionId, cwd);
    }

    /**
     * Restarting the extension host (as updating an extension does) leaves the chat tabs showing their conversations with
     * nothing behind them, and VS Code never restores them. Chat tabs on screen while no chat is open a moment later are
     * those: they're closed, and their chats go on in working panels where they were.
     */
    static watchForOrphans(cwd: () => string | undefined): vscode.Disposable {
        let timer: NodeJS.Timeout | undefined;
        const check = () => {
            clearTimeout(timer);
            timer = setTimeout(() => ReplPanelProvider._replaceOrphans(cwd()), 1500);
        };
        check();
        return vscode.Disposable.from(
            vscode.window.tabGroups.onDidChangeTabs(check),
            vscode.window.tabGroups.onDidChangeTabGroups(check),
            new vscode.Disposable(() => clearTimeout(timer)),
        );
    }

    private static _replaceOrphans(cwd: string | undefined): void {
        if (ReplPanelProvider._chats.length > 0 || ReplPanelProvider._opening) { return; }
        const shown = vscode.window.tabGroups.all.map(g => g.activeTab).filter((t): t is vscode.Tab => !!t && isChatTab(t));
        if (shown.length === 0) { return; }
        const stale = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(isChatTab);
        if (ReplPanelProvider._remembered().length > 0) {
            ReplPanelProvider._reopen(stale, '', cwd, shown[0].group.viewColumn);
        } else {
            // Nothing to resume: the dead tabs go, and a new chat opens where they were.
            const column = shown[0].group.viewColumn;
            void Promise.resolve(vscode.window.tabGroups.close(stale)).then(() => true, () => false)
                .then(() => ReplPanelProvider.show('', undefined, cwd, true, column));
        }
    }

    /** The chat used last, or a new one when none is running; `deliver` runs once it's open. */
    private static _withChat(cwd: string | undefined, deliver: (cur: ReplPanelProvider) => void): void {
        const cur = ReplPanelProvider._target;
        if (cur && !cur._exited) { deliver(cur); return; }
        ReplPanelProvider.show('', undefined, cwd);
        if (ReplPanelProvider._opening) { ReplPanelProvider._opening.then.push(deliver); return; }
        const opened = ReplPanelProvider._target;
        if (opened && !opened._exited) { deliver(opened); }
    }

    /** Adds files and selections to the message being written in the chat used last, opening one if none is running; `text`, if given, becomes the prompt. */
    static attach(files: { name: string; path: string }[], selections: SelectionAttachment[], cwd?: string, text?: string): void {
        ReplPanelProvider._withChat(cwd, cur => {
            cur._panel.reveal();
            files.forEach(f => cur._attachedFiles.add(f.path));
            cur._post({
                type: 'attach',
                files,
                selections: selections.map(s => ({ ...s, rel: s.path ? cur._display(s.path) : s.name })),
            });
            if (text) { cur._post({ type: 'draft', text }); }
        });
    }

    /** Sends a /command as if typed in the chat used last, opening one if none is running; it waits its turn behind a running reply. */
    static runCommand(text: string, cwd?: string): void {
        ReplPanelProvider._withChat(cwd, cur => {
            cur._panel.reveal();
            cur._post({ type: 'run_command', text });
        });
    }

    private static _webviewOptions(): vscode.WebviewOptions {
        return {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(ReplPanelProvider.extensionUri, 'media')],
        };
    }

    private readonly _panel: vscode.WebviewPanel;
    private _proc: cp.ChildProcess | undefined;
    private _buf = '';
    private _alive = false;
    /** Set once the CLI process has gone; before that a chat counts as live, even while it's still starting. */
    private _exited = false;
    private _startupFailed = false;
    private _model: string;
    /** Session ID of the currently running session (set to resumeId when resuming). */
    private _sessionId: string | undefined;
    /** Set once the CLI's own session_end event has been relayed, so the exit handler doesn't send a second one. */
    private _sessionEndSent = false;
    private _title: string | null | undefined;
    private _autoTitle: string | null = null;
    private readonly _cwd: string | undefined;
    // The last skill list sent, so a rescan on every status event only posts a change.
    private _skillsKey: string | undefined;
    private _files: FileIndex | undefined;
    /** When the user last sent something; a reply or question after a while away gets a notification. */
    private _lastInputAt = Date.now();
    private _draft: vscode.Disposable | undefined;
    private _status: Omit<LiveStatus, 'title' | 'chats'> = { model: '', busy: false };
    /** Messages for the webview held until its script is listening; ones posted before then would be lost. */
    private _pending: object[] | undefined = [];
    /** Files attached in this panel: the only ones its chips may ask to preview. */
    private readonly _attachedFiles = new Set<string>();

    private constructor(panel: vscode.WebviewPanel, model: string, resumeId?: string, cwd?: string) {
        this._panel    = panel;
        this._model    = model;
        this._sessionId = resumeId;   // refined to actual sessionId once CLI emits 'ready'
        this._cwd      = cwd;
        panel.iconPath = vscode.Uri.joinPath(ReplPanelProvider.extensionUri, 'media', 'icon.png');
        panel.webview.html = this._html();
        ReplPanelProvider._chats.push(this);
        ReplPanelProvider._onDidChangeChats.fire();
        const editorWatch = vscode.Disposable.from(
            ReplPanelProvider.editors?.onDidChange(() => this._postActiveFile()) ?? new vscode.Disposable(() => {}),
            panel.onDidChangeViewState(e => {
                // Changes made while the chat sat in the background show when you come back to it.
                if (e.webviewPanel.visible) { void this._postStarters(); }
                if (e.webviewPanel.active) { this._used(); }
            }),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('fuseraft.includeActiveFile')) { this._postActiveFile(); }
            }),
        );

        panel.webview.onDidReceiveMessage((msg: {
            type: string; text?: string; model?: string; approved?: boolean; answer?: string | null;
            images?: { name: string; data: string }[]; path?: string; query?: string; title?: string; quiet?: boolean;
            line?: number; endLine?: number; lang?: string; paths?: unknown; uris?: unknown; on?: boolean; sessionId?: unknown;
        }) => {
            if (msg.type === 'user_input' || msg.type === 'approval_response' || msg.type === 'question_response') {
                this._lastInputAt = Date.now();
            }
            if (msg.type === 'user_input' && msg.text !== undefined) {
                // Pasted screenshots ride along as base64 (data URLs); the CLI re-validates the bytes itself.
                const images = Array.isArray(msg.images)
                    ? msg.images.filter(i => i && typeof i.data === 'string' && typeof i.name === 'string')
                    : [];
                this._send(images.length > 0
                    ? { type: 'user_input', text: msg.text, images }
                    : msg.quiet === true ? { type: 'user_input', text: msg.text, quiet: true } : { type: 'user_input', text: msg.text });
                // A message starts a turn; a /command doesn't, and the REPL's next status settles either way.
                if (!msg.text.startsWith('/')) { this._setStatus({ busy: true }); }
            } else if (msg.type === 'approval_response' && typeof msg.approved === 'boolean') {
                // "always" widens a yes and "never" a no; the CLI ignores an answer that contradicts approved.
                const answer = msg.approved ? (msg.answer === 'always' ? 'always' : undefined)
                                            : (msg.answer === 'never' ? 'never' : undefined);
                this._send(answer ? { type: 'approval_response', approved: msg.approved, answer }
                                  : { type: 'approval_response', approved: msg.approved });
                this._setStatus({ waiting: undefined });
                void closeDiffPreview();
            } else if (msg.type === 'question_response') {
                this._send({ type: 'question_response', answer: typeof msg.answer === 'string' ? msg.answer : null });
                this._setStatus({ waiting: undefined });
            } else if (msg.type === 'interrupt') {
                if (process.platform === 'win32') {
                    // Windows has no equivalent of SIGINT for child processes; send the
                    // interrupt as a JSON message over stdin so the CLI can cancel the
                    // active request without terminating the session.
                    this._proc?.stdin?.write(JSON.stringify({ type: 'interrupt' }) + '\n');
                } else {
                    this._proc?.kill('SIGINT');
                }
            } else if (msg.type === 'model_change' && msg.model) {
                this._send({ type: 'user_input', text: `/model ${msg.model}` });
            } else if (msg.type === 'pick_files') {
                vscode.window.showOpenDialog({
                    canSelectMany: true,
                    openLabel: 'Attach',
                    title: 'Attach files to message',
                }).then(uris => {
                    if (uris && uris.length > 0) {
                        uris.forEach(u => this._attachedFiles.add(u.fsPath));
                        this._panel.webview.postMessage({
                            type: 'files_picked',
                            files: uris.map(u => ({
                                name: u.fsPath.split(/[/\\]/).pop() ?? u.fsPath,
                                path: u.fsPath,
                            })),
                        });
                    }
                });
            } else if (msg.type === 'resume_chat' && typeof msg.sessionId === 'string') {
                this._resumeHere(msg.sessionId);
            } else if (msg.type === 'open_setup') {
                void vscode.commands.executeCommand('fuseraft.setup');
            } else if (msg.type === 'webview_ready') {
                const pending = this._pending ?? [];
                this._pending = undefined;
                this._postActiveFile();
                void this._postStarters();
                pending.forEach(m => this._panel.webview.postMessage(m));
            } else if (msg.type === 'image_thumb' && typeof msg.path === 'string' && this._attachedFiles.has(msg.path)) {
                const file = msg.path;
                void imageDataUrl(file).then(data => {
                    if (data) { this._panel.webview.postMessage({ type: 'image_thumb', path: file, data }); }
                });
            } else if (msg.type === 'open_file' && typeof msg.path === 'string') {
                this._openFile(msg.path, msg.line, msg.endLine);
            } else if (msg.type === 'check_paths' && Array.isArray(msg.paths)) {
                const results: Record<string, boolean> = {};
                for (const p of msg.paths.slice(0, MAX_PATH_CHECKS)) {
                    if (typeof p === 'string') { results[p] = this._resolve(p) !== undefined; }
                }
                this._panel.webview.postMessage({ type: 'paths_checked', results });
            } else if (msg.type === 'include_active_file' && typeof msg.on === 'boolean') {
                void vscode.workspace.getConfiguration('fuseraft')
                    .update('includeActiveFile', msg.on, vscode.ConfigurationTarget.Global);
            } else if (msg.type === 'insert_code' && typeof msg.text === 'string') {
                void this._insertCode(msg.text);
            } else if (msg.type === 'open_code' && typeof msg.text === 'string') {
                void this._openCode(msg.text, typeof msg.lang === 'string' ? msg.lang : '');
            } else if (msg.type === 'drop_uris' && Array.isArray(msg.uris)) {
                const files = msg.uris
                    .filter((u): u is string => typeof u === 'string')
                    .map(u => { try { return vscode.Uri.parse(u, true); } catch { return undefined; } })
                    .filter((u): u is vscode.Uri => u?.scheme === 'file' && fs.existsSync(u.fsPath))
                    .map(u => ({ name: path.basename(u.fsPath), path: u.fsPath }));
                files.forEach(f => this._attachedFiles.add(f.path));
                if (files.length > 0) { this._post({ type: 'attach', files, selections: [] }); }
            } else if (msg.type === 'open_text' && typeof msg.text === 'string') {
                void vscode.workspace.openTextDocument({ content: msg.text, language: 'plaintext' })
                    .then(doc => vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Active }));
            } else if (msg.type === 'edit_draft' && typeof msg.text === 'string') {
                void this._editDraft(msg.text);
            } else if (msg.type === 'file_suggest' && typeof msg.query === 'string') {
                const query = msg.query;
                this._files ??= this._cwd ? new FileIndex(this._cwd) : undefined;
                void (this._files?.suggest(query) ?? Promise.resolve([])).then(items =>
                    this._panel.webview.postMessage({ type: 'file_suggestions', query, items }));
            }
        });

        panel.onDidDispose(() => {
            editorWatch.dispose();
            this._draft?.dispose();
            this._proc?.kill();
            const at = ReplPanelProvider._chats.indexOf(this);
            if (at >= 0) { ReplPanelProvider._chats.splice(at, 1); }
            if (this._sessionId) { ReplPanelProvider._closed.add(this._sessionId); }
            ReplPanelProvider._saveOpen();
            ReplPanelProvider._onDidChangeStatus.fire();
            ReplPanelProvider._onDidChangeChats.fire();
        });

        this._spawn(model, resumeId, cwd);
        this._fetchModels(cwd);
        this._fetchSkills();
    }

    private _spawn(model: string, resumeId?: string, cwd?: string): void {
        const args = ['repl', '--vscode', '--no-banner'];
        if (model) { args.push('--model', model); }
        if (resumeId) { args.push('--resume', resumeId); }

        // The REPL is sandboxed to its launch directory (cwd = the first workspace folder), so any
        // additional folders in a multi-root workspace would otherwise need a per-access approval.
        // Pass them as --include roots. The CLI aborts startup if an --include path is missing,
        // so only pass folders that exist locally; it skips any already inside the sandbox root.
        if (cwd) {
            for (const folder of vscode.workspace.workspaceFolders ?? []) {
                const root = folder.uri.fsPath;
                if (folder.uri.scheme === 'file' && root !== cwd && fs.existsSync(root)) {
                    args.push('--include', root);
                }
            }
        }

        // Inherit the full environment. Inject FUSERAFT_API_KEY from the saved
        // config only when the variable is not already present — an explicitly
        // set env var always takes priority.  On Windows the CLI subprocess may
        // not resolve ~/.fuseraft/settings.json through the same home-directory path
        // that the extension used when writing it, so the env var is the
        // reliable channel for the key.
        const configKey = readApiKeyFromConfig();
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        // Tells the CLI this panel answers ask_user `question` events; a CLI that predates them ignores it.
        env['FUSERAFT_VSCODE_QUESTIONS'] = '1';
        if (configKey && !env['FUSERAFT_API_KEY']) { env['FUSERAFT_API_KEY'] = configKey; }

        this._proc = cp.spawn(getBinary(), args, {
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            ...(cwd ? { cwd } : {}),
        });

        this._proc.stdout?.on('data', (chunk: Buffer) => {
            this._buf += chunk.toString();
            const lines = this._buf.split('\n');
            this._buf = lines.pop() ?? '';
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) { continue; }
                try {
                    const evt = JSON.parse(trimmed) as ReplEvent;
                    if (evt.type) {
                        // Capture the authoritative session ID from the CLI's ready event
                        // so that same-session reveal works correctly for new sessions too.
                        if (evt.type === 'ready' && typeof evt.sessionId === 'string') {
                            this._sessionId = evt.sessionId as string;
                            this._alive = true;
                        }
                        // A title event also follows a /switch or /fork switch, naming the session the chat now runs as.
                        if (evt.type === 'title' && typeof evt.sessionId === 'string') {
                            this._sessionId = evt.sessionId;
                        }
                        // /clear: a new chat in this panel. The starters' Continue then offers the one just left.
                        if (evt.type === 'cleared' && typeof evt.sessionId === 'string') {
                            this._sessionId = evt.sessionId;
                            void this._postStarters();
                        }
                        if (evt.type === 'ready' || evt.type === 'title' || evt.type === 'cleared') {
                            ReplPanelProvider._saveOpen();
                        }
                        if (evt.type === 'ready' || evt.type === 'title') {
                            this._title = typeof evt.title === 'string' ? evt.title : null;
                            this._autoTitle = typeof evt.autoTitle === 'string' ? evt.autoTitle : null;
                            this._setTabTitle(this._title ?? this._autoTitle ?? undefined);
                            ReplPanelProvider._onDidChangeChats.fire();
                        }
                        if (evt.type === 'session_end') {
                            this._sessionEndSent = true;
                            if (!this._alive) { this._startupFailed = true; }
                        }
                        if (evt.type === 'copy' && typeof evt.text === 'string') {
                            void vscode.env.clipboard.writeText(evt.text);
                        }
                        // The CLI picks up a skill installed mid-chat before each message; so does $ completion.
                        if (evt.type === 'status') { this._fetchSkills(); }
                        this._notifyIfAway(evt);
                        this._trackStatus(evt);
                        // write_file/patch_file approvals carry full before/after file content —
                        // open it as a native diff editor tab (syntax-highlighted, side-by-side)
                        // rather than trying to cram it into the webview's compact approval bar.
                        if (evt.type === 'approval_request' && evt.kind === 'file_write') {
                            const filePath    = typeof evt.path === 'string' ? evt.path : 'file';
                            const oldContent  = typeof evt.oldContent === 'string' ? evt.oldContent : '';
                            const newContent  = typeof evt.newContent === 'string' ? evt.newContent : '';
                            const actionLabel = typeof evt.action === 'string' ? evt.action : 'write';
                            showDiffPreview(filePath, oldContent, newContent, actionLabel);
                            const rel = this._cwd ? path.relative(this._cwd, filePath) : '';
                            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { evt.displayPath = rel; }
                        }
                        this._post(evt);
                    }
                } catch {
                    // non-JSON line — informational output from the CLI, ignore
                }
            }
        });

        // Read even when nothing is wanted from it: a pipe nobody drains fills up, and the CLI then blocks writing to it.
        let stderrTail = '';
        this._proc.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString();
            logToChannel(`fuseraft chat stderr: ${text.trimEnd()}`);
            stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS);
        });

        this._proc.on('close', () => {
            // A CLI that dies before it's ready (a crash, say) says why only on stderr.
            if (!this._alive && !this._sessionEndSent && stderrTail.trim()) {
                try { this._post({ type: 'error', text: stderrTail.trim() }); } catch { /* panel disposed */ }
            }
            if (!this._alive) { this._startupFailed = true; }
            this._alive = false;
            this._exited = true;
            this._fireStatus();
            ReplPanelProvider._onDidChangeChats.fire();
            if (this._sessionEndSent) { return; }
            try { this._post({ type: 'session_end' }); } catch { /* panel disposed */ }
        });

        this._proc.on('error', (err: Error) => {
            // A CLI that couldn't be started emits no exit.
            this._exited = true;
            if (!this._alive) { this._startupFailed = true; }
            try {
                this._post({ type: 'error', text: err.message });
                if (!this._sessionEndSent) { this._sessionEndSent = true; this._post({ type: 'session_end' }); }
            } catch { /* panel disposed */ }
        });
    }

    /**
     * Ctrl+G: the draft in an editor tab beside the panel, as $EDITOR is in the terminal. Each save puts it back in
     * the prompt; closing the tab ends the edit.
     */
    private async _editDraft(text: string): Promise<void> {
        this._draft?.dispose();
        const file = path.join(os.tmpdir(), `fuseraft-draft-${process.pid}.md`);
        fs.writeFileSync(file, text);
        const uri = vscode.Uri.file(file);
        const same = (doc: vscode.TextDocument) => doc.uri.fsPath === uri.fsPath;
        const subscriptions = [
            vscode.workspace.onDidSaveTextDocument(doc => {
                if (same(doc)) {
                    this._panel.webview.postMessage({ type: 'draft', text: doc.getText().replace(/\r\n/g, '\n').replace(/\n+$/, '') });
                }
            }),
            vscode.workspace.onDidCloseTextDocument(doc => { if (same(doc)) { this._draft?.dispose(); } }),
        ];
        const draft = new vscode.Disposable(() => {
            subscriptions.forEach(d => d.dispose());
            fs.rmSync(file, { force: true });
            if (this._draft === draft) { this._draft = undefined; }
        });
        this._draft = draft;
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
        void vscode.window.setStatusBarMessage('fuseraft: save to put the draft back in the prompt; close the tab when done', 6000);
    }

    private _openFile(file: string, line?: number, endLine?: number): void {
        const full = this._resolve(file);
        if (!full) {
            vscode.window.showWarningMessage(`${file} no longer exists.`);
            return;
        }
        const options: vscode.TextDocumentShowOptions = { preview: true, viewColumn: vscode.ViewColumn.One };
        if (typeof line === 'number' && line >= 1) {
            const last = typeof endLine === 'number' && endLine >= line ? endLine : line;
            options.selection = last === line ? new vscode.Range(line - 1, 0, line - 1, 0) : new vscode.Range(line - 1, 0, last, 0);
        }
        void vscode.window.showTextDocument(vscode.Uri.file(full), options);
    }

    /** A path as the agent or the user wrote it — absolute, ~/, or relative to the chat's directory or another workspace folder — when it names a file. */
    private _resolve(file: string): string | undefined {
        if (file.startsWith('~/') || file.startsWith('~\\')) { file = path.join(os.homedir(), file.slice(2)); }
        const candidates = path.isAbsolute(file) ? [file]
            : [this._cwd, ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)]
                .filter((d): d is string => !!d)
                .map(d => path.join(d, file));
        return candidates.find(c => { try { return fs.statSync(c).isFile(); } catch { return false; } });
    }

    /** A path relative to the chat's directory when it's inside it, absolute otherwise. */
    private _display(file: string): string {
        const rel = this._cwd ? path.relative(this._cwd, file) : '';
        return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : file;
    }

    /** What a new chat offers to start from: uncommitted changes, the last chat here, and where the agent may work. */
    private async _postStarters(): Promise<void> {
        if (this._pending) { return; }
        const last = filterReplSessionsToWorkspace(readReplSessions())
            .find(s => !s.bot && s.sessionId !== this._sessionId && (s.turnIndex > 0 || !!s.firstUserMessage)
                && !ReplPanelProvider._chats.some(c => c !== this && c._sessionId === s.sessionId));
        const changes = this._cwd ? await countGitChanges(this._cwd) : 0;
        const yolo = readReplYolo();
        const container = readReplShellContainer() ? ' · shell in a container' : '';
        const extra = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.fsPath !== this._cwd).length;
        const root = this._cwd ? path.basename(this._cwd) + (extra ? ` and ${extra} more folder${extra === 1 ? '' : 's'}` : '') : '';
        this._panel.webview.postMessage({
            type: 'starters',
            changes,
            last: last ? { sessionId: last.sessionId, title: sessionTitle(last), age: formatRelativeTime(last.lastUpdatedAt) } : null,
            sandbox: !root ? '' : (yolo ? 'Not sandboxed: repl.yolo is on' : `Sandboxed to ${root}`) + container,
            unsandboxed: yolo,
        });
    }

    /** Continue: the empty chat's CLI makes way for one resuming that chat, in this panel. */
    private _resumeHere(sessionId: string): void {
        // A chat already open in another tab isn't started a second time: that tab comes forward.
        const open = ReplPanelProvider._chats.find(c => c !== this && c._sessionId === sessionId);
        if (open) {
            open._reveal();
            void this._postStarters();
            return;
        }
        const saved = readReplSessions().find(s => s.sessionId === sessionId);
        if (!saved) {
            vscode.window.showWarningMessage('That chat is no longer saved.');
            void this._postStarters();
            return;
        }
        const old = this._proc;
        // Its exit isn't this chat ending, so it mustn't say so.
        old?.removeAllListeners();
        old?.stdout?.removeAllListeners();
        old?.kill();
        this._proc = undefined;
        this._buf = '';
        this._alive = false;
        this._exited = false;
        this._startupFailed = false;
        this._sessionEndSent = false;
        this._sessionId = sessionId;
        this._model = saved.modelId;
        this._spawn(saved.modelId, sessionId, this._cwd);
    }

    private _retryStartup(model?: string): void {
        if (model) { this._model = model; }
        const old = this._proc;
        old?.removeAllListeners();
        old?.stdout?.removeAllListeners();
        old?.kill();
        this._proc = undefined;
        this._buf = '';
        this._alive = false;
        this._exited = false;
        this._startupFailed = false;
        this._sessionEndSent = false;
        this._pending = [];
        this._panel.webview.html = this._html();
        this._spawn(this._model, this._sessionId, this._cwd);
        this._fetchModels(this._cwd);
        this._skillsKey = undefined;   // a new page has no skill list yet
        this._fetchSkills();
    }

    private _postActiveFile(): void {
        if (this._pending) { return; }
        const file = ReplPanelProvider.editors?.activeFile;
        const include = vscode.workspace.getConfiguration('fuseraft').get<boolean>('includeActiveFile', true);
        this._panel.webview.postMessage({ type: 'active_file', include, file: file ? { ...file, rel: this._display(file.path) } : null });
    }

    /** A reply's code block, in place of the selection (or at the cursor) in the file you were last in. */
    private async _insertCode(text: string): Promise<void> {
        const editor = await ReplPanelProvider.editors?.editor();
        if (!editor) {
            vscode.window.showWarningMessage('Open a file to insert the code into.');
            return;
        }
        if (!await editor.edit(edit => edit.replace(editor.selection, text))) {
            vscode.window.showWarningMessage(`Couldn't insert the code into ${path.basename(editor.document.fileName)}; it may be read-only.`);
        }
    }

    private async _openCode(text: string, lang: string): Promise<void> {
        const languages = await vscode.languages.getLanguages();
        const id = languageId(lang);
        const doc = await vscode.workspace.openTextDocument({ content: text, ...(languages.includes(id) ? { language: id } : {}) });
        await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
    }

    // The full-screen REPL rings the bell when a turn ends or a question waits after 10 s away from the keyboard;
    // here that's a notification, when the panel isn't what you're looking at.
    private _trackStatus(evt: ReplEvent): void {
        switch (evt.type) {
            case 'ready':
            case 'title':
                this._setStatus(typeof evt.model === 'string' ? { model: evt.model } : {});
                break;
            case 'status':
                this._setStatus({
                    ...(typeof evt.model === 'string' ? { model: evt.model } : {}),
                    ...(typeof evt.context === 'number' ? { context: evt.context } : {}),
                    busy: false, waiting: undefined,
                });
                break;
            // A turn begins when a message is sent (see the user_input handler); these keep it showing as running.
            case 'turn_start':
            case 'thinking':
            case 'token':
            case 'tool_call':
                if (!this._status.busy) { this._setStatus({ busy: true }); }
                break;
            case 'approval_request':
                this._setStatus({ waiting: 'approval' });
                break;
            case 'question':
                this._setStatus({ waiting: 'question' });
                break;
            case 'error':
            case 'cancelled':
            case 'session_end':
                this._setStatus({ busy: false, waiting: undefined });
                break;
        }
    }

    private _setStatus(change: Partial<Omit<LiveStatus, 'title' | 'chats'>>): void {
        this._status = { ...this._status, ...change };
        this._fireStatus();
    }

    private _fireStatus(): void {
        ReplPanelProvider._onDidChangeStatus.fire();
    }

    /** This chat is the one in use: it's where commands go, and it's saved last, to be shown first after a reload. */
    private _used(): void {
        const chats = ReplPanelProvider._chats;
        if (chats[chats.length - 1] === this) { return; }
        const at = chats.indexOf(this);
        if (at < 0) { return; }
        chats.splice(at, 1);
        chats.push(this);
        ReplPanelProvider._saveOpen();
        this._fireStatus();
    }

    /** Brings the chat into view in the column it's in, ready to type in. */
    private _reveal(): void {
        this._panel.reveal();
        this._post({ type: 'focus_input' });
    }

    private _notifyIfAway(evt: ReplEvent): void {
        const waiting = evt.type === 'approval_request' || evt.type === 'question';
        if (!waiting && evt.type !== 'message_end') { return; }
        if (!vscode.workspace.getConfiguration('fuseraft').get<boolean>('notifications', true)) { return; }
        if (this._panel.active && vscode.window.state.focused) { return; }
        if (Date.now() - this._lastInputAt < 10_000) { return; }
        // With several chats open, the notice says which.
        const title = this._title ?? this._autoTitle;
        const who = ReplPanelProvider._chats.length > 1 && title ? `fuseraft (${title.length > 40 ? title.slice(0, 39) + '…' : title})` : 'fuseraft';
        const text = evt.type === 'approval_request' ? `${who} is waiting for your approval.`
                   : evt.type === 'question'         ? `${who} has a question for you.`
                   :                                   `${who} finished its reply.`;
        void vscode.window.showInformationMessage(text, 'Show').then(choice => {
            if (choice === 'Show') { this._panel.reveal(); }
        });
    }

    private _fetchModels(cwd?: string): void {
        fetchModelsViaCli(cwd).then(result => {
            if (result && result.list.length > 0) {
                this._post({ type: 'models', list: result.list, current: result.current });
            }
        });
    }

    /** Feeds the webview the $skill-name completion list — matched against the skill's frontmatter
     *  `name` (not its directory slug), mirroring how ReplTurn resolves `$<skill-name>` invocations. */
    private _fetchSkills(): void {
        try {
            const names = chatSkillNames(this._cwd);
            const key = names.join('\n');
            if (key === this._skillsKey) { return; }
            this._skillsKey = key;
            this._post({ type: 'skills', list: names });
        } catch { /* skills dir missing/unreadable — webview just gets no skill completions */ }
    }

    // The session ID is in the panel's header already; an untitled chat's tab needn't repeat it.
    private _setTabTitle(title: string | undefined): void {
        this._panel.title = title ? `fuseraft · ${title}` : 'fuseraft';
    }

    private _post(msg: object): void {
        if (this._pending) { this._pending.push(msg); } else { this._panel.webview.postMessage(msg); }
    }

    private _send(msg: object): void {
        this._proc?.stdin?.write(JSON.stringify(msg) + '\n');
    }

    private _mark(className: string, gradId: string): string {
        return `<svg class="${className}" viewBox="0 0 1500 1500" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
    <stop offset="0%" stop-color="#c4452e"/><stop offset="100%" stop-color="#d98c4f"/>
  </linearGradient></defs>
  <rect width="1500" height="1500" fill="url(#${gradId})"/>
  <rect x="675" y="150" width="150" height="1200" fill="#fff"/>
  <rect x="1200" y="150" width="150" height="525" fill="#fff"/>
  <rect x="150" y="825" width="150" height="525" fill="#fff"/>
  <rect x="675" y="150" width="675" height="150" fill="#fff"/>
  <rect x="150" y="1200" width="675" height="150" fill="#fff"/>
  <rect x="300" y="675" width="900" height="150" fill="#fff"/>
</svg>`;
    }

    private _html(): string {
        const webview = this._panel.webview;
        const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(ReplPanelProvider.extensionUri, 'media', file));
        // The page shows model output, so it runs only its own scripts and loads nothing from the network: a remote
        // image or stylesheet in a reply would otherwise be fetched unasked. data: images are the previews of attached
        // images; markdown.js never turns a reply's image into an <img>.
        const nonce = crypto.randomBytes(16).toString('base64');
        return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${media('repl.css')}">
</head>
<body>
<div id="header">
  <span class="brand">${this._mark('icon-mark', 'fr-mark-header')}fuseraft</span>
  <select id="model-select" disabled title="Switch model"></select>
  <span class="session" id="session-label"></span>
</div>
<div id="messages">
  <div id="empty">
    <div id="empty-mark">${this._mark('icon-mark', 'fr-mark-empty')}</div>
    <div id="empty-title">fuseraft</div>
    <div id="empty-hint">What would you like to work on?</div>
    <div id="starters"></div>
    <div id="empty-status"></div>
  </div>
</div>
<div id="todo-bar" hidden>
  <button type="button" id="todo-head" aria-expanded="true"></button>
  <ul id="todo-list"></ul>
</div>
<div id="thinking-bar">
  <span class="dots"><span></span><span></span><span></span></span>
  <span id="thinking-label">Thinking…</span>
</div>
<div id="approval-bar">
  <div id="approval-info">
    <div id="approval-title"></div>
    <div id="approval-reason"></div>
    <pre id="approval-detail"></pre>
    <div id="approval-scope"></div>
  </div>
  <div class="approval-actions">
    <button class="approval-btn approval-allow" id="approval-allow-btn">Allow</button>
    <button class="approval-btn approval-deny" id="approval-always-btn">Always</button>
    <button class="approval-btn approval-deny" id="approval-deny-btn">Deny</button>
    <button class="approval-btn approval-deny" id="approval-never-btn">Never</button>
  </div>
</div>
<div id="question-bar">
  <div id="question-title"></div>
  <div id="question-options"></div>
  <div id="question-other">
    <input id="question-other-input" type="text" placeholder="Or type your own answer…">
    <button class="approval-btn approval-allow" id="question-other-btn">Send</button>
    <button class="approval-btn approval-deny" id="question-skip-btn" title="Let the agent decide">Skip</button>
  </div>
</div>
<div id="footer">
  <div id="attach-row"></div>
  <div id="input-row">
    <button id="attach-btn" title="Attach files (or hold Shift and drop them on the chat)" disabled>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
        <path d="M4.5 3a2.5 2.5 0 0 1 5 0v9a1.5 1.5 0 0 1-3 0V5a.5.5 0 0 1 1 0v7a.5.5 0 0 0 1 0V3a1.5 1.5 0 1 0-3 0v9a2.5 2.5 0 0 0 5 0V5a.5.5 0 0 1 1 0v7a3.5 3.5 0 1 1-7 0z"/>
      </svg>
    </button>
    <div id="input-wrap" class="disabled">
      <div id="input-highlight" aria-hidden="true">&nbsp;</div>
      <textarea id="input" rows="1" placeholder="Ask something or type a /command…" disabled></textarea>
    </div>
    <button id="stop">Stop</button>
    <button id="send" disabled>Send</button>
  </div>
</div>
<div id="tools-pop" role="dialog" aria-label="Tools for this chat">
  <div id="tools-head">
    <div id="tools-titles"><span id="tools-title">Tools</span><span id="tools-sub"></span></div>
    <button type="button" id="tools-close" title="Close (Esc)">✕</button>
  </div>
  <input id="tools-filter" type="text" placeholder="Filter tools…" autocomplete="off" aria-label="Filter tools">
  <div id="tools-note" hidden></div>
  <div id="tools-list"></div>
  <div id="tools-foot">
    <span id="tools-foot-text"></span>
    <button type="button" id="tools-reset" class="tools-btn">Reset</button>
    <button type="button" id="tools-save" class="tools-btn primary">Save as default</button>
  </div>
</div>
<div id="status-line" aria-live="polite">
  <span id="st-left"></span>
  <span id="st-right"></span>
</div>
<div id="viewer" role="dialog" aria-label="Output viewer">
  <div id="viewer-head">
    <span id="viewer-title"></span>
    <span id="viewer-pos"></span>
    <span class="viewer-spacer"></span>
    <button type="button" id="viewer-prev" title="Older (←)">←</button>
    <button type="button" id="viewer-next" title="Newer (→)">→</button>
    <button type="button" id="viewer-open" title="Open in an editor tab">Open in Editor</button>
    <button type="button" id="viewer-close" title="Close (Esc)">✕</button>
  </div>
  <pre id="viewer-body"></pre>
</div>
<div id="hsearch" role="dialog" aria-label="Search earlier messages">
  <input id="hsearch-input" type="text" placeholder="Search earlier messages…" autocomplete="off">
  <div id="hsearch-list"></div>
</div>
<script nonce="${nonce}" src="${media('markdown.js')}"></script>
<script nonce="${nonce}" src="${media('repl.js')}"></script>
</body>
</html>`;
    }
}

// Code-fence tags as models write them, for the ones whose VS Code language ID is spelled differently.
const LANGUAGE_ALIASES: Record<string, string> = {
    ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact', py: 'python',
    rb: 'ruby', rs: 'rust', cs: 'csharp', 'c#': 'csharp', fs: 'fsharp', 'f#': 'fsharp', kt: 'kotlin',
    sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript', console: 'shellscript',
    ps1: 'powershell', pwsh: 'powershell', yml: 'yaml', md: 'markdown', golang: 'go', 'c++': 'cpp',
    objc: 'objective-c', text: 'plaintext', txt: 'plaintext', plain: 'plaintext',
};

function languageId(lang: string): string {
    const l = lang.toLowerCase();
    return LANGUAGE_ALIASES[l] ?? l;
}

/** The live chat as the status bar shows it. `context` is the share of the context window in use (0–1). */
export interface LiveStatus {
    model: string;
    context?: number;
    busy: boolean;
    waiting?: 'approval' | 'question';
    title?: string;
    /** How many chats are running. */
    chats?: number;
}

/** Files git reports as changed or untracked; 0 outside a repository or when git isn't available. */
function countGitChanges(cwd: string): Promise<number> {
    return new Promise(resolve => {
        cp.execFile('git', ['status', '--porcelain'], { cwd, timeout: 3000 }, (err, stdout) => {
            resolve(err ? 0 : stdout.split('\n').filter(l => l.trim()).length);
        });
    });
}

/** The repl.yolo setting, which turns the sandbox and approvals off for every chat. */
function readReplYolo(): boolean {
    return readReplSetting('yolo') === true;
}

/** Whether repl.sandbox runs every chat's shell commands in a container. */
function readReplShellContainer(): boolean {
    const mode = readReplSetting('sandbox');
    return typeof mode === 'string' && mode.trim().toLowerCase() === 'container';
}

function readReplSetting(name: string): unknown {
    try {
        const cfg = JSON.parse(fs.readFileSync(getGlobalConfigPath(), 'utf8'));
        return cfg?.repl?.[name];
    } catch {
        return undefined;
    }
}
