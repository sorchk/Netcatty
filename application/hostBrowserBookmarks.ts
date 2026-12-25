import type { BrowserBookmark } from '../domain/browserBookmark';
import { isWebMode } from '../domain/webMode';
import { netcattyBridge } from '../infrastructure/services/netcattyBridge';

let cachedBookmarks: BrowserBookmark[] | undefined;

export function getCachedHostBrowserBookmarks(): BrowserBookmark[] | undefined {
  // The embedded host browser is desktop-only; web mode never owns bookmarks.
  if (isWebMode()) return undefined;
  return cachedBookmarks?.map((item) => ({ ...item }));
}

export async function collectHostBrowserBookmarks(): Promise<BrowserBookmark[] | undefined> {
  // Web mode has no host-browser IPC handlers. Returning [] here would look
  // like an explicit reset to cloud sync and wipe bookmarks from desktop
  // devices, so report the capability as unavailable instead.
  if (isWebMode()) return undefined;
  const reader = netcattyBridge.get()?.getHostBrowserBookmarks;
  if (!reader) return cachedBookmarks;
  const items = await reader();
  cachedBookmarks = items;
  return getCachedHostBrowserBookmarks();
}

export async function applyHostBrowserBookmarks(items: BrowserBookmark[]): Promise<void> {
  // Web mode has no embedded host browser to apply bookmarks to.
  if (isWebMode()) return;
  const writer = netcattyBridge.get()?.applyHostBrowserBookmarks;
  if (!writer) return;
  await writer(items);
  cachedBookmarks = items;
}
