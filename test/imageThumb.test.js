// Tests for src/imageThumb.ts. Run with `npm test` (which compiles first).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { imageDataUrl } = require('../out/imageThumb.js');

function tempFile(name, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuseraft-thumb-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

test('imageDataUrl reads an attached image as a data URL of its type', async () => {
  const file = tempFile('Shot.PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(await imageDataUrl(file), 'data:image/png;base64,iVBORw==');
  assert.match(await imageDataUrl(tempFile('a.jpeg', 'x')), /^data:image\/jpeg;base64,/);
});

test('imageDataUrl skips files that are not images the chat sends', async () => {
  assert.equal(await imageDataUrl(tempFile('notes.txt', 'hello')), undefined);
  assert.equal(await imageDataUrl(tempFile('logo.svg', '<svg/>')), undefined);
});

test('imageDataUrl skips a missing, empty or oversized file', async () => {
  assert.equal(await imageDataUrl(path.join(os.tmpdir(), 'fuseraft-no-such-image.png')), undefined);
  assert.equal(await imageDataUrl(tempFile('empty.png', '')), undefined);
  assert.equal(await imageDataUrl(tempFile('big.png', Buffer.alloc(11)), 10), undefined);
});

test('imageDataUrl skips a directory named like an image', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuseraft-thumb-'));
  fs.mkdirSync(path.join(dir, 'folder.png'));
  assert.equal(await imageDataUrl(path.join(dir, 'folder.png')), undefined);
});
