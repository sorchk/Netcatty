"use strict";

/**
 * Desktop window manager replacement for the Node-only web runtime.
 * Desktop-only channels are blocked by the web IPC registry, so these methods
 * only need to stay harmless while shared bridges initialize.
 */
function createWindowManagerStub({ getHostWindow } = {}) {
  const hostWindow = () => (typeof getHostWindow === "function" ? getHostWindow() : null);
  let quitting = false;
  return {
    getMainWindow: hostWindow,
    getMainWindows: () => {
      const win = hostWindow();
      return win ? [win] : [];
    },
    getAppContentWindows: () => {
      const win = hostWindow();
      return win ? [win] : [];
    },
    getManagedAppWindows: () => {
      const win = hostWindow();
      return win ? [win] : [];
    },
    getTerminalPopupWindows: () => [],
    getSettingsWindow: () => null,
    getTrayPanelWindow: () => null,
    getDirtyEditorWindows: () => [],
    getCurrentLanguage: () => "en",
    setIsQuitting: (value) => { quitting = value === true; },
    isQuitting: () => quitting,
    setPluginApplicationMenuProvider: () => {},
    setAppContentWindowClosedHandler: () => {},
    createWindow: async () => {
      throw new Error("Browser windows are not available in the Node web runtime");
    },
    openSettingsWindow: async () => null,
    closeSettingsWindow: () => {},
    openEditorWindow: async () => null,
    openTerminalPopupWindow: async () => null,
    closeTerminalPopupWindow: () => {},
    closeEditorWindowTabs: async () => ({ closed: 0 }),
    dockEditorTab: async () => null,
    focusEditorTab: async () => false,
    remapEditorSession: async () => false,
    reportEditorDirty: () => {},
    reportEditorTabsClosed: () => {},
    saveEditorWindowTab: () => {},
    sendWhenRendererReady: async (win, channel, payload) => {
      try {
        const target = win?.webContents ? win : hostWindow();
        target?.webContents?.send?.(channel, payload);
        return { delivered: true };
      } catch {
        return { delivered: false };
      }
    },
    waitForRendererReady: async () => true,
    tryOpenExternalWithFallback: async () => false,
    buildAppMenu: () => null,
    prewarmSettingsWindow: () => {},
  };
}

module.exports = { createWindowManagerStub };
