const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const os = require('node:os');

class Disposable {
  constructor(dispose = () => {}) { this.dispose = dispose; }
  static from(...items) { return new Disposable(() => items.forEach(item => item.dispose())); }
}

class VsEventEmitter {
  constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return new Disposable(); }; }
  fire(value) { this.listeners.forEach(fn => fn(value)); }
}

function panel() {
  let onDispose = () => {};
  let onMessage = () => {};
  const result = {
    title: 'fuseraft', visible: true, active: true, htmlChanges: 0, messages: [],
    onDidDispose: fn => { onDispose = fn; },
    onDidChangeViewState: () => new Disposable(),
    dispose: () => { result.disposed = true; onDispose(); },
    reveal: () => {},
    receive: msg => onMessage(msg),
    webview: {
      cspSource: 'test',
      asWebviewUri: uri => uri,
      onDidReceiveMessage: fn => { onMessage = fn; },
      postMessage: msg => { result.messages.push(msg); return Promise.resolve(true); },
      set html(value) { this.content = value; result.htmlChanges++; },
      get html() { return this.content; },
    },
  };
  return result;
}

const processes = [];
const panels = [];
const commands = [];
const notices = [];
let configured = true;
let saveSucceeds = true;
let saveGate = null;
let cli = { found: false, version: '' };
let cliGate = null;
const launched = [];
const logged = [];
const polls = [];
const errors = [];
const vscode = {
  Disposable, EventEmitter: VsEventEmitter,
  Uri: { joinPath: (...parts) => parts.join('\\') },
  TabInputWebview: class { constructor(viewType) { this.viewType = viewType; } },
  ViewColumn: { One: 1, Beside: 2 },
  window: {
    createWebviewPanel: () => { const p = panel(); panels.push(p); return p; },
    showInformationMessage: (...args) => { notices.push(args); return Promise.resolve(undefined); },
    showErrorMessage: (...args) => { errors.push(args); return Promise.resolve(undefined); },
    tabGroups: { all: [] },
    state: { focused: true },
  },
  workspace: {
    workspaceFolders: [],
    onDidChangeConfiguration: () => new Disposable(),
    getConfiguration: () => ({ get: (_name, fallback) => fallback }),
  },
  commands: { executeCommand: (...args) => { commands.push(args); return Promise.resolve(); } },
};
const utils = {
  getBinary: () => 'fuseraft',
  readApiKeyFromConfig: () => '',
  getFuseraftHomeEnvOverride: () => ({}),
  readReplSessions: () => [{ sessionId: 'old-session', modelId: 'old-model' }],
  fetchModelsViaCli: async () => null,
  getFuseraftHome: () => path.join(os.tmpdir(), 'fuseraft-nonexistent-setup-test'),
  getGlobalConfigPath: () => path.join(os.tmpdir(), 'fuseraft-nonexistent-setup-test', 'settings.json'),
  checkCli: async () => { if (cliGate) { await cliGate; } return cli; },
  parseProviderSection: () => ({ modelId: '', endpoint: '', provider: '', apiKeyEnvVar: '' }),
  getApiKeyFromCliKeychain: async () => '',
  cliHasScopedKeys: async () => false,
  invalidateCliCache: () => {},
  runInstaller: () => { launched.push('installer'); },
  runUpdate: () => { launched.push('update'); },
  pollForInstalledBinary: (_onFound, _interval, _timeout, accept) => { polls.push(accept); return () => {}; },
  cliCanSelfUpdate: version => !version.includes('1.3.18'),
  acceptsSelfUpdatingCli: () => true,
  writeProviderConfigViaCli: async () => { if (saveGate) { await saveGate; } return saveSucceeds; },
  storeApiKeyToCliKeychain: async () => true,
  logToChannel: line => { logged.push(line); },
  filterReplSessionsToWorkspace: sessions => sessions,
  sessionTitle: s => s.sessionId,
  formatRelativeTime: () => '',
};
const childProcess = {
  execFile: (...args) => { const cb = args[args.length - 1]; if (typeof cb === 'function') { cb(new Error('not in a git repo'), '', ''); } },
  spawn: (_binary, args, options) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { write: () => {} };
    proc.kill = () => { proc.killed = true; };
    proc.args = args;
    proc.options = options;
    processes.push(proc);
    return proc;
  },
};
function load(file, replacements) {
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(replacements, request)) { return replacements[request]; }
    return original.call(this, request, parent, isMain);
  };
  try { return require(file); } finally { Module._load = original; }
}
const { ReplPanelProvider } = load('../out/replPanelProvider.js', {
  vscode, child_process: childProcess, './fuseraftUtils': utils,
  './setupWizard': { isConfigured: () => configured },
  './skillsTreeProvider': { readSkills: () => [], getSkillsDir: () => '' },
});
const { runSetupWizard } = load('../out/setupWizard.js', { vscode, './fuseraftUtils': utils });
ReplPanelProvider.extensionUri = 'extension';

