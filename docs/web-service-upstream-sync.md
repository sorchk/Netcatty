# Web Service Mode: Upstream Sync and Conflict Guide

This repository is a fork of `binaricat/Netcatty` that carries Web Service Mode.
Use this guide before merging upstream `main` into this fork's `main`.

## Current baseline (2026-12-25)

- Origin: `git@github.com:sorchk/Netcatty.git`
- Upstream: `https://github.com/binaricat/Netcatty.git`
- Integration branch: `main`
- Last synced upstream commit: `d0d5de342`
- Fork HEAD at baseline: `d2fca52c4`
- Divergence: 24 commits ahead of `upstream/main`, 0 behind
- Net diff vs `upstream/main`: 82 files changed, 7,390 insertions(+), 133 deletions(-)
  - 36 new files (~6,832 lines)
  - 46 modified existing files (+558 / -133)
- Use `main`. The `web-service-mode` branches are older snapshots.

Update this block after every upstream merge. To refresh the numbers:

```bash
git fetch upstream main
git rev-list --count main..upstream/main   # commits behind upstream
git rev-list --count upstream/main..main   # commits ahead of upstream
git diff --stat upstream/main..main
```

## What the fork changes

### New web runtime and transport

- `electron/webServer.cjs`: HTTP/WebSocket service.
- `electron/web/startWebMode.cjs`: web-mode startup and bridge wiring.
- `electron/web/virtualWebContents.cjs`: virtual WebContents for browser clients.
- `electron/web/auth.cjs`: token/session authentication.
- `electron/web/ipcRegistry.cjs`: records and forwards `ipcMain` handlers.
- `electron/web/protocol.cjs`: WebSocket IPC protocol codec.
- `electron/web/staticServer.cjs`: static file server.
- Tests live next to their modules as `*.test.cjs`.

### Browser side

- `web/shims/webClient.ts`: browser-side WebSocket IPC client.
- `web/shims/electron.ts`: browser preload compatibility layer.
- `web.html`, `web/main.tsx`: web entry points.
- `scripts/build-web-preload.mjs`: builds the browser preload bundle.
- `vite.config.ts`: adds the `web.html` entry and worker configuration.

### Node-only runtime and packaging

- `electron/web-node/electronCompat.cjs`: Electron API compatibility layer for the
  Node-only runtime.
- `electron/web-node/start.cjs`, `hostWindow.cjs`, `windowManagerStub.cjs`:
  headless runtime helpers.
- `electron/launch.cjs`: Linux web-mode headless flags, no-sandbox and GPU flags.
- `electron/main.cjs`: web-mode startup, second-instance and quit lifecycle guards,
  and the Node web window-manager stub.
- `electron/main/registerBridges.cjs`: skips the plugin host in web mode and wires
  the runtime version resolver.
- `electron/preload.cjs`: allows the browser origin in web mode.
- `electron/bridges/windowManager/mainWindow.cjs`: headless window option.
- `electron/plugins/hostService.cjs`, `electron/appVersion.cjs`: runtime version
  resolution.
- `package.json`: `build:web`, `dev:web`, `start:web`, `package:web-binary`, and
  `build:web-preload` scripts.
- `scripts/package-web-binary.cjs`, `scripts/prune-runtime-platform.cjs`,
  `scripts/web-node-sea-bootstrap.cjs`: single-file web service packaging.
- `docs/web-service.md`, `README.md`: user-facing web-service docs.

### Web-mode degradation in existing UI and bridges

- Side panels: `domain/sidePanelLayout.ts`,
  `components/terminalLayer/TerminalLayerSidePanelSection.tsx`,
  `application/state/useWorkspaceLayoutPresetState.ts`.
  Web mode hides plugin tools only; built-in AI remains available.
- AI IPC: `electron/bridges/aiBridge.cjs` accepts authenticated virtual browser
  clients when `NETCATTY_WEB=1`.
- App lock, updates, window controls: `application/state/useAppLockState.ts`,
  `useUpdateCheck.ts`, `useWindowControls.ts`, `systemSettingsEffects.ts`.
- Settings and chrome: `components/SettingsPage.tsx`,
  `SettingsApplicationTab.tsx`, `components/settings/tabs/SettingsSystemTab.tsx`,
  `components/TopTabs.tsx`, `components/FileOpenerDialog.tsx`,
  `components/top-tabs/SessionTabContextMenuContent.tsx`.
