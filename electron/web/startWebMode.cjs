"use strict";

const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const { installIpcRegistry } = require("./ipcRegistry.cjs");
const { createWebServer } = require("../webServer.cjs");

const BLOCKED_WEB_CHANNEL_PREFIXES = [
  "netcatty:window:",
  "netcatty:update:",
  "netcatty:appLock:",
  "netcatty:tray:",
  "netcatty:trayPanel:",
  "netcatty:external-editor:",
  "netcatty:dialog:",
];

const BLOCKED_WEB_CHANNELS = new Set([
  "netcatty:selectDirectory",
  "netcatty:selectFile",
  "netcatty:selectApplication",
  "netcatty:showSaveDialog",
]);

function isBlockedWebChannel(channel) {
  if (typeof channel !== "string") return false;
  if (BLOCKED_WEB_CHANNELS.has(channel)) return true;
  return BLOCKED_WEB_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix));
}

function wrapWebRegistry(registry) {
  return {
    ...registry,
    dispatchInvoke(channel, event, args) {
      if (isBlockedWebChannel(channel)) {
        throw new Error(`Not available in web mode: ${channel}`);
      }
      return registry.dispatchInvoke(channel, event, args);
    },
    dispatchSend(channel, event, args) {
      if (isBlockedWebChannel(channel)) {
        throw new Error(`Not available in web mode: ${channel}`);
      }
      return registry.dispatchSend(channel, event, args);
    },
  };
}

function resolveToken({
  env = process.env,
  readFileSync = nodeFs.readFileSync,
  randomBytes = crypto.randomBytes,
  logger = console,
} = {}) {
  const direct = env.NETCATTY_WEB_TOKEN;
  if (typeof direct === "string" && direct.length > 0) {
    return direct;
  }

  const tokenFile = env.NETCATTY_WEB_TOKEN_FILE;
  if (typeof tokenFile === "string" && tokenFile.length > 0) {
    const value = String(readFileSync(tokenFile, "utf8")).trim();
    if (!value) {
      throw new Error(`Web token file is empty: ${tokenFile}`);
    }
    return value;
  }

  const generated = randomBytes(24).toString("base64url");
  logger.log(`[Web] Generated access token: ${generated}`);
  return generated;
}

function applyElectronPatches({
  electronModule,
  hostWindow,
  server,
  virtualClients,
  virtualById,
}) {
  const { BrowserWindow, webContents } = electronModule;

  if (BrowserWindow && typeof BrowserWindow.fromWebContents === "function") {
    const originalFromWebContents = BrowserWindow.fromWebContents;
    BrowserWindow.fromWebContents = (target) => (
      virtualClients.has(target)
        ? hostWindow
        : originalFromWebContents.call(BrowserWindow, target)
    );
  }

  if (webContents) {
    if (typeof webContents.fromId === "function") {
      const originalFromId = webContents.fromId;
      webContents.fromId = (id) => virtualById.get(id) ?? originalFromId.call(webContents, id);
    }
    if (typeof webContents.getAllWebContents === "function") {
      const originalGetAllWebContents = webContents.getAllWebContents;
      webContents.getAllWebContents = () => [
        ...originalGetAllWebContents.call(webContents),
        ...Array.from(virtualById.values()),
      ];
    }
  }

  if (hostWindow && hostWindow.webContents) {
    hostWindow.webContents.send = (channel, ...args) => server.broadcast(channel, args);
  }
}

async function startWebMode({
  electronModule,
  app,
  path,
  fs,
  preload,
  effectiveDevServerUrl,
  isDev,
  electronDir,
  appPath,
  appIconManager,
  registerBridges,
  getWindowManager,
}) {
  const registry = installIpcRegistry(electronModule.ipcMain);

  const virtualClients = new Set();
  const virtualById = new Map();

  const isNodeWebRuntime = process.env.NETCATTY_NODE_WEB === "1" && electronModule.__netcattyNodeCompat === true;
  const hostWindow = isNodeWebRuntime
    ? (() => {
        const { createHeadlessHostWindow } = require("../web-node/hostWindow.cjs");
        const window = createHeadlessHostWindow();
        electronModule.__setHostWindow?.(window);
        registerBridges(window);
        return window;
      })()
    : await getWindowManager().createWindow(electronModule, {
        preload,
        devServerUrl: effectiveDevServerUrl,
        isDev,
        appIcon: appIconManager.getAppIconPath(appPath),
        isMac: false,
        electronDir,
        onRegisterBridge: registerBridges,
        startHidden: true,
        headless: true,
      });

  const server = createWebServer({
    host: process.env.NETCATTY_WEB_HOST || "127.0.0.1",
    port: Number(process.env.NETCATTY_WEB_PORT || 8787),
    staticDir: process.env.NETCATTY_WEB_STATIC_DIR || path.join(electronDir, "..", "dist"),
    token: resolveToken({ readFileSync: fs?.readFileSync ? fs.readFileSync.bind(fs) : nodeFs.readFileSync }),
    registry: wrapWebRegistry(registry),
    onClientCreated: (virtualWebContents) => {
      virtualClients.add(virtualWebContents);
      if (virtualWebContents && virtualWebContents.id !== undefined) {
        virtualById.set(virtualWebContents.id, virtualWebContents);
      }
    },
    onClientDestroyed: (virtualWebContents) => {
      virtualClients.delete(virtualWebContents);
      if (virtualWebContents && virtualWebContents.id !== undefined) {
        virtualById.delete(virtualWebContents.id);
      }
    },
  });

  applyElectronPatches({
    electronModule,
    hostWindow,
    server,
    virtualClients,
    virtualById,
  });

  const { safeStorage } = electronModule;
  if (safeStorage && !safeStorage.isEncryptionAvailable()) {
    if (process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION === "1") {
      throw new Error("safeStorage encryption unavailable");
    }
    console.warn("[Web] safeStorage unavailable; vault secrets will use basic_text");
  }

  const { url } = await server.start();
  console.log(`[Web] Netcatty web UI: ${url}`);

  app.on("before-quit", () => {
    try {
      getWindowManager().setIsQuitting?.(true);
    } catch {
      // ignore
    }
    void server.stop();
  });

  return { server, hostWindow };
}

module.exports = { startWebMode, resolveToken, applyElectronPatches, isBlockedWebChannel };
