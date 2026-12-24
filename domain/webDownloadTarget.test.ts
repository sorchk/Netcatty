import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveWebLocalDownloadDirectory } from './webDownloadTarget.ts';

const pane = (isLocal: boolean, currentPath: string) => ({
  connection: { isLocal, currentPath },
});

test('web download target prefers the local left pane', () => {
  assert.equal(
    resolveWebLocalDownloadDirectory(pane(true, '/home/user/downloads'), pane(false, '/remote')),
    '/home/user/downloads',
  );
});

test('web download target falls back to a local right pane', () => {
  assert.equal(
    resolveWebLocalDownloadDirectory(pane(false, '/remote'), pane(true, '/home/user')),
    '/home/user',
  );
});

test('web download target is unavailable without a local pane or path', () => {
  assert.equal(resolveWebLocalDownloadDirectory(pane(false, '/a'), pane(false, '/b')), null);
  assert.equal(resolveWebLocalDownloadDirectory(pane(true, ''), pane(false, '/b')), null);
  assert.equal(resolveWebLocalDownloadDirectory(null, undefined), null);
});
