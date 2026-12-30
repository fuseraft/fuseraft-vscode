// Tests for src/displayPath.ts. Run with `npm test` (which compiles first).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { tildify } = require('../out/displayPath.js');

const home = path.join(path.sep, 'home', 'ada');

test('tildify shortens a path under the home folder', () => {
  assert.equal(tildify(path.join(home, '.fuseraft', 'settings.json'), home), `~${path.sep}${path.join('.fuseraft', 'settings.json')}`);
});

test('tildify leaves a path outside the home folder alone', () => {
  const other = path.join(path.sep, 'home', 'adam', 'settings.json');
  assert.equal(tildify(other, home), other);
  assert.equal(tildify(path.join(path.sep, 'etc', 'fuseraft.json'), home), path.join(path.sep, 'etc', 'fuseraft.json'));
});

test('tildify leaves the home folder itself, and an unknown home, alone', () => {
  assert.equal(tildify(home, home), home);
  assert.equal(tildify(path.join(home, 'x'), ''), path.join(home, 'x'));
});