- Application lifecycle: `application/app/AppHandlers.ts`,
  `application/app/AppSideEffects.tsx`, `application/app/useAppStartupEffects.ts`,
  `application/app/AppActiveTabChrome.tsx`.
- SFTP without native dialogs:
  `components/sftp/hooks/useSftpViewFileOps.ts`,
  `domain/webDownloadTarget.ts`, `components/sftp/sftpUploadMenu.ts`,
  `components/sftp/SftpPaneFileList.tsx`, `components/sftp/SftpPaneTreeView.tsx`.
- Sync and plugin fallbacks: `application/hostBrowserBookmarks.ts`,
  `application/pluginSyncSidecarBridge.ts`, `application/state/chatTextFileDelivery.ts`.
- Node-runtime transfer events: `electron/bridges/transferBridge.cjs`.
- Web mode signal: `domain/webMode.ts`.

The Docker packaging files were removed from the fork in `d2fca52c4`; do not
reintroduce them without a product decision.

## Invariants to preserve

1. `NETCATTY_WEB=1` means the Electron main process is serving the browser UI
   headlessly. `NETCATTY_NODE_WEB=1` means the Node-only single-file runtime.
   `window.__NETCATTY_WEB__` (read through `isWebMode()`) is the renderer signal.
2. Web mode keeps the built-in AI chat and hides desktop plugin panels. The
   plugin host is not started in web mode.
3. Browser clients are virtual WebContents, not the desktop main window. Bridge
   sender validation must accept only authenticated web clients when the
   `__netcattyWebClient` marker is present; desktop behavior must stay unchanged.
4. Web mode has no native dialogs, window controls, tray, auto-updater, app lock,
   or embedded host browser. Desktop-only IPC calls must be guarded, not called
   and ignored.
5. App version comes from `resolveRuntimeAppVersion` so web builds do not show
   `0.0.0`.
6. `VirtualWebContents` must expose any WebContents methods that new upstream
   bridges start calling. `mainFrame` was added for this reason.
7. New bridges should be registered through the normal bridge path so the web IPC
   registry can expose them. Verify sender validation and auth for every new IPC.
8. The Node-only runtime must keep `electronCompat.cjs` in sync with new Electron
   APIs used on web startup paths.

## Upstream sync procedure

1. Start from a clean working tree:

   ```bash
   git status --short
   git fetch upstream main
   git log --oneline --decorate HEAD..upstream/main
   ```

2. Merge upstream. Do not rebase the long-lived fork history; rebasing replays
   every web commit and can make you resolve the same conflict repeatedly.

   ```bash
   git merge --no-edit upstream/main
   ```

3. Optional conflict preview with Git 2.38+:

   ```bash
   git merge-tree --write-tree HEAD upstream/main
   ```

4. Resolve conflicts using the playbook below. Keep upstream behavior for desktop
   and reapply the web gates without dropping new upstream features.
5. If dependency files changed, run `npm install`. If `package-lock.json`
   conflicts, take the resolved `package.json` and regenerate the lockfile with
   `npm install`.
6. Run the verification checklist below.
7. Commit the merge if Git did not already create it, then push `main` to origin.

## Conflict playbook

