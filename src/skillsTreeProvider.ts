import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getFuseraftHome } from './fuseraftUtils';

export interface SkillInfo {
    /** Directory name under <fuseraft home>/skills — also the identifier used by 'skills remove'. */
    slug: string;
    name: string;
    description: string;
}

export function getSkillsDir(): string {
    return path.join(getFuseraftHome(), 'skills');
}

const NAME_RE = /^name:\s*(.+)$/im;
const DESCRIPTION_RE = /^description:\s*(.+)$/im;

function stripQuotes(s: string): string {
    const t = s.trim();
    if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
        return t.slice(1, -1);
    }
    return t;
}

/** Mirrors SkillsHelpers.ExtractDescription in fuseraft-cli — reads the "description:" frontmatter line. */
export function readSkills(dir: string): SkillInfo[] {
    if (!fs.existsSync(dir)) { return []; }
    const skills: SkillInfo[] = [];
    try {
        for (const slug of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!slug.isDirectory()) { continue; }
            const mdPath = path.join(dir, slug.name, 'SKILL.md');
            if (!fs.existsSync(mdPath)) { continue; }
            try {
                const content = fs.readFileSync(mdPath, 'utf8');
                const nameMatch = content.match(NAME_RE);
                const descMatch = content.match(DESCRIPTION_RE);
                skills.push({
                    slug: slug.name,
                    name: nameMatch ? stripQuotes(nameMatch[1]) : slug.name,
                    description: descMatch ? stripQuotes(descMatch[1]) : '',
                });
            } catch { /* skip malformed skill */ }
        }
    } catch {
        return [];
    }
    return skills.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * The folders a chat finds skills in, in the CLI's order (FuseraftSkillsSources.GetDefaultSearchDirs): the
 * project's own, the project's cross-tool, yours, your cross-tool. Without a project folder, only yours.
 */
export function chatSkillDirs(cwd: string | undefined): string[] {
    const home = os.homedir();
    const dirs = [
        ...(cwd ? [path.join(cwd, '.fuseraft', 'skills'), path.join(cwd, '.agents', 'skills')] : []),
        getSkillsDir(),
        path.join(home, '.agents', 'skills'),
    ].map(d => path.resolve(d));
    return [...new Set(dirs)];
}

/** Every skill name a chat in <cwd> can run with $name, the first folder winning a name found twice, sorted. */
export function chatSkillNames(cwd: string | undefined): string[] {
    const names = new Set<string>();
    for (const dir of chatSkillDirs(cwd)) {
        for (const skill of readSkills(dir)) { names.add(skill.name); }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
}

/** A repository URL `fuseraft skills add` installs from (CLI 1.50.0+): https://, ssh://, file:// or git@host:path. */
export function isGitSkillUrl(url: string): boolean {
    const u = url.trim();
    return /^(https|ssh|file):\/\//i.test(u) || /^git@[^:\s]+:\S+/.test(u);
}

/** The `fuseraft skills add` arguments for a git source: the URL, then --path and --ref when given. */
export function gitSkillArgs(url: string, subPath?: string, ref?: string): string[] {
    const args = [url.trim()];
    if (subPath?.trim()) { args.push('--path', subPath.trim()); }
    if (ref?.trim()) { args.push('--ref', ref.trim()); }
    return args;
}

export class SkillItemNode extends vscode.TreeItem {
    constructor(public readonly skill: SkillInfo, dir: string) {
        super(skill.slug, vscode.TreeItemCollapsibleState.None);
        this.description = skill.description;
        this.tooltip = new vscode.MarkdownString(`**${skill.name}**\n\n${skill.description}`);
        this.iconPath = new vscode.ThemeIcon('tools');
        this.contextValue = 'skillItem';
        const uri = vscode.Uri.file(path.join(dir, skill.slug, 'SKILL.md'));
        this.resourceUri = uri;
        this.command = { command: 'vscode.open', title: 'Open Skill', arguments: [uri] };
    }
}

export class SkillsTreeProvider implements vscode.TreeDataProvider<SkillItemNode> {
    private _onDidChangeTreeData = new vscode.EventEmitter<SkillItemNode | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private watcher: fs.FSWatcher | undefined;

    constructor() {
        this.watchSkillsDir();
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    dispose(): void {
        this.watcher?.close();
    }

    /** Re-arms the watcher against the current skills dir (e.g. after fuseraft.homeDir changes) and refreshes. */
    resetWatcher(): void {
        this.watcher?.close();
        this.watcher = undefined;
        this.watchSkillsDir();
        this.refresh();
    }

    private watchSkillsDir(): void {
        const dir = getSkillsDir();
        try {
            if (!fs.existsSync(dir)) { return; }
            // Non-recursive: catches skill add/remove (subdirectory create/delete) but not
            // edits inside an existing SKILL.md. Explicit refresh() calls after our own
            // add/remove commands cover the rest.
            this.watcher = fs.watch(dir, () => this.refresh());
        } catch { /* ignore */ }
    }

    getTreeItem(element: SkillItemNode): vscode.TreeItem {
        return element;
    }

    getChildren(element?: SkillItemNode): SkillItemNode[] {
        if (element) { return []; }
        const dir = getSkillsDir();
        return readSkills(dir).map(s => new SkillItemNode(s, dir));
    }
}
