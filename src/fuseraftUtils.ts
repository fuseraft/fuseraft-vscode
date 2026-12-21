import * as vscode from 'vscode';
import * as fs from 'fs';
import * as https from 'https';
import * as http from 'http';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { stripMessageContext } from './editorContext';
import { cliErrorText } from './cliOutput';

let outputChannel: vscode.OutputChannel | undefined;

function getOutputChannel(): vscode.OutputChannel {
    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('fuseraft');
    }
    return outputChannel;
}

export interface CliCheckResult {
    found: boolean;
    version: string;
}

// Only a found CLI is cached: a miss is probed again on the next check, so a CLI installed (or slow to
// start the first time) mid-session is picked up without the user having to click Check again.
let _cliCheckCache: CliCheckResult | undefined;
let _cliProbe: { binary: string; promise: Promise<CliCheckResult> } | undefined;

// A just-installed binary's first launch can sit behind an antivirus or Gatekeeper scan for several seconds.
const CLI_PROBE_TIMEOUT_MS = 15_000;
/** The same scan can hold up any one-off CLI call, not only the version probe. */
const CLI_CALL_TIMEOUT_MS = 15_000;

export function invalidateCliCache(): void {
    _cliCheckCache = undefined;
    _cliProbe = undefined;
    _scopedKeysCache = undefined;
}

function probeCliVersion(binary: string): Promise<CliCheckResult> {
    return new Promise(resolve => {
        execFile(binary, ['--version'], { timeout: CLI_PROBE_TIMEOUT_MS }, (err, stdout) => {
            resolve(err ? { found: false, version: '' } : { found: true, version: stdout.trim() });
        });
    });
}

/**
 * Store an API key in the CLI's OS keychain by calling `fuseraft keychain --set`
 * with FUSERAFT_API_KEY injected into the subprocess environment.
 * On failure, `message` is what the CLI said went wrong, when it said anything.
 */
export async function storeApiKeyToCliKeychain(apiKey: string): Promise<{ ok: boolean; message?: string }> {
    return new Promise(resolve => {
        const binary = getBinary();
        const env: NodeJS.ProcessEnv = { ...process.env, FUSERAFT_API_KEY: apiKey, ...getFuseraftHomeEnvOverride() };
        // Long enough to answer a keyring unlock prompt.
        execFile(binary, ['keychain', '--set'], { env, timeout: KEYCHAIN_STORE_TIMEOUT_MS }, (err, stdout, stderr) => {
            if (!err) { resolve({ ok: true }); return; }
            if (err.killed) {
                resolve({ ok: false, message: `The OS keychain didn't answer within ${KEYCHAIN_STORE_TIMEOUT_MS / 1000} seconds. If your keyring is locked, unlock it and try again.` });
                return;
            }
            resolve({ ok: false, message: cliErrorText(`${stdout ?? ''}\n${stderr ?? ''}`) || undefined });
        });
    });
}

const KEYCHAIN_STORE_TIMEOUT_MS = 60_000;


/**
 * Retrieve the API key from the CLI's OS keychain by calling `fuseraft keychain --get`: the configured
 * provider's key, or with `endpoint` the key saved for that server (needs {@link cliHasScopedKeys}).
 * Returns the key on success, or an empty string if no key is stored or the CLI is unavailable.
 */
export async function getApiKeyFromCliKeychain(endpoint?: string): Promise<string> {
    return new Promise(resolve => {
        const binary = getBinary();
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        const args = endpoint ? ['keychain', '--get', '--endpoint', endpoint] : ['keychain', '--get'];
        execFile(binary, args, { env, timeout: CLI_CALL_TIMEOUT_MS }, (err, stdout) => {
            if (err || !stdout) { resolve(''); return; }
            resolve(stdout.trim());
        });
    });
}

let _scopedKeysCache: boolean | undefined;

/**
 * Whether the CLI keeps a key per endpoint and sends it only there (`fuseraft keychain --endpoint`).
 * Older CLIs keep one key and send it to whatever endpoint is configured.
 */
export async function cliHasScopedKeys(): Promise<boolean> {
    if (_scopedKeysCache !== undefined) { return _scopedKeysCache; }
    return new Promise(resolve => {
        execFile(getBinary(), ['keychain', '--help'], { timeout: CLI_CALL_TIMEOUT_MS }, (err, stdout) => {
            const scoped = !err && /--endpoint/.test(stdout ?? '');
            // A CLI too slow to answer this time isn't one without scoped keys: ask it again next time.
            if (!err?.killed) { _scopedKeysCache = scoped; }
            resolve(scoped);
        });
    });
}