| File or group | Preserve in web mode |
| --- | --- |
| `electron/main.cjs`, `electron/launch.cjs`, `electron/bridges/windowManager/mainWindow.cjs` | `NETCATTY_WEB` / `NETCATTY_NODE_WEB` startup, `startWebMode`, headless launch flags, window-manager stub, and second-instance/close/quit guards. |
| `electron/main/registerBridges.cjs`, `electron/plugins/hostService.cjs`, `electron/appVersion.cjs` | Skip the plugin host in web mode; keep new bridge registrations and `resolveRuntimeAppVersion`. |
| `electron/preload.cjs`, `electron/web/*`, `web/shims/*`, `electron/web-node/electronCompat.cjs` | Browser-origin allowance, virtual WebContents marker and `mainFrame`, browser IPC client, Node runtime shims. |
| `electron/bridges/aiBridge.cjs` | The `NETCATTY_WEB === "1" && event.sender?.__netcattyWebClient === true` acceptance path; keep upstream provider and tool changes. |
| `domain/sidePanelLayout.ts`, `components/terminalLayer/TerminalLayerSidePanelSection.tsx`, `application/state/useWorkspaceLayoutPresetState.ts` | Web filters plugin side-panel tools only. AI stays available; notes and SSH-pane SFTP behavior follows upstream. |
| `application/state/useAppLockState.ts`, `useUpdateCheck.ts`, `useWindowControls.ts`, `systemSettingsEffects.ts` | Web bypass/no-op behavior while desktop startup-lock, update, and window semantics remain upstream. |
| `components/SettingsPage.tsx`, `SettingsApplicationTab.tsx`, `SettingsSystemTab.tsx`, `components/TopTabs.tsx`, `SessionTabContextMenuContent.tsx`, `FileOpenerDialog.tsx` | Hidden desktop-only UI and redirects. Gate new decision sections that use desktop IPC. |
| `components/sftp/hooks/useSftpViewFileOps.ts`, `domain/webDownloadTarget.ts`, `components/sftp/sftpUploadMenu.ts`, `SftpPaneFileList.tsx`, `SftpPaneTreeView.tsx` | Web has no native pickers; downloads go to the local SFTP pane's current directory. Keep upstream transfer fixes. |
| `application/hostBrowserBookmarks.ts`, `application/pluginSyncSidecarBridge.ts`, `application/state/chatTextFileDelivery.ts`, `application/app/AppHandlers.ts`, `application/app/AppSideEffects.tsx`, `application/app/useAppStartupEffects.ts`, `application/app/AppActiveTabChrome.tsx`, `electron/bridges/transferBridge.cjs` | Graceful degradation: `undefined`/`null`/`unavailable`/`false`/skipped effects so web mode never corrupts desktop state. |
| `package.json`, `vite.config.ts`, `eslint.config.js`, `.gitignore`, `scripts/run-tests.mjs` | Web scripts, entries, test-root inclusion, and ignore rules. Regenerate `package-lock.json` if needed. |

## Auditing new upstream code after a merge

- Search new `ipcMain.handle`, `ipcMain.on`, `window.netcatty`, `netcatty:`, and
  `ipcRenderer.invoke` usages. Each new desktop-only IPC needs a web guard, and
  each web-reachable IPC needs sender/auth validation.
- Check new bridge files are registered through the normal bridge path and are
  routed by `electron/web/ipcRegistry.cjs`.
- If upstream calls new real-WebContents methods, implement them on
  `electron/web/virtualWebContents.cjs`.
- If upstream uses new Electron APIs on web startup paths, add shims to
  `electron/web-node/electronCompat.cjs`.
- If upstream adds a side-panel tool, decide whether web should show it.
  `filterSidePanelToolsForWeb` currently hides only plugin tools.
- If upstream adds settings, dialogs, tray, updater, app-lock, window-control, or
  shell features, search for web guards and add them where necessary.
- Re-run the sender validation tests in `electron/bridges/aiBridge.test.cjs` and
  the web transport tests after any IPC or auth change.
- Add regression tests for newly introduced web-specific behavior.

## Verification checklist

Use a scratch `HOME` or `NETCATTY_WEB_DATA_DIR` for smoke runs and clean it up
afterward.

```bash
npm run lint
npm test
npm run build:web
```

Targeted tests commonly relevant to this fork:

```bash
node --test \
  electron/web/*.test.cjs \
  electron/webServer.test.cjs \
  electron/bridges/aiBridge.test.cjs \
  electron/appVersion.test.cjs

node --test --import tsx \
  domain/sidePanelLayout.test.ts \
  domain/webDownloadTarget.test.ts \
  application/state/useAppLockState.test.ts \
  application/state/useWorkspaceLayoutPresetState.test.tsx \
  application/hostBrowserBookmarks.test.ts \
  web/shims/webClient.test.ts
```

At the 2026-12-25 baseline, `npx tsc --noEmit` reported pre-existing errors in
unrelated files; compare against the pre-merge output rather than assuming every
reported error is new.

Live smoke test:

```bash
npm run build:web
NETCATTY_WEB_TOKEN='choose-a-long-random-token' npm run start:web
```

Verify:

- token login works;
- a terminal session opens and accepts input;
- AI side-panel sync providers and a chat turn work;
- an SFTP download writes into the local pane without a native dialog;
- app lock does not block the UI;
- there are no unexpected window-control, tray, updater, plugin-host, or desktop
  dialog calls in the browser console or server log.

If packaging code changed, also run `npm run package:web-binary` and the pruning
tests under `scripts/`.

## Related docs

- `docs/web-service.md`: build, run, configuration, reverse proxy, and
  limitations.
- `AGENTS.md`: repository conventions; it links to this sync guide.
