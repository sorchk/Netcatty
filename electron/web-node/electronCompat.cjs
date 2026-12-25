"use strict";

/**
 * Electron compatibility layer for running Netcatty's main process under
 * plain Node (no Chromium / Electron binary).
 *
 * Only the APIs touched by the web-mode startup path and shared bridges are
 * implemented. Desktop-only features remain blocked by the web IPC registry.
 */

const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const { createHeadlessHostWindow } = require("./hostWindow.cjs");
const { resolveAppVersion } = require("../appVersion.cjs");

const repoRoot = path.resolve(__dirname, "..", "..");
const packageJson = (() => {
  try {
    return require(path.join(repoRoot, "package.json"));
  } catch {
    return {};
  }
})();

function homeDir() {
  return os.homedir();
}

function defaultConfigDir() {
  if (process.platform === "darwin") {
    return path.join(homeDir(), "Library", "Application Support");
  }
  if (process.platform === "win32") {
    return process.env.APPDATA || path.join(homeDir(), "AppData", "Roaming");
  }
  return process.env.XDG_CONFIG_HOME || path.join(homeDir(), ".config");
}

function defaultCacheDir() {
  if (process.platform === "darwin") return path.join(homeDir(), "Library", "Caches");
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA || path.join(homeDir(), "AppData", "Local");
  }
  return process.env.XDG_CACHE_HOME || path.join(homeDir(), ".cache");
}

function defaultAppDataDir() {
  if (process.platform === "darwin") {
    return path.join(homeDir(), "Library", "Application Support");
  }
  if (process.platform === "win32") {
    return process.env.APPDATA || path.join(homeDir(), "AppData", "Roaming");
  }
  return process.env.XDG_CONFIG_HOME || path.join(homeDir(), ".config");
}

function defaultDocumentsDir() {
  return path.join(homeDir(), "Documents");
}

function resolveDefaultPath(userData, name) {
  switch (name) {
    case "home":
      return homeDir();
    case "appData":
    case "userData":
      return process.env.NETCATTY_WEB_DATA_DIR && name !== "appData"
        ? process.env.NETCATTY_WEB_DATA_DIR
        : path.join(defaultAppDataDir(), "Netcatty");
    case "sessionData":
      return process.env.NETCATTY_WEB_DATA_DIR || path.join(defaultAppDataDir(), "Netcatty");
    case "cache":
      return path.join(defaultCacheDir(), "Netcatty");
    case "temp":
      return os.tmpdir();
    case "logs":
      return path.join(process.env.NETCATTY_WEB_DATA_DIR || path.join(defaultAppDataDir(), "Netcatty"), "logs");
    case "crashDumps":
      return path.join(process.env.NETCATTY_WEB_DATA_DIR || path.join(defaultAppDataDir(), "Netcatty"), "Crashpad");
    case "downloads":
      return path.join(homeDir(), "Downloads");
    case "documents":
      return defaultDocumentsDir();
    case "desktop":
      return path.join(homeDir(), "Desktop");
    case "music":
      return path.join(homeDir(), "Music");
    case "pictures":
      return path.join(homeDir(), "Pictures");
    case "videos":
      return path.join(homeDir(), "Videos");
    case "exe":
      return process.execPath;
    case "module":
      return process.execPath;
    default:
      return path.join(process.env.NETCATTY_WEB_DATA_DIR || path.join(defaultAppDataDir(), "Netcatty"), name);
  }
}

