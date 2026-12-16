const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') { return {}; }
  return original.call(this, request, parent, isMain);
};
const { cliCanSelfUpdate, isCliOlderThan } = require('../out/fuseraftUtils.js');
Module._load = original;

test('a Windows CLI from before 1.9.0 cannot update itself; any other can', () => {
  assert.equal(cliCanSelfUpdate('fuseraft 1.3.18-alpha.0.5+2e4a30f', 'win32'), false);
  assert.equal(cliCanSelfUpdate('1.8.9', 'win32'), false);
  assert.equal(cliCanSelfUpdate('fuseraft 1.9.0', 'win32'), true);
  assert.equal(cliCanSelfUpdate('fuseraft 1.47.0', 'win32'), true);
  assert.equal(cliCanSelfUpdate('fuseraft 1.3.18', 'linux'), true);
  assert.equal(cliCanSelfUpdate('fuseraft dev', 'win32'), true);
});

test('versions compare by major, minor and patch', () => {
  assert.equal(isCliOlderThan('1.10.0', [1, 9, 0]), false);
  assert.equal(isCliOlderThan('0.99.99', [1, 9, 0]), true);
  assert.equal(isCliOlderThan('2.0.0', [1, 9, 0]), false);
});