export async function checkCli(): Promise<CliCheckResult> {
    if (_cliCheckCache !== undefined) {
        return _cliCheckCache;
    }

    const binary = getBinary();
    if (_cliProbe?.binary === binary) {
        return _cliProbe.promise;
    }
    const probe = {
        binary,
        promise: probeCliVersion(binary).then(result => {
            // A probe superseded by invalidateCliCache (or a new binaryPath) must not overwrite a newer answer.
            if (_cliProbe === probe) {
                _cliProbe = undefined;
                if (result.found) { _cliCheckCache = result; }
                // Swaps Update for Install in the Chats view's menu. Set only when missing, so Update shows until checked.
                void vscode.commands.executeCommand('setContext', 'fuseraft.cliMissing', !result.found);
            }
            return result;
        }),
    };
    _cliProbe = probe;
    return probe.promise;
}

export function getBinary(): string {
    return vscode.workspace.getConfiguration('fuseraft').get<string>('binaryPath', 'fuseraft');
}

/**
 * Resolves the fuseraft home directory, mirroring FuseraftPaths.GlobalRoot in
 * fuseraft-cli: the fuseraft.homeDir setting takes priority (so it can be
 * configured without touching shell env — useful when the OS home directory
 * isn't durable, e.g. roaming/ephemeral profiles), then a FUSERAFT_HOME
 * already present in this process's environment, then the ~/.fuseraft default.
 */
export function getFuseraftHome(): string {
    const configured = vscode.workspace.getConfiguration('fuseraft').get<string>('homeDir', '').trim();
    const raw = configured || process.env['FUSERAFT_HOME'] || '';
    if (!raw) { return path.join(os.homedir(), '.fuseraft'); }

    const expanded = (raw === '~' || raw.startsWith('~/'))
        ? path.join(os.homedir(), raw.slice(1))
        : raw;
    return path.resolve(expanded);
}

/**
 * Returns { FUSERAFT_HOME: <dir> } when fuseraft.homeDir is configured, so
 * CLI subprocesses/terminals pick it up even without a real FUSERAFT_HOME
 * environment variable set. Empty object when unconfigured, so an existing
 * FUSERAFT_HOME in the parent environment passes through untouched.
 */
/** The global config's file names: the CLI renames a leftover `config` to `settings.json` the next time it reads it. */
export const GLOBAL_CONFIG_NAMES = ['settings.json', 'config'] as const;

/**
 * The global config file: `settings.json`, or a `config` the CLI hasn't renamed yet. The extension doesn't rename
 * it itself, so an older CLI that only knows `config` keeps its settings.
 */