function createApp() {
  const app = new EventEmitter();
  const pathOverrides = new Map();

  const cliSwitches = new Map();
  const commandLine = {
    appendSwitch(name, value) {
      if (value === undefined) cliSwitches.set(name, true);
      else cliSwitches.set(name, value);
    },
    appendArgument(value) {
      if (!Array.isArray(commandLine._args)) commandLine._args = [];
      commandLine._args.push(String(value));
    },
    hasSwitch(name) {
      return cliSwitches.has(name);
    },
    getSwitchValue(name) {
      return cliSwitches.get(name) === true ? "" : cliSwitches.get(name) || "";
    },
    removeSwitch(name) {
      cliSwitches.delete(name);
    },
  };
  commandLine._args = [];

  let appName = "Netcatty";
  let ready = false;
  let readyPromise = null;

  app.commandLine = commandLine;
  app.isPackaged = process.env.NETCATTY_NODE_WEB_UNPACKAGED === "1" ? false : true;
  app.whenReady = () => {
    if (ready) return Promise.resolve();
    if (!readyPromise) {
      readyPromise = Promise.resolve().then(() => {
        ready = true;
        try {
          fs.mkdirSync(app.getPath("userData"), { recursive: true });
        } catch {
          // ignore unwritable profile directories; callers report details
        }
        return undefined;
      });
    }
    return readyPromise;
  };
  app.isReady = () => ready;
  app.requestSingleInstanceLock = () => true;
  app.hasSingleInstanceLock = () => true;
  app.releaseSingleInstanceLock = () => {};
  app.getName = () => appName;
  app.setName = (value) => {
    if (typeof value === "string" && value.length > 0) appName = value;
  };
  app.getVersion = () => resolveAppVersion({
    packageVersion: packageJson.version,
    rootDir: repoRoot,
    env: process.env,
  });
  app.getAppPath = () => process.env.NETCATTY_APP_PATH || repoRoot;
  app.getLocale = () => "en-US";
  app.getLocaleCountryCode = () => "US";
  app.getSystemLocale = () => "en-US";
  app.getPreferredSystemLanguages = () => ["en-US"];
  app.getPath = (name) => {
    if (pathOverrides.has(name)) return pathOverrides.get(name);
    const resolved = resolveDefaultPath(app.getPath, appName);
    if (name === "userData" || name === "sessionData") {
      if (process.env.NETCATTY_WEB_DATA_DIR) return process.env.NETCATTY_WEB_DATA_DIR;
      return path.join(defaultAppDataDir(), appName);
    }
    return resolved;
  };
  app.setPath = (name, value) => {
    if (typeof name === "string" && typeof value === "string") pathOverrides.set(name, value);
  };
  app.getLoginItemSettings = () => ({
    openAtLogin: false,
    openAsHidden: false,
    wasOpenedAtLogin: false,
    wasOpenedAsHidden: false,
    restoreState: false,
    executableWillLaunchAtLogin: false,
    launchItems: [],
  });
  app.setLoginItemSettings = () => {};
  app.setAsDefaultProtocolClient = () => false;
  app.isDefaultProtocolClient = () => false;
  app.setAboutPanelOptions = () => {};
  app.showAboutPanel = () => {};
  app.setBadgeCount = () => false;
  app.getBadgeCount = () => 0;
  app.setUserTasks = () => {};
  app.getJumpListSettings = () => ({ minimized: false, removedItems: [] });
  app.setJumpList = () => {};
  app.addRecentDocument = () => {};
  app.clearRecentDocuments = () => {};
  app.getFileIcon = async () => emptyNativeImage();
  app.getGPUFeatureStatus = () => ({});
  app.getGPUInfo = async () => ({});
  app.disableHardwareAcceleration = () => {};
  app.enableSandbox = () => {};
  app.setAppUserModelId = () => {};
  app.setActivationPolicy = () => {};
  app.setAppLogsPath = () => {};
  app.focus = () => {};
  app.hide = () => {};
  app.show = () => {};
  app.on("will-quit", () => {});
  app.quit = () => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    app.emit("before-quit", event);
    if (event.defaultPrevented) return;
    app.emit("will-quit", event);
    app.emit("quit", event);
    process.exit(0);
  };
  app.exit = (code = 0) => {
    process.exit(code);
  };
  app.relaunch = () => {};
  app.dock = {
    hide: () => {},
    show: () => {},
    setIcon: () => {},
    setBadge: () => {},
    getBadge: () => "",
    isVisible: () => false,
  };
  return app;
}

function emptyNativeImage() {
  return {
    isEmpty: () => true,
    getSize: () => ({ width: 0, height: 0 }),
    getScaleFactors: () => [],
    toPNG: () => Buffer.alloc(0),
    toJPEG: () => Buffer.alloc(0),
    toBitmap: () => Buffer.alloc(0),
    toDataURL: () => "",
    getBitmap: () => Buffer.alloc(0),
    resize: () => emptyNativeImage(),
    crop: () => emptyNativeImage(),
    addRepresentation: () => {},
    setTemplateImage: () => {},
  };
}

function createIpcMain() {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => {
    if (handlers.has(channel)) {
      throw new Error(`Attempted to register a second handler for '${channel}'`);
    }
    handlers.set(channel, handler);
  };
  ipcMain.handleOnce = (channel, handler) => {
    ipcMain.handle(channel, handler);
  };
  ipcMain.removeHandler = (channel) => {
    handlers.delete(channel);
  };
  ipcMain._handlers = handlers;
  return ipcMain;
}

function createFakeWindow(options = {}) {
  const win = createHeadlessHostWindow();
  if (options && typeof options === "object") {
    for (const [key, value] of Object.entries(options)) {
      if (typeof value !== "function" && key in win) continue;
    }
  }
  return win;
}