function reset() {
  ReplPanelProvider.cancelSetup();
  for (const p of panels) { if (!p.disposed) { p.dispose(); } }
  panels.length = 0;
  processes.length = 0;
  commands.length = 0;
  notices.length = 0;
  errors.length = 0;
  saveGate = null;
  cli = { found: false, version: '' };
  cliGate = null;
  launched.length = 0;
  polls.length = 0;
  vscode.window.tabGroups.all = [];
  configured = true;
  saveSucceeds = true;
}

test('saving setup retries a failed restored chat in the same panel and resumes its session', () => {
  reset();
  const p = panel();
  panels.push(p);
  ReplPanelProvider.restore(p, { sessionId: 'old-session' }, 'workspace');
  processes[0].stdout.emit('data', Buffer.from('{"type":"session_end"}\n'));
  assert.equal(ReplPanelProvider.afterSetup(), true);
  assert.equal(p.disposed, undefined);
  assert.equal(p.htmlChanges, 2);
  assert.deepEqual(processes[1].args, ['repl', '--vscode', '--no-banner', '--model', 'old-model', '--resume', 'old-session']);
  assert.equal(processes[1].options.cwd, 'workspace');
  assert.equal(processes[0].killed, true);
  reset();
});

test('saving setup does not restart a chat that became ready, even after it exits', () => {
  reset();
  const p = panel();
  panels.push(p);
  ReplPanelProvider.restore(p, { sessionId: 'old-session' });
  processes[0].stdout.emit('data', Buffer.from('{"type":"ready","sessionId":"old-session"}\n'));
  assert.equal(ReplPanelProvider.afterSetup(), false);
  processes[0].emit('close');
  assert.equal(ReplPanelProvider.afterSetup(), false);
  assert.equal(processes.length, 1);
  assert.equal(p.htmlChanges, 1);
  reset();
});

test('a chat requested before setup resumes after save and is forgotten when setup is cancelled', () => {
  reset();
  configured = false;
  ReplPanelProvider.show('old-model', 'old-session', 'workspace', true, 1);
  assert.equal(processes.length, 0);
  assert.equal(commands[0][0], 'fuseraft.setup');
  configured = true;
  assert.equal(ReplPanelProvider.afterSetup(), true);
  assert.deepEqual(processes[0].args, ['repl', '--vscode', '--no-banner', '--model', 'old-model', '--resume', 'old-session']);
  reset();
  configured = false;
  ReplPanelProvider.show('old-model', 'old-session', 'workspace');
  ReplPanelProvider.cancelSetup();
  configured = true;
  assert.equal(ReplPanelProvider.afterSetup(), false);
  assert.equal(processes.length, 0);
  reset();
});

test('a bot chat tab kept by an older version is closed, not resumed as a plain chat', () => {
  reset();
  const p = panel();
  panels.push(p);
  ReplPanelProvider.restore(p, { sessionId: 'old-session', bot: 'helper' }, 'workspace');
  assert.equal(p.disposed, true);
  assert.equal(processes.length, 0);
  reset();
});

test('setup notifies the chat only after a successful save, not after a failed save or cancellation', async () => {
  reset();
  let saved = 0;
  let cancelled = 0;
  await runSetupWizard('extension', () => { saved++; return true; }, () => { cancelled++; });
  const p = panels[0];
  saveSucceeds = false;
  await p.receive({ action: 'save', modelId: 'model', endpoint: 'endpoint', provider: 'openai', apiKey: '' });
  assert.equal(saved, 0);
  assert.equal(p.messages[0].type, 'saveError');
  saveSucceeds = true;
  await p.receive({ action: 'save', modelId: 'model', endpoint: 'endpoint', provider: 'openai', apiKey: '' });
  assert.equal(saved, 1);
  assert.equal(cancelled, 0);
  assert.deepEqual(notices[0], ['fuseraft configured with model.']);
  await runSetupWizard('extension', () => { saved++; return true; }, () => { cancelled++; });
  panels[1].dispose();
  assert.equal(saved, 1);
  assert.equal(cancelled, 1);
  reset();
});

test('a failed restored chat restarts on the model setup saved, not its old one', () => {
  reset();
  const p = panel();
  panels.push(p);
  ReplPanelProvider.restore(p, { sessionId: 'old-session' }, 'workspace');
  processes[0].stdout.emit('data', Buffer.from('{"type":"session_end"}\n'));
  assert.equal(ReplPanelProvider.afterSetup('new-model'), true);
  assert.deepEqual(processes[1].args, ['repl', '--vscode', '--no-banner', '--model', 'new-model', '--resume', 'old-session']);
  reset();
});

