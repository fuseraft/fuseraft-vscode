const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The fuseraft home is FUSERAFT_HOME when the homeDir setting is empty.
const vscodeStub = { workspace: { getConfiguration: () => ({ get: (_k, d) => d }) }, TreeItem: class {}, EventEmitter: class { constructor() { this.event = () => {}; } fire() {} } };
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') { return vscodeStub; }
  return original.call(this, request, parent, isMain);
};
const { chatSkillDirs, chatSkillNames, isGitSkillUrl, gitSkillArgs } = require('../out/skillsTreeProvider.js');
Module._load = original;

function writeSkill(dir, folder, name) {
  fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, folder, 'SKILL.md'), `---\nname: ${name}\ndescription: "Does ${name}."\n---\n\nSteps.\n`);
}

test('a chat finds skills in the project, the project\'s .agents, the fuseraft home and ~/.agents, in that order', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-skills-'));
  const saved = process.env.FUSERAFT_HOME;
  process.env.FUSERAFT_HOME = path.join(root, 'home');
  try {
    const project = path.join(root, 'proj');
    assert.deepEqual(chatSkillDirs(project).slice(0, 3), [
      path.join(project, '.fuseraft', 'skills'),
      path.join(project, '.agents', 'skills'),
      path.join(root, 'home', 'skills'),
    ]);
    assert.equal(chatSkillDirs(project)[3], path.join(os.homedir(), '.agents', 'skills'));
    assert.deepEqual(chatSkillDirs(undefined).slice(0, 1), [path.join(root, 'home', 'skills')]);
  } finally {
    if (saved === undefined) { delete process.env.FUSERAFT_HOME; } else { process.env.FUSERAFT_HOME = saved; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('$ completion lists project skills too, once each, and sees one added later', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-skills-'));
  const saved = process.env.FUSERAFT_HOME;
  process.env.FUSERAFT_HOME = path.join(root, 'home');
  try {
    const project = path.join(root, 'proj');
    writeSkill(path.join(root, 'home', 'skills'), 'commit', 'commit');
    writeSkill(path.join(project, '.fuseraft', 'skills'), 'commit', 'commit');
    writeSkill(path.join(project, '.agents', 'skills'), 'triage', 'triage');
    const before = chatSkillNames(project);
    assert.ok(before.includes('commit') && before.includes('triage'));
    assert.equal(before.filter(n => n === 'commit').length, 1);

    writeSkill(path.join(project, '.fuseraft', 'skills'), 'moon-fact', 'moon-fact');
    assert.ok(chatSkillNames(project).includes('moon-fact'));
  } finally {
    if (saved === undefined) { delete process.env.FUSERAFT_HOME; } else { process.env.FUSERAFT_HOME = saved; }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the git URLs skills add takes', () => {
  for (const url of ['https://github.com/fuseraft/skills.git', 'ssh://git@example.com/t/s.git', 'git@example.com:t/s.git', 'file:///tmp/s', '  https://x.org/s.git ']) {
    assert.equal(isGitSkillUrl(url), true, url);
  }
  for (const url of ['http://example.com/s.git', 'git://example.com/s.git', './skills/commit', 'git@', 'example.com/s.git']) {
    assert.equal(isGitSkillUrl(url), false, url);
  }
});

test('git skill arguments: --path and --ref only when given', () => {
  assert.deepEqual(gitSkillArgs(' https://x.org/s.git ', '', ''), ['https://x.org/s.git']);
  assert.deepEqual(gitSkillArgs('https://x.org/s.git', ' commit ', 'v2'), ['https://x.org/s.git', '--path', 'commit', '--ref', 'v2']);
});
