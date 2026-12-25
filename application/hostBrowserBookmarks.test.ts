import test from 'node:test';
import assert from 'node:assert/strict';

const {
  applyHostBrowserBookmarks,
  collectHostBrowserBookmarks,
  getCachedHostBrowserBookmarks,
} = await import('./hostBrowserBookmarks.ts');

const bookmarks = [{
  id: 'bookmark-1',
  title: 'Example',
  url: 'https://example.com',
  createdAt: 1,
  updatedAt: 2,
}];

function installWindow(value: unknown): void {
  Object.defineProperty(globalThis, 'window', {
    value,
    configurable: true,
    writable: true,
  });
}

test.afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

test('web mode skips host-browser bookmark channels', async () => {
  let invoked = false;
  installWindow({
    __NETCATTY_WEB__: true,
    netcatty: {
      async getHostBrowserBookmarks() {
        invoked = true;
        throw new Error("No handler registered for 'netcatty:host-browser:bookmarks:get-all'");
      },
      async applyHostBrowserBookmarks() {
        invoked = true;
        throw new Error("No handler registered for 'netcatty:host-browser:bookmarks:apply'");
      },
    },
  });

  assert.equal(await collectHostBrowserBookmarks(), undefined);
  await applyHostBrowserBookmarks(bookmarks as never);
  assert.equal(invoked, false);
  assert.equal(getCachedHostBrowserBookmarks(), undefined);
});

test('desktop mode still reads and applies host-browser bookmarks', async () => {
  let applied: unknown;
  installWindow({
    netcatty: {
      async getHostBrowserBookmarks() {
        return bookmarks;
      },
      async applyHostBrowserBookmarks(items: unknown) {
        applied = items;
      },
    },
  });

  assert.deepEqual(await collectHostBrowserBookmarks(), bookmarks);
  assert.deepEqual(getCachedHostBrowserBookmarks(), bookmarks);

  await applyHostBrowserBookmarks(bookmarks as never);
  assert.deepEqual(applied, bookmarks);
});