export function getGlobalConfigPath(): string {
    const home = getFuseraftHome();
    const current = path.join(home, 'settings.json');
    const legacy = path.join(home, 'config');
    return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

/** A glob for both of the global config's file names, for file watchers. */
export const GLOBAL_CONFIG_GLOB = `{${GLOBAL_CONFIG_NAMES.join(',')}}`;

export function getFuseraftHomeEnvOverride(): NodeJS.ProcessEnv {
    const configured = vscode.workspace.getConfiguration('fuseraft').get<string>('homeDir', '').trim();
    return configured ? { FUSERAFT_HOME: getFuseraftHome() } : {};
}

/**
 * Read the plaintext API key from the global config, if one is stored there.
 * Returns an empty string when the file is absent, unreadable, or has no key.
 * Used to inject FUSERAFT_API_KEY into child processes and terminals so the
 * CLI can always find the key even when it can't locate the config file
 * (common on Windows where home-directory resolution differs between shells).
 */
export function readApiKeyFromConfig(): string {
    const configPath = getGlobalConfigPath();
    try {
        if (!fs.existsSync(configPath)) { return ''; }
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        return typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
    } catch {
        return '';
    }
}

export interface ProviderConfig {
    endpoint: string;
    apiKey: string;
    provider: string;
    modelId: string;
}

export interface ProviderFields {
    modelId: string;
    endpoint: string;
    provider: string;
    apiKeyEnvVar: string;
}

/**
 * Extracts provider connection fields from a parsed ~/.fuseraft/settings.json object.
 * Supports both the current sectioned shape (`{ provider: { modelId, endpoint, type,
 * apiKeyEnvVar } }`) and the pre-sectioning flat shape (`{ modelId, endpoint, provider,
 * apiKeyEnvVar }` at the root) that fuseraft-cli migrates to the sectioned shape the
 * next time any `fuseraft` command runs. Reading both here means the extension keeps
 * working correctly regardless of whether the CLI has migrated the file yet.
 */
export function parseProviderSection(cfg: unknown): ProviderFields {
    const root = (cfg && typeof cfg === 'object') ? cfg as Record<string, unknown> : {};
    const section = (root.provider && typeof root.provider === 'object')
        ? root.provider as Record<string, unknown>
        : null;
    const str = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
    return {
        modelId:      str(section ? section.modelId      : root.modelId),
        endpoint:     str(section ? section.endpoint     : root.endpoint),
        provider:     str(section ? section.type         : root.provider),
        apiKeyEnvVar: str(section ? section.apiKeyEnvVar : root.apiKeyEnvVar),
    };
}

/**
 * Read provider connection fields from ~/.fuseraft/settings.json.
 * Returns null when the file is absent, unreadable, or lacks an endpoint.
 */
export function readProviderConfig(): ProviderConfig | null {
    const configPath = getGlobalConfigPath();
    try {
        if (!fs.existsSync(configPath)) { return null; }
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        const { modelId, endpoint, provider } = parseProviderSection(cfg);
        if (!modelId || !endpoint) { return null; }
        return {
            endpoint,
            apiKey: typeof (cfg as Record<string, unknown>).apiKey === 'string'
                ? ((cfg as Record<string, unknown>).apiKey as string).trim()
                : '',
            provider,
            modelId,
        };
    } catch {
        return null;
    }
}

/**
 * Sets the modelId/endpoint/provider-type fields via `fuseraft settings set`, one call
 * per field, run sequentially against the same file. Delegating the write to the CLI
 * (rather than hand-writing the JSON here, as this used to do) means the extension never
 * has to track fuseraft-cli's on-disk schema — every other section the file already has
 * (sampling, repl, mcpServers, telemetry, skillCuration) is left untouched by `settings
 * set`, instead of being wiped out by a naive full-file overwrite.
 * Returns true only if every field was set successfully.
 */
export async function writeProviderConfigViaCli(modelId: string, endpoint: string, provider: string): Promise<boolean> {
    const fields: Array<[string, string]> = [
        ['provider.modelId', modelId],
        ['provider.endpoint', endpoint],
        ['provider.type', provider],
    ];
    for (const [key, value] of fields) {
        // Sequential, not Promise.all — each call is its own read-modify-write of the
        // same file, so running them concurrently would race.
        const ok = await runSettingsSet(key, value);
        if (!ok) { return false; }
    }
    return true;
}

function runSettingsSet(key: string, value: string): Promise<boolean> {
    return new Promise(resolve => {
        const binary = getBinary();
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        execFile(binary, ['settings', 'set', key, value], { env, timeout: CLI_CALL_TIMEOUT_MS }, (err) => {
            resolve(!err);
        });
    });
}

/** A global setting, as `fuseraft settings show --json` and `settings set --json` describe it. */
export interface CliSetting {
    key: string;
    kind: 'text' | 'bool' | 'integer' | 'number' | 'choice' | 'list';
    description: string;
    value: string | null;
    default: string | null;
    min: number | null;
    max: number | null;
    choices: string[] | null;
    clearable: boolean;
}

/**
 * Runs a `--json` command of the CLI's wire protocol: its `items`/`item`, the error it reported, or
 * `unsupported` when the output isn't an envelope (a CLI from before the command took `--json`).
 */
export function runCliJson<T>(args: string[], options: { cwd?: string; timeout?: number } = {}): Promise<{ data: T } | { error: string } | { unsupported: true }> {
    return new Promise(resolve => {
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        execFile(getBinary(), [...args, '--json'], {
            env, timeout: options.timeout ?? CLI_CALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, ...(options.cwd ? { cwd: options.cwd } : {}),
        }, (err, stdout) => {
            // A CLI that ran out of time isn't one too old for the command.
            if (err?.killed) {
                resolve({ error: `The fuseraft CLI didn't answer within ${Math.round((options.timeout ?? CLI_CALL_TIMEOUT_MS) / 1000)} seconds. Try again.` });
                return;
            }
            const line = stdout.trim().split(/\r?\n/).pop() ?? '';
            try {
                const doc = JSON.parse(line);
                if (typeof doc.error === 'string') { resolve({ error: doc.error }); return; }
                const data = doc.items ?? doc.item;
                resolve(data === undefined ? { unsupported: true } : { data });
            } catch {
                resolve({ unsupported: true });
            }
        });
    });
}

export const listCliSettings = () => runCliJson<CliSetting[]>(['settings', 'show']);

/**
 * A saved chat as Markdown from the CLI (`fuseraft sessions --export`): the transcript `/save` writes, with each tool
 * call's arguments and the start of its result. `unsupported` from a CLI that predates it, which ignores the option
 * and writes nothing, so the file it was asked for is what tells the two apart.
 */
export function exportChatFromCli(sessionId: string): Promise<{ markdown: string } | { error: string } | { unsupported: true }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuseraft-export-'));
    const file = path.join(dir, 'chat.md');
    return new Promise(resolve => {
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        execFile(getBinary(), ['sessions', '--export', sessionId, '--output', file], { env, timeout: 30_000 }, (err, _stdout, stderr) => {
            try {
                if (fs.existsSync(file)) { resolve({ markdown: fs.readFileSync(file, 'utf8') }); }
                else if (err && (err as NodeJS.ErrnoException).code !== 'ENOENT' && stderr.trim()) { resolve({ error: stderr.trim() }); }
                else { resolve({ unsupported: true }); }
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
    });
}

/**
 * Deletes a saved chat with everything it left (`fuseraft sessions --repl --delete`): its snapshot, event log, tool
 * output and images no other chat uses. `unsupported` from a CLI that predates it, which refuses --delete with --repl.
 */
export function deleteChatFromCli(sessionId: string): Promise<'deleted' | 'unsupported' | { error: string }> {
    return new Promise(resolve => {
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        execFile(getBinary(), ['sessions', '--repl', '--delete', sessionId], { env, timeout: 30_000 }, (err, stdout, stderr) => {
            const said = `${stdout ?? ''}${stderr ?? ''}`;
            if (!err) { resolve('deleted'); }
            else if (/only lists chats/.test(said)) { resolve('unsupported'); }
            else if (/No saved chat/.test(said)) { resolve('deleted'); }
            else if ((err as NodeJS.ErrnoException).code === 'ENOENT') { resolve('unsupported'); }
            else { resolve({ error: said.trim() || err.message }); }
        });
    });
}

/** A tool category and whether new chats start with it on, as `fuseraft settings tools --json` lists it. */
export interface CliToolCategory {
    name: string;
    description: string;
    optional: boolean;
    enabled: boolean;
    /** Null for the categories only a running chat can list: Skills and MCP servers. */
    tools: { name: string; description: string; enabled: boolean }[] | null;
}

export const listCliTools = () => runCliJson<CliToolCategory[]>(['settings', 'tools']);

// Each call is a read-modify-write of the same file, so they run one at a time.
let settingsWrites: Promise<unknown> = Promise.resolve();
export function setCliSetting(key: string, value: string) {
    const write = settingsWrites.then(() => runCliJson<CliSetting>(['settings', 'set', key, value]));
    settingsWrites = write.catch(() => undefined);
    return write;
}

/** The provider's model IDs, or null when they couldn't be listed. */
export async function fetchProviderModels(
    endpoint: string,
    apiKey: string,
    provider: 'ollama' | 'anthropic' | string,
    timeoutMs = 8000
): Promise<string[] | null> {
    const result = await listProviderModels(endpoint, apiKey, provider, timeoutMs);
    return 'models' in result ? result.models : null;
}

interface ModelList {
    data?: { id?: string }[];
    models?: { name?: string; supportedGenerationMethods?: string[] }[];
    error?: string | { message?: string };
}

/** Lists the provider's models, or says why it couldn't: proof the endpoint and key work, without picking a model. */
export function listProviderModels(
    endpoint: string,
    apiKey: string,
    provider: 'ollama' | 'anthropic' | string,
    timeoutMs = 8000
): Promise<{ models: string[] } | { error: string; status?: number }> {
    return new Promise(resolve => {
        const base = endpoint.replace(/\/$/, '');
        // Ollama's own listing is at its root; through its OpenAI-compatible /v1 it lists like OpenAI.
        const ollamaNative = provider === 'ollama' && !/\/v1$/.test(base);
        // Anthropic's base endpoint has no bare /models route and doesn't take Bearer auth.
        const isAnthropic = provider === 'anthropic';
        const isGoogle = provider === 'google';
        const urlStr = ollamaNative ? `${base}/api/tags`
            : isAnthropic ? `${base}/v1/models?limit=1000`
            : isGoogle ? `${base}/v1beta/models?pageSize=1000&key=${encodeURIComponent(apiKey)}`
            : `${base}/models`;

        let parsed: URL;
        try { parsed = new URL(urlStr); }
        catch { resolve({ error: `Invalid endpoint URL: ${endpoint || '(empty)'}` }); return; }

        const lib = parsed.protocol === 'https:' ? https : http;
        const headers: Record<string, string> = isAnthropic
            ? { ...(apiKey ? { 'x-api-key': apiKey } : {}), 'anthropic-version': '2023-06-01' }
            : isGoogle ? {}
            : (apiKey ? { Authorization: `Bearer ${apiKey}` } : {});
        const options: https.RequestOptions = {
            hostname: parsed.hostname,
            port:     parsed.port ? parseInt(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80),
            path:     parsed.pathname + parsed.search,
            method:   'GET',
            headers,
        };

        const req = lib.request(options, res => {
            let data = '';
            res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
            res.on('end', () => {
                let json: ModelList | undefined;
                try { json = JSON.parse(data) as ModelList; } catch { json = undefined; }
                if (res.statusCode !== 200) {
                    const status = res.statusCode ?? 0;
                    const detail = typeof json?.error === 'string' ? json.error : json?.error?.message;
                    resolve({ error: detail ?? `HTTP ${status}`, status });
                    return;
                }
                if (!json || typeof json !== 'object') { resolve({ error: 'The endpoint answered, but not with a model list.' }); return; }
                const ids: string[] = ollamaNative
                    ? (json.models ?? []).map(m => m.name ?? '').filter(Boolean)
                    : isGoogle
                        ? (json.models ?? [])
                            .filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
                            .map(m => (m.name ?? '').replace(/^models\//, ''))
                            .filter(Boolean)
                        : (json.data ?? []).map(m => m.id ?? '').filter(Boolean);
                resolve({ models: ids.sort() });
            });
        });

        req.on('error',   (err: Error) => resolve({ error: describeRequestError(err, endpoint) }));
        req.on('timeout', () => { req.destroy(); resolve({ error: 'Request timed out' }); });
        req.setTimeout(timeoutMs);
        req.end();
    });
}

/** A refused connection to localhost is an AggregateError (IPv4 and IPv6 attempts) with an empty message. */
export function describeRequestError(e: unknown, endpoint: string): string {
    const errors = (e as { errors?: unknown[] } | null)?.errors;
    const first = Array.isArray(errors) && errors.length > 0 ? errors[0] : e;
    const code = (first as NodeJS.ErrnoException)?.code;
    if (code === 'ECONNREFUSED') { return `nothing answered at ${endpoint}. Is the server running?`; }
    if (code === 'ENOTFOUND') { return `couldn't find the host for ${endpoint}.`; }
    const message = first instanceof Error ? first.message : String(first);
    return message || code || 'the request failed.';
}

/**
 * Run `fuseraft models` and return the list of available model IDs plus the
 * currently configured model. Returns null if the command fails or returns no
 * models (e.g. no provider configured yet).
 */
export function fetchModelsViaCli(cwd?: string): Promise<{ list: string[]; current: string } | null> {
    return new Promise(resolve => {
        const configKey = readApiKeyFromConfig();
        const env: NodeJS.ProcessEnv = { ...process.env, ...getFuseraftHomeEnvOverride() };
        if (configKey && !env['FUSERAFT_API_KEY']) { env['FUSERAFT_API_KEY'] = configKey; }
        execFile(getBinary(), ['models'], { env, ...(cwd ? { cwd } : {}) }, (_err, stdout) => {
            if (!stdout?.trim()) { resolve(null); return; }
            const lines = stdout.split('\n').map((l: string) => l.trim()).filter(Boolean);
            // Model IDs never contain spaces, which drops the header and the trailing usage hint.
            const modelLines = lines.filter((l: string) => !/\s/.test(l.replace(/\s*←\s*current\s*$/, '')));
            const list = modelLines.map((l: string) => l.replace(/\s*←\s*current\s*$/, '').trim()).filter(Boolean);
            const current = modelLines.find((l: string) => l.includes('← current'))
                ?.replace(/\s*←\s*current\s*$/, '').trim() ?? '';
            resolve(list.length > 0 ? { list, current } : null);
        });
    });
}

export function logToChannel(msg: string): void {
    getOutputChannel().appendLine(`[${new Date().toISOString()}] ${msg}`);
}

export function disposeOutputChannel(): void {
    if (outputChannel) {
        outputChannel.dispose();
        outputChannel = undefined;
    }
}

export function getReplSessionsDir(): string {
    return path.join(getFuseraftHome(), 'repl-sessions');
}

export function getMemoryReplDir(): string {
    return path.join(getFuseraftHome(), 'memory', 'repl');
}

export interface ReplSessionInfo {
    sessionId: string;
    modelId: string;
    turnIndex: number;
    startedAt: string;
    lastUpdatedAt: string;
    /** Plain-text preview of the first user message in the session. */
    firstUserMessage: string;
    /** The name the user gave the chat with /title, if any. */
    title?: string;
    /** A name the CLI generated from the first exchange; shown when there's no title. */
    autoTitle?: string;
    cwd: string;
    /** The bot whose conversation this is (`repl --bot`): never resumed as a plain chat. */
    bot?: string;
}

/**
 * Set or (with an empty title) remove a saved chat's Title in its snapshot. Only for chats no
 * CLI has open — a running one rewrites its snapshot every turn; send it /title instead.
 */
export function writeReplSessionTitle(sessionId: string, title: string): void {
    const file = path.join(getReplSessionsDir(), `repl-${sessionId}.json`);
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (title) { d.Title = title; } else { delete d.Title; }
    fs.writeFileSync(file, JSON.stringify(d, null, 2));
}

// What the CLI's /compact puts before its summary (ReplCommands.CompactedContextPrefix), current and older wording.
const COMPACTED_SUMMARY_PREFIXES = [
    '[Earlier messages in this conversation, summarized to save context]',
    '[Compacted context from previous session]',
];

export function compactedSummaryPrefix(text: string): string | undefined {
    return COMPACTED_SUMMARY_PREFIXES.find(p => text.startsWith(p));
}

export function stripCompactedPrefix(text: string): string {
    const prefix = compactedSummaryPrefix(text);
    return prefix ? text.slice(prefix.length).trim() : text;
}

/**
 * Read all REPL session snapshots from ~/.fuseraft/repl-sessions/, sorted
 * newest-first by lastUpdatedAt.
 */
export function readReplSessions(): ReplSessionInfo[] {
    const dir = getReplSessionsDir();
    if (!fs.existsSync(dir)) { return []; }

    const sessions: ReplSessionInfo[] = [];
    try {
        const files = fs.readdirSync(dir).filter(f => f.startsWith('repl-') && f.endsWith('.json'));
        for (const file of files) {
            try {
                const raw = fs.readFileSync(path.join(dir, file), 'utf8');
                const d = JSON.parse(raw);
                let firstMsg = '';
                if (Array.isArray(d.History)) {
                    const texts: string[] = (d.History as Array<{ Role?: string; Contents?: unknown }>)
                        .filter(m => m.Role === 'user' && Array.isArray(m.Contents))
                        .map(m => (m.Contents as Array<{ Type?: string; Text?: string }>).find(c => c.Type === 'text')?.Text)
                        .filter((t): t is string => typeof t === 'string');
                    const asked = texts.find(t => !compactedSummaryPrefix(t));
                    firstMsg = asked !== undefined
                        ? stripMessageContext(asked)
                        : texts.length > 0 ? stripCompactedPrefix(texts[0]) : '';
                }
                sessions.push({
                    sessionId:        d.SessionId ?? '',
                    modelId:          d.ModelId   ?? '',
                    turnIndex:        d.TurnIndex  ?? 0,
                    startedAt:        d.StartedAt     ?? '',
                    lastUpdatedAt:    d.LastUpdatedAt ?? '',
                    firstUserMessage: firstMsg,
                    title:            typeof d.Title === 'string' && d.Title.trim() ? d.Title : undefined,
                    autoTitle:        typeof d.AutoTitle === 'string' && d.AutoTitle.trim() ? d.AutoTitle : undefined,
                    bot:              typeof d.Bot === 'string' && d.Bot.trim() ? d.Bot : undefined,
                    cwd:              d.Cwd ?? '',
                });
            } catch {
                // skip malformed snapshot files
            }
        }
    } catch {
        return [];
    }

    return sessions.sort((a, b) =>
        new Date(b.lastUpdatedAt).getTime() - new Date(a.lastUpdatedAt).getTime()
    );
}

/** Sessions started inside one of the open workspace folders; every session when no folder is open. */
export function filterReplSessionsToWorkspace(sessions: ReplSessionInfo[]): ReplSessionInfo[] {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) { return sessions; }
    const roots = folders.map(f => path.resolve(f.uri.fsPath));
    return sessions.filter(s => {
        if (!s.cwd) { return false; }
        const cwd = path.resolve(s.cwd);
        return roots.some(r => cwd === r || cwd.startsWith(r + path.sep));
    });
}

/** The chat's title: the user's, else the generated one, else its first message. */
export function sessionTitle(session: ReplSessionInfo): string {
    if (session.title) { return session.title; }
    if (session.autoTitle) { return session.autoTitle; }
    const first = session.firstUserMessage.replace(/\s+/g, ' ').trim();
    if (!first) { return session.sessionId || '(empty chat)'; }
    return first.length > 60 ? first.slice(0, 59) + '…' : first;
}

export function formatRelativeTime(isoDate: string): string {
    if (!isoDate) { return ''; }
    const ms = Date.now() - new Date(isoDate).getTime();
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) { return 'just now'; }
    if (minutes < 60) { return `${minutes}m ago`; }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) { return `${hours}h ago`; }
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
}

/** Known install locations produced by the bundled install scripts. */
function getKnownInstallPaths(): string[] {
    if (process.platform === 'win32') {
        const localAppData = process.env['LOCALAPPDATA'] || path.join(os.homedir(), 'AppData', 'Local');
        return [path.join(localAppData, 'fuseraft', 'bin', 'fuseraft.exe')];
    }
    return [
        path.join(os.homedir(), '.local', 'bin', 'fuseraft'),
        '/usr/local/bin/fuseraft',
    ];
}

/**
 * Poll well-known install locations and PATH until the fuseraft binary appears and answers `--version`.
 * Calls `onFound(resolvedPath, wasOnPath)` once it does.
 *  - `resolvedPath` is the absolute path when found off-PATH, or the current
 *    getBinary() value when already reachable via PATH.
 *  - `wasOnPath` is true when it was found via PATH (no settings change needed).
 * Returns a cancel function that stops polling early (e.g. when the UI closes).
 */
export function pollForInstalledBinary(
    onFound: (resolvedPath: string, wasOnPath: boolean) => void,
    intervalMs = 2000,
    timeoutMs  = 600_000,  // the release archives are 50-90 MB, so allow for a slow download
    accept: (version: string) => boolean = () => true  // when replacing a CLI, wait for one newer than it
): () => void {
    const knownPaths = getKnownInstallPaths();
    const start = Date.now();
    let done = false;
    let busy = false;  // a probe can outlast the interval; don't stack them

    const stop = () => {
        done = true;
        clearInterval(timer);
    };

    const timer = setInterval(async () => {
        if (done || busy) { return; }
        if (Date.now() - start > timeoutMs) { stop(); return; }
        busy = true;
        try {
            // 1. Known install locations catch the off-PATH case. The file existing isn't enough: its first
            //    launch can be held up by a scan, and reporting it then left the CLI marked missing.
            const installed = knownPaths.find(p => fs.existsSync(p));
            const probed = installed ? await probeCliVersion(installed) : undefined;
            if (installed && probed?.found && accept(probed.version)) {
                if (!done) { stop(); onFound(installed, false); }
                return;
            }

            // 2. The configured binary catches the on-PATH case.
            const configured = await checkCli();
            if (configured.found && accept(configured.version) && !done) { stop(); onFound(getBinary(), true); }
        } finally {
            busy = false;
        }
    }, intervalMs);

    return stop;
}

/** The file the configured binary runs: binaryPath itself when it's a path, otherwise the first match on PATH. */
export function resolveCliPath(binary = getBinary()): string | undefined {
    const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
    if (binary.includes('/') || binary.includes('\\')) {
        const full = path.resolve(binary.replace(/^~(?=$|[\\/])/, os.homedir()));
        return isFile(full) ? full : undefined;
    }
    const exts = process.platform === 'win32'
        ? ['', ...(process.env['PATHEXT'] || '.EXE;.CMD;.BAT').split(';').filter(Boolean)]
        : [''];
    for (const dir of (process.env['PATH'] || '').split(path.delimiter).filter(Boolean)) {
        for (const ext of exts) {
            const candidate = path.join(dir, binary + ext);
            if (isFile(candidate)) { return candidate; }
        }
    }
    return undefined;
}

/**
 * Deletes the CLI the extension runs, after asking, and points binaryPath back at the default, so a CLI that
 * `fuseraft update` can't replace (one at a custom path, say) can be cleared and installed afresh.
 * Leaves the fuseraft home directory alone. Returns true when something was removed.
 */
export async function removeCliInstallation(): Promise<boolean> {
    const target = resolveCliPath();
    if (!target) {
        void vscode.window.showWarningMessage(`fuseraft: couldn't find the CLI at '${getBinary()}' — nothing to remove.`);
        return false;
    }
    // binaryPath can name anything; only delete what looks like the CLI.
    if (!/^fuseraft/i.test(path.basename(target))) {
        void vscode.window.showWarningMessage(`fuseraft: ${target} doesn't look like the fuseraft CLI, so it was left alone. Delete it yourself if it should go.`);
        return false;
    }
    const choice = await vscode.window.showWarningMessage(
        `Remove the fuseraft CLI at ${target}?`,
        { modal: true, detail: `Your chats, settings and saved keys in ${getFuseraftHome()} are kept. You can install the latest CLI afterwards.` },
        'Remove'
    );
    if (choice !== 'Remove') { return false; }

    // The Windows installer puts its updater beside the CLI.
    const updater = path.join(path.dirname(target), process.platform === 'win32' ? 'fuseraft-update.exe' : 'fuseraft-update');
    try {
        fs.rmSync(target, { force: true });
        if (fs.existsSync(updater)) { fs.rmSync(updater, { force: true }); }
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        const why = code === 'EACCES' || code === 'EPERM'
            ? (process.platform === 'win32'
                ? 'It may be in use: close your fuseraft chats and terminals, then try again.'
                : `You don't have permission to delete it. Run: sudo rm ${shellQuote(target)}`)
            : code === 'EBUSY' ? 'It is in use: close your fuseraft chats and terminals, then try again.'
            : String((e as Error).message ?? e);
        logToChannel(`Removing ${target} failed: ${String(e)}`);
        void vscode.window.showErrorMessage(`fuseraft: couldn't remove ${target}. ${why}`);
        return false;
    }
    logToChannel(`Removed the fuseraft CLI at ${target}`);

    // A custom binaryPath would keep pointing at the deleted file.
    const cfg = vscode.workspace.getConfiguration('fuseraft');
    const inspected = cfg.inspect<string>('binaryPath');
    if (inspected?.globalValue !== undefined) { await cfg.update('binaryPath', undefined, vscode.ConfigurationTarget.Global); }
    if (inspected?.workspaceValue !== undefined) { await cfg.update('binaryPath', undefined, vscode.ConfigurationTarget.Workspace); }
    invalidateCliCache();
    return true;
}

/** The first release whose `fuseraft update` works on Windows: before it, update asked for a .tar.gz the
 *  Windows releases don't have (before 1.5.0) or stopped when fuseraft-update.exe was missing (before 1.9.0). */
const FIRST_WINDOWS_SELF_UPDATE: [number, number, number] = [1, 9, 0];

/** Major, minor and patch of a `fuseraft --version` answer, or undefined when it names none. */
export function parseCliVersion(version: string): [number, number, number] | undefined {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(version);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether `version` is older than `min`. A version that can't be read isn't. */
export function isCliOlderThan(version: string, min: [number, number, number]): boolean {
    const v = parseCliVersion(version);
    if (!v) { return false; }
    for (let i = 0; i < 3; i++) {
        if (v[i] !== min[i]) { return v[i] < min[i]; }
    }
    return false;
}

/** Whether `<binary> update` can replace this CLI; when it can't, the installer has to. */
export function cliCanSelfUpdate(version: string, platform: string = process.platform): boolean {
    return platform !== 'win32' || !isCliOlderThan(version, FIRST_WINDOWS_SELF_UPDATE);
}

/** Accepts a CLI new enough to update itself from then on, for {@link pollForInstalledBinary}. */
export const acceptsSelfUpdatingCli = (version: string) => cliCanSelfUpdate(version);

/**
 * Run `fuseraft update` in a dedicated terminal to fetch and replace the
 * running binary with the latest GitHub release.
 *
 * After the terminal finishes the caller should invalidate the CLI cache
 * and re-check the version.
 */
export function runUpdate(): void {
    const binary = getBinary();
    const terminal = vscode.window.createTerminal({ name: 'fuseraft update' });
    terminal.show(false);
    terminal.sendText(terminalCommand(binary, ['update']));
}

/**
 * Run the appropriate fuseraft CLI installer in a dedicated terminal:
 *   Linux / macOS  → curl -fsSL …/install.sh | bash
 *   Windows        → irm …/install.ps1 | iex  (opened in PowerShell)
 *
 * The terminal is shown immediately so the user can watch progress.
 * Callers detect the finished install with {@link pollForInstalledBinary}.
 */
export function runInstaller(): void {
    const BASE = 'https://raw.githubusercontent.com/fuseraft/fuseraft-cli/main';

    let terminal: vscode.Terminal;
    let cmd: string;

    if (process.platform === 'win32') {
        // Explicitly open PowerShell so irm / iex are available
        terminal = vscode.window.createTerminal({
            name: 'fuseraft install',
            shellPath: 'powershell.exe',
            shellArgs: ['-NoLogo'],
        });
        cmd = `irm ${BASE}/install.ps1 | iex`;
    } else {
        terminal = vscode.window.createTerminal({ name: 'fuseraft install' });
        cmd = `curl -fsSL ${BASE}/install.sh | bash`;
    }

    terminal.show(false);   // show but don't steal focus from the setup panel
    terminal.sendText(cmd);
}

export function runInTerminal(command: string, name = 'fuseraft', reuse = false): void {
    let terminal: vscode.Terminal | undefined;
    if (reuse) {
        terminal = vscode.window.terminals.find(t => t.name === name);
    }
    if (!terminal) {
        // Inject FUSERAFT_API_KEY from the saved config only when the variable
        // is not already present — an explicitly set env var always takes
        // priority.  On Windows the CLI subprocess may not resolve
        // ~/.fuseraft/settings.json through the same home-directory path that the
        // extension used when writing it, so the env var is the reliable
        // channel for the key.
        const apiKey = readApiKeyFromConfig();
        const injectKey = apiKey && !process.env['FUSERAFT_API_KEY'];
        const env: NodeJS.ProcessEnv = {
            ...(injectKey ? { FUSERAFT_API_KEY: apiKey } : {}),
            ...getFuseraftHomeEnvOverride(),
        };
        terminal = vscode.window.createTerminal({
            name,
            env: Object.keys(env).length > 0 ? env : undefined,
        });
    }

    terminal.show(false);
    terminal.sendText(command);
}

/** The kind of shell a terminal runs, from its path: each quotes, and starts a quoted program, differently. */
export function shellKind(shell: string, platform: string = process.platform): 'powershell' | 'cmd' | 'posix' {
    const name = shell.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '') ?? '';
    if (name === 'pwsh' || name === 'powershell') { return 'powershell'; }
    if (name === 'cmd') { return 'cmd'; }
    // Without a known shell, Windows terminals open PowerShell.
    return name || platform !== 'win32' ? 'posix' : 'powershell';
}

/**
 * The line to type into a terminal running `shell` to run `binary` with `args`. A word that needs it is quoted for that
 * shell, and in PowerShell a quoted program needs `&`, or the words after it are a parse error.
 */
export function terminalCommand(
    binary: string, args: string[], shell: string = vscode.env.shell, platform: string = process.platform
): string {
    const kind = shellKind(shell, platform);
    // A backslash is an escape in a POSIX shell (Git Bash on Windows, say), so a Windows path is quoted there.
    const plain = (w: string) => (kind === 'posix' ? /^[A-Za-z0-9_\-.:\/]+$/ : /^[A-Za-z0-9_\-.:\/\\]+$/).test(w);
    const quote = (w: string) => plain(w) ? w
        : kind === 'powershell' ? `'${w.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`
        : kind === 'cmd' ? `"${w.replace(/"/g, '""')}"`
        : `'${w.replace(/'/g, `'\\''`)}'`;
    const program = quote(binary);
    const line = [program, ...args.map(quote)].join(' ');
    return kind === 'powershell' && program !== binary ? `& ${line}` : line;
}

/**
 * Quote a shell argument in a way that is safe for both PowerShell (win32)
 * and bash / zsh (all other platforms).
 */
export function shellQuote(arg: string): string {
    if (process.platform === 'win32') {
        // PowerShell: wrap in double-quotes, escape inner double-quotes as `"
        return '"' + arg.replace(/"/g, '`"') + '"';
    }
    // bash/zsh: wrap in single-quotes, escape inner single-quotes as '\''
    return "'" + arg.replace(/'/g, `'\\''`) + "'";
}