test('a chat requested before setup resumes its session on the model setup saved', () => {
  reset();
  configured = false;
  ReplPanelProvider.show('old-model', 'old-session', 'workspace', true, 1);
  configured = true;
  assert.equal(ReplPanelProvider.afterSetup('new-model'), true);
  assert.deepEqual(processes[0].args, ['repl', '--vscode', '--no-banner', '--model', 'new-model', '--resume', 'old-session']);
  reset();
});

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

test('closing setup while it saves still opens the requested chat once the save succeeds', async () => {
  reset();
  configured = false;
  ReplPanelProvider.show('old-model', 'old-session', 'workspace', true, 1);
  await runSetupWizard('extension', modelId => ReplPanelProvider.afterSetup(modelId), () => ReplPanelProvider.cancelSetup());
  const wizard = panels[0];
  const g = gate();
  saveGate = g.promise;
  const saving = wizard.receive({ action: 'save', modelId: 'new-model', endpoint: 'endpoint', provider: 'openai', apiKey: '' });
  wizard.dispose();
  configured = true;
  g.open();
  await saving;
  assert.deepEqual(processes[0].args, ['repl', '--vscode', '--no-banner', '--model', 'new-model', '--resume', 'old-session']);
  reset();
});

test('closing setup while it saves cancels the chat, and says so, when the save fails', async () => {
  reset();
  let saved = 0;
  let cancelled = 0;
  await runSetupWizard('extension', () => { saved++; return true; }, () => { cancelled++; });
  const wizard = panels[0];
  const g = gate();
  saveGate = g.promise;
  saveSucceeds = false;
  const saving = wizard.receive({ action: 'save', modelId: 'model', endpoint: 'endpoint', provider: 'openai', apiKey: '' });
  wizard.dispose();
  assert.equal(cancelled, 0);
  g.open();
  await saving;
  assert.equal(saved, 0);
  assert.equal(cancelled, 1);
  assert.equal(wizard.messages.some(m => m.type === 'saveError'), false);
  assert.equal(errors.length, 1);
  reset();
});

test('setup opened again while it is still opening joins the first wizard instead of opening a second', async () => {
  reset();
  let release;
  cliGate = new Promise(r => { release = r; });
  const first = runSetupWizard('extension', () => true, () => {});
  const second = runSetupWizard('extension', () => true, () => {});
  release();
  await Promise.all([first, second]);
  assert.equal(panels.length, 1);
  reset();
});

test('updating a CLI too old to update itself runs the installer and waits for a newer CLI', async () => {
  reset();
  cli = { found: true, version: 'fuseraft 1.3.18-alpha.0.5+2e4a30f' };
  await runSetupWizard('extension', () => true, () => {});
  await panels[0].receive({ action: 'runUpdate' });
  assert.deepEqual(launched, ['installer']);
  assert.equal(typeof polls[0], 'function');
  assert.equal(panels[0].messages[0].type, 'installerLaunched');
  reset();
  cli = { found: true, version: 'fuseraft 1.47.0' };
  await runSetupWizard('extension', () => true, () => {});
  await panels[0].receive({ action: 'runUpdate' });
  assert.deepEqual(launched, ['update']);
  reset();
});

test('the chat reads its stderr, and a CLI that dies before it is ready shows what it said', () => {
  reset();
  logged.length = 0;
  ReplPanelProvider.show('model', undefined, 'workspace', true);
  panels[panels.length - 1].receive({ type: 'webview_ready' });
  const proc = processes[0];
  assert.ok(proc.stderr.listenerCount('data') > 0);
  proc.stderr.emit('data', Buffer.from('Unhandled exception. System.DllNotFoundException: libSkiaSharp\n'));
  proc.emit('close');
  const p = panels[panels.length - 1];
  const sent = [...p.messages];
  assert.ok(logged.some(l => l.includes('DllNotFoundException')));
  const error = sent.find(m => m.type === 'error');
  assert.ok(error && error.text.includes('DllNotFoundException'));
  assert.ok(sent.indexOf(error) < sent.findIndex(m => m.type === 'session_end'));
  reset();
});

test('stderr from a chat that started is logged, not shown as an error when it ends', () => {
  reset();
  ReplPanelProvider.show('model', undefined, 'workspace', true);
  panels[panels.length - 1].receive({ type: 'webview_ready' });
  const proc = processes[0];
  proc.stdout.emit('data', Buffer.from('{"type":"ready","sessionId":"s1"}\n'));
  proc.stderr.emit('data', Buffer.from('[key-pool] Slot 1/2 rate-limited (429).\n'));
  proc.emit('close');
  const p = panels[panels.length - 1];
  assert.equal(p.messages.filter(m => m.type === 'error').length, 0);
  reset();
});
