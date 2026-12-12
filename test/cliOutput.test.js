// Tests for src/cliOutput.ts. Run with `npm test` (which compiles first).
const test = require('node:test');
const assert = require('node:assert/strict');
const { cliErrorText } = require('../out/cliOutput.js');

test('cliErrorText joins the CLI\'s wrapped error into one line without its mark or colors', () => {
  const printed = '\x1b[31m✗ fuseraft reaches your keyring through secret-tool, which isn\'t installed. \nInstall it and try again.\x1b[0m\n\n';
  assert.equal(cliErrorText(printed), 'fuseraft reaches your keyring through secret-tool, which isn\'t installed. Install it and try again.');
});

test('cliErrorText is empty when the CLI printed nothing', () => {
  assert.equal(cliErrorText('\n \n'), '');
});