function createElectronCompat() {
  const app = createApp();
  const ipcMain = createIpcMain();
  const hostWindows = [];
  const virtualClients = new WeakSet();

  const BrowserWindow = class BrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      console.warn("[WebNode] BrowserWindow constructor called; returning a headless stub window");
      return createFakeWindow(options);
    }
    static getAllWindows() {
      return [...hostWindows];
    }
    static getFocusedWindow() {
      return hostWindows[0] || null;
    }
    static fromWebContents(contents) {
      if (!contents) return null;
      return hostWindows.find((win) => win.webContents === contents) || null;
    }
    static fromId(id) {
      return hostWindows.find((win) => win.id === id) || null;
    }
  };

  const webContents = new EventEmitter();
  webContents.getAllWebContents = () => hostWindows.map((win) => win.webContents);
  webContents.getFocusedWebContents = () => hostWindows[0]?.webContents || null;
  webContents.fromId = (id) => hostWindows.find((win) => win.webContents?.id === id)?.webContents || null;
  webContents.fromDevToolsTargetId = () => null;

  const screen = new EventEmitter();
  const primaryDisplay = {
    id: 1,
    label: "Node Web",
    bounds: { x: 0, y: 0, width: 1280, height: 800 },
    workArea: { x: 0, y: 0, width: 1280, height: 800 },
    size: { width: 1280, height: 800 },
    workAreaSize: { width: 1280, height: 800 },
    scaleFactor: 1,
    rotation: 0,
    internal: false,
    touchSupport: "available",
    colorSpace: "sRGB",
  };
  screen.getAllDisplays = () => [primaryDisplay];
  screen.getPrimaryDisplay = () => primaryDisplay;
  screen.getDisplayMatching = () => primaryDisplay;
  screen.getDisplayNearestPoint = () => primaryDisplay;
  screen.getCursorScreenPoint = () => ({ x: 0, y: 0 });

  const nativeTheme = new EventEmitter();
  nativeTheme.shouldUseDarkColors = false;
  nativeTheme.shouldUseHighContrastColors = false;
  nativeTheme.shouldUseInvertedColorScheme = false;
  nativeTheme.inForcedColorsMode = false;
  nativeTheme.themeSource = "system";

  const safeStorage = {
    isEncryptionAvailable: () => false,
    isAsyncEncryptionAvailable: async () => false,
    getSelectedStorageBackend: () => "basic_text",
    setUsePlainTextEncryption: () => {},
    encryptString: (plainText) => Buffer.from(`v10${String(plainText)}`, "utf8"),
    decryptString: (encrypted) => {
      const buffer = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
      const text = buffer.toString("utf8");
      return text.startsWith("v10") ? text.slice(3) : text;
    },
  };

  const clipboardState = { text: "", buffers: new Map() };
  const clipboard = {
    readText: () => clipboardState.text,
    writeText: (value) => { clipboardState.text = String(value ?? ""); },
    readHTML: () => "",
    writeHTML: () => {},
    readRTF: () => "",
    writeRTF: () => {},
    availableFormats: () => [],
    has: (format) => format === "text/plain" ? clipboardState.text.length > 0 : false,
    read: () => ({ text: clipboardState.text }),
    readImage: () => emptyNativeImage(),
    writeImage: () => {},
    readBuffer: (format) => clipboardState.buffers.get(String(format)) || Buffer.alloc(0),
    writeBuffer: (format, buffer) => { clipboardState.buffers.set(String(format), Buffer.from(buffer)); },
    clear: () => { clipboardState.text = ""; clipboardState.buffers.clear(); },
  };

  const dialog = {
    showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
    showMessageBoxSync: () => 0,
    showErrorBox: (title, content) => { console.warn(`[WebNode] ${title}: ${content}`); },
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showOpenDialogSync: () => undefined,
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    showSaveDialogSync: () => undefined,
    showCertificateTrustDialog: async () => {},
  };

  const shell = {
    openExternal: async () => {},
    openPath: async () => "Not available in the Node web runtime",
    showItemInFolder: () => {},
    trashItem: async () => {},
    beep: () => {},
    readShortcutLink: () => null,
    writeShortcutLink: () => false,
  };

  const protocol = {
    registerSchemesAsPrivileged: () => {},
    registerFileProtocol: () => {},
    registerStringProtocol: () => {},
    registerBufferProtocol: () => {},
    registerHttpProtocol: () => {},
    registerStreamProtocol: () => {},
    handle: () => {},
    unhandle: () => {},
    isProtocolHandled: () => false,
  };

  class Menu extends EventEmitter {
    constructor() {
      super();
      this.items = [];
    }
    static buildFromTemplate(template) {
      const menu = new Menu();
      menu.template = template;
      return menu;
    }
    static setApplicationMenu(menu) {
      electronCompat.applicationMenu = menu || null;
    }
    static getApplicationMenu() {
      return electronCompat.applicationMenu || null;
    }
    static sendActionToFirstResponder() {}
    append(item) { this.items.push(item); }
    insert(pos, item) { this.items.splice(pos, 0, item); }
    remove(item) { const index = this.items.indexOf(item); if (index >= 0) this.items.splice(index, 1); }
    popup() {}
    closePopup() {}
  }

  class Tray extends EventEmitter {
    constructor() {
      super();
      this._destroyed = false;
    }
    setToolTip() {}
    setTitle() {}
    setContextMenu() {}
    setImage() {}
    setPressedImage() {}
    setIgnoreDoubleClickEvents() {}
    destroy() { this._destroyed = true; this.emit("destroyed"); }
    isDestroyed() { return this._destroyed; }
    getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; }
    getIgnoreDoubleClickEvents() { return false; }
    popUpContextMenu() {}
  }

  class Notification extends EventEmitter {
    static isSupported() { return false; }
    constructor(options = {}) {
      super();
      this.title = options.title || "";
      this.body = options.body || "";
    }
    show() { console.warn("[WebNode] System notifications are not available"); }
    close() {}
  }

  const globalShortcut = {
    register: () => false,
    registerAll: () => {},
    unregister: () => {},
    unregisterAll: () => {},
    isRegistered: () => false,
  };

  const powerMonitor = new EventEmitter();
  powerMonitor.getSystemIdleState = () => "active";
  powerMonitor.getSystemIdleTime = () => 0;
  powerMonitor.isOnBatteryPower = () => false;

  const systemPreferences = new EventEmitter();
  systemPreferences.getMediaAccessStatus = () => "denied";
  systemPreferences.askForMediaAccess = async () => false;
  systemPreferences.getColor = () => "#000000";
  systemPreferences.getAccentColor = () => "0078d4ff";
  systemPreferences.getUserDefault = () => "";
  systemPreferences.setUserDefault = () => {};
  systemPreferences.isDarkMode = () => false;
  systemPreferences.getEffectiveAppearance = () => ({
    name: "light",
    shouldUseDarkColors: false,
    shouldUseHighContrastColors: false,
    shouldUseInvertedColorScheme: false,
  });
  systemPreferences.canPromptTouchID = () => false;
  systemPreferences.promptTouchID = async () => { throw new Error("Touch ID is not available"); };

  const desktopCapturer = {
    getSources: async () => [],
  };

  const crashReporter = new EventEmitter();
  crashReporter.start = () => {};
  crashReporter.stop = () => {};
  crashReporter.getLastCrashReport = () => null;
  crashReporter.getUploadedReports = () => [];
  crashReporter.getUploadToServer = () => false;
  crashReporter.setUploadToServer = () => {};
  crashReporter.addExtraParameter = () => {};
  crashReporter.removeExtraParameter = () => {};
  crashReporter.getParameters = () => ({});

  const session = new EventEmitter();
  const noopSession = new EventEmitter();
  noopSession.setPermissionRequestHandler = () => {};
  noopSession.setPermissionCheckHandler = () => {};
  noopSession.setCertificateVerifyProc = () => {};
  noopSession.setPreloads = () => {};
  noopSession.getPreloads = () => [];
  noopSession.clearCache = async () => {};
  noopSession.clearStorageData = async () => {};
  noopSession.cookies = {
    get: async () => [],
    set: async () => {},
    remove: async () => {},
  };
  noopSession.webRequest = {
    onBeforeRequest: () => {},
    onBeforeSendHeaders: () => {},
    onHeadersReceived: () => {},
    onCompleted: () => {},
  };
  session.defaultSession = noopSession;
  session.fromPartition = () => noopSession;
  session.fromPath = () => noopSession;

  const nativeImage = {
    empty: emptyNativeImage,
    createEmpty: emptyNativeImage,
    createFromPath: () => emptyNativeImage(),
    createFromBuffer: () => emptyNativeImage(),
    createFromDataURL: () => emptyNativeImage(),
    createFromNamedImage: () => emptyNativeImage(),
    createThumbnailFromPath: async () => emptyNativeImage(),
  };

  const electronCompat = {
    app,
    BrowserWindow,
    webContents,
    ipcMain,
    Menu,
    protocol,
    shell,
    clipboard,
    session,
    dialog,
    Tray,
    Notification,
    nativeImage,
    nativeTheme,
    screen,
    safeStorage,
    globalShortcut,
    powerMonitor,
    systemPreferences,
    desktopCapturer,
    crashReporter,
    inAppPurchase: { canMakePayments: () => false },
    net: { isOnline: () => true },
    __netcattyNodeCompat: true,
    __setHostWindow(win) {
      hostWindows.length = 0;
      if (win) hostWindows.push(win);
    },
    __getHostWindow() {
      return hostWindows[0] || null;
    },
  };
  electronCompat.applicationMenu = null;
  return electronCompat;
}

module.exports = createElectronCompat();
module.exports.createElectronCompat = createElectronCompat;
