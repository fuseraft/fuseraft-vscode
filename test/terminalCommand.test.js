const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') { return {}; }
  return original.call(this, request, parent, isMain);
};
const { terminalCommand, shellKind } = require('../out/fuseraftUtils.js');
Module._load = original;

const exe = 'C:\\Users\\Ann Lee\\AppData\\Local\\fuseraft\\bin\\fuseraft.exe';

test('a plain program and arguments are typed as they are, in every shell', () => {
  for (const shell of ['powershell.exe', 'C:\\Windows\\System32\\cmd.exe', '/bin/bash']) {
    assert.equal(terminalCommand('fuseraft', ['update'], shell, 'win32'), 'fuseraft update');
  }
});

test('PowerShell runs a quoted program with &, and doubles quotes inside', () => {
  assert.equal(terminalCommand(exe, ['update'], 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'win32'),
    "& 'C:\\Users\\Ann Lee\\AppData\\Local\\fuseraft\\bin\\fuseraft.exe' update");
  assert.equal(terminalCommand('fuseraft', ['memory', 'delete', "Ann's notes"], 'powershell.exe', 'win32'),
    "fuseraft memory delete 'Ann''s notes'");
  assert.equal(terminalCommand('fuseraft', ['skills', 'remove', '@x,y'], 'powershell.exe', 'win32'),
    "fuseraft skills remove '@x,y'");
});

test('cmd double-quotes, and a POSIX shell quotes a Windows path whose backslashes it would eat', () => {
  assert.equal(terminalCommand(exe, ['update'], 'cmd.exe', 'win32'), `"${exe}" update`);
  assert.equal(terminalCommand('C:\\fuseraft\\fuseraft.exe', ['update'], 'C:\\Program Files\\Git\\bin\\bash.exe', 'win32'),
    "'C:\\fuseraft\\fuseraft.exe' update");
});

test('an unknown shell is PowerShell on Windows and POSIX elsewhere', () => {
  assert.equal(shellKind('', 'win32'), 'powershell');
  assert.equal(shellKind('', 'linux'), 'posix');
  assert.equal(shellKind('/usr/bin/zsh', 'darwin'), 'posix');
});

test('bash runs the POSIX line with each argument intact', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuseraft term '));
  const bin = path.join(dir, "it's a bin");
  fs.writeFileSync(bin, '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n', { mode: 0o755 });
  try {
    const line = terminalCommand(bin, ['memory', 'delete', "Ann's \"notes\" $HOME `x` \\ ;"], '/bin/bash', 'linux');
    assert.equal(cp.execFileSync('/bin/bash', ['-c', line]).toString(), "[memory][delete][Ann's \"notes\" $HOME `x` \\ ;]");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
