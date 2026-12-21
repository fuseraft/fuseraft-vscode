const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let answer;
const childProcess = { execFile: (_bin, _args, _opts, cb) => { const a = answer(); setImmediate(() => cb(a.err, a.stdout ?? '', '')); } };
const vscode = { workspace: { getConfiguration: () => ({ get: (_n, fallback) => fallback }) } };
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') { return vscode; }
  if (request === 'child_process') { return childProcess; }
  return original.call(this, request, parent, isMain);
};
const { runCliJson, cliHasScopedKeys, invalidateCliCache, deleteChatFromCli } = require('../out/fuseraftUtils.js');
Module._load = original;

const timedOut = () => Object.assign(new Error('timed out'), { killed: true });

test('a CLI that runs out of time is reported as slow, not as too old for the command', async () => {
  answer = () => ({ err: timedOut() });
  const result = await runCliJson(['settings', 'show']);
  assert.ok('error' in result);
  assert.match(result.error, /didn't answer within 15 seconds/);
  answer = () => ({ err: null, stdout: 'plain text from an old CLI\n' });
  assert.deepEqual(await runCliJson(['settings', 'show']), { unsupported: true });
});

test('a timed-out scoped-keys check is asked again rather than remembered as no', async () => {
  invalidateCliCache();
  answer = () => ({ err: timedOut() });
  assert.equal(await cliHasScopedKeys(), false);
  answer = () => ({ err: null, stdout: 'Usage: fuseraft keychain [--endpoint <url>]' });
  assert.equal(await cliHasScopedKeys(), true);
  answer = () => ({ err: timedOut() });
  assert.equal(await cliHasScopedKeys(), true);
});

test('deleting a chat goes through the CLI, and an older CLI that refuses it is told apart', async () => {
  const failed = (code) => Object.assign(new Error('exit'), { code });
  answer = () => ({ err: null, stdout: '✓ Deleted chat a1b2c3d4' });
  assert.equal(await deleteChatFromCli('a1b2c3d4'), 'deleted');
  answer = () => ({ err: failed(1), stdout: "✗ --repl only lists chats; it can't be combined with --prune, --cleanup, or --delete." });
  assert.equal(await deleteChatFromCli('a1b2c3d4'), 'unsupported');
  answer = () => ({ err: failed(1), stdout: 'No saved chat a1b2c3d4.' });
  assert.equal(await deleteChatFromCli('a1b2c3d4'), 'deleted');
  answer = () => ({ err: failed(1), stdout: 'disk full' });
  assert.deepEqual(await deleteChatFromCli('a1b2c3d4'), { error: 'disk full' });
});
