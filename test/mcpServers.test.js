const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const vscode = { workspace: { getConfiguration: () => ({ get: (_n, fallback) => fallback }) }, TreeItem: class {}, EventEmitter: class {} };
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') { return vscode; }
  return original.call(this, request, parent, isMain);
};
const { readMcpServers } = require('../out/mcpTreeProvider.js');
Module._load = original;

test('a server saved with enabled false is read as off, and any other is on', () => {
  const config = JSON.stringify({ mcpServers: [
    { Name: 'wiki', Command: 'wiki-mcp', Enabled: false },
    { name: 'jira', command: 'jira-mcp' },
  ] });
  const servers = readMcpServers(config, JSON.stringify([{ Name: 'sql', Transport: 'http', Url: 'https://x' }]));

  assert.deepEqual(servers.map(s => [s.name, s.enabled]), [['wiki', false], ['jira', true], ['sql', true]]);
});
