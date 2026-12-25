"use strict";

const assert = require("node:assert/strict");
const { once, EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { WebSocket } = require("ws");
const {
  applyElectronPatches,
  isBlockedWebChannel,
  resolveToken,
  startWebMode,
} = require("./startWebMode.cjs");

function createFakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    on() {},
    once() {},
    removeHandler() {},
    removeListener() {},
    off() {},
    removeAllListeners() {},
  };
}

function makeFakeServer() {
  const broadcastCalls = [];
  return {
    broadcastCalls,
    broadcast(channel, args) {
      broadcastCalls.push({ channel, args });
    },
    stop() {
      return Promise.resolve();
    },
  };
}

test("resolveToken prefers env, token file, then generates a token", () => {
  const logged = [];
  const logger = { log: (...args) => logged.push(args.join(" ")) };

  assert.equal(
    resolveToken({
      env: { NETCATTY_WEB_TOKEN: "direct", NETCATTY_WEB_TOKEN_FILE: "/unused" },
      readFileSync: () => {
        throw new Error("should not read token file");
      },
      logger,
    }),
    "direct",
  );

  assert.equal(
    resolveToken({
      env: { NETCATTY_WEB_TOKEN_FILE: "/token.txt" },
      readFileSync: (filePath, encoding) => {
        assert.equal(filePath, "/token.txt");
        assert.equal(encoding, "utf8");
        return "  file-token \n";
      },
      logger,
    }),
    "file-token",
  );

  const token = resolveToken({
    env: {},
    randomBytes: (size) => {
      assert.equal(size, 24);
      return Buffer.alloc(size, 7);
    },
    logger,
  });
  assert.equal(token, Buffer.alloc(24, 7).toString("base64url"));
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Generated access token: /);

  assert.throws(
    () => resolveToken({
      env: { NETCATTY_WEB_TOKEN_FILE: "/empty.txt" },
      readFileSync: () => "  \n",
      logger,
    }),
    /Web token file is empty/,
  );
});

test("applyElectronPatches redirects virtual webContents and broadcasts", () => {
  const originalWebContents = { id: 1 };
  const virtual = { id: 1_000_002, send() {} };
  const hostWindow = { webContents: { send() { throw new Error("unpatched"); } } };
  const virtualClients = new Set([virtual]);
  const virtualById = new Map([[virtual.id, virtual]]);
  const originalFromWebContents = (wc) => (wc === originalWebContents ? { id: "real-window" } : null);
  const originalFromId = (id) => (id === originalWebContents.id ? originalWebContents : undefined);
  const originalGetAll = () => [originalWebContents];

  const electronModule = {
    BrowserWindow: { fromWebContents: originalFromWebContents },
    webContents: {
      fromId: originalFromId,
      getAllWebContents: originalGetAll,
    },
  };
  const server = makeFakeServer();

  applyElectronPatches({
    electronModule,
    hostWindow,
    server,
    virtualClients,
    virtualById,
  });

  assert.equal(electronModule.BrowserWindow.fromWebContents(virtual), hostWindow);
  assert.deepEqual(electronModule.BrowserWindow.fromWebContents(originalWebContents), { id: "real-window" });
  assert.equal(electronModule.webContents.fromId(virtual.id), virtual);
  assert.equal(electronModule.webContents.fromId(999), undefined);
  assert.deepEqual(electronModule.webContents.getAllWebContents(), [originalWebContents, virtual]);

  hostWindow.webContents.send("netcatty:event", { ok: true }, 2);
  assert.deepEqual(server.broadcastCalls, [
    { channel: "netcatty:event", args: [{ ok: true }, 2] },
  ]);
});

test("isBlockedWebChannel blocks desktop-only IPC channels", () => {
  const blocked = [
    "netcatty:window:close",
    "netcatty:window:minimize",
    "netcatty:window:maximize",
    "netcatty:window:focus",
    "netcatty:window:setTitle",
    "netcatty:window:isMaximized",
    "netcatty:window:anything-else",
    "netcatty:update:check",
    "netcatty:appLock:status",
    "netcatty:tray:set",
    "netcatty:trayPanel:show",
    "netcatty:external-editor:open",
    "netcatty:dialog:open",
    "netcatty:selectDirectory",
    "netcatty:selectFile",
    "netcatty:selectApplication",
    "netcatty:showSaveDialog",
  ];
  for (const channel of blocked) {
    assert.equal(isBlockedWebChannel(channel), true, `${channel} should be blocked`);
  }

  const allowed = [
    "netcatty:system:tmux:list",
    "netcatty:system:docker:list",
    "netcatty:terminal:write",
    "netcatty:ssh:connect",
    "netcatty:window",
    "netcatty:updates:check",
    "netcatty:appLocked:status",
    "netcatty:trayPanelStatus",
    "netcatty:external-editor",
    "netcatty:dialogs",
    "netcatty:selectDirectory:extra",
    "netcatty:showSaveDialogExtra",
  ];
  for (const channel of allowed) {
    assert.equal(isBlockedWebChannel(channel), false, `${channel} should be allowed`);
  }
  assert.equal(isBlockedWebChannel(undefined), false);
});

test("startWebMode creates a headless host window and serves clients", async () => {
  const envKeys = [
    "NETCATTY_WEB_HOST",
    "NETCATTY_WEB_PORT",
    "NETCATTY_WEB_TOKEN",
    "NETCATTY_WEB_TOKEN_FILE",
    "NETCATTY_WEB_STATIC_DIR",
    "NETCATTY_WEB_REQUIRE_ENCRYPTION",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-web-static-"));
  fs.writeFileSync(path.join(staticDir, "web.html"), "<!doctype html><title>web</title>");

  const originalLog = console.log;
  const logged = [];
  console.log = (...args) => logged.push(args.join(" "));

  const originalWebContents = { id: 1 };
  const electronModule = {
    ipcMain: createFakeIpcMain(),
    BrowserWindow: {
      fromWebContents: (wc) => (wc === originalWebContents ? { id: "real-window" } : null),
    },
    webContents: {
      fromId: (id) => (id === originalWebContents.id ? originalWebContents : undefined),
      getAllWebContents: () => [originalWebContents],
    },
    safeStorage: { isEncryptionAvailable: () => true },
  };
  const app = new EventEmitter();
  const hostWindow = {
    webContents: {
      send() {
        throw new Error("host window send should be patched");
      },
    },
  };
  let createWindowOptions = null;
  let registeredWindow = null;
  let quittingSet = false;
  const windowManager = {
    async createWindow(electron, options) {
      assert.equal(electron, electronModule);
      createWindowOptions = options;
      options.onRegisterBridge?.(hostWindow);
      return hostWindow;
    },
    setIsQuitting(value) {
      quittingSet = value;
    },
  };
  const registerBridges = (win) => {
    registeredWindow = win;
  };
  const preload = "/tmp/preload.cjs";

  let result = null;
  let socket = null;
  try {
    process.env.NETCATTY_WEB_HOST = "127.0.0.1";
    process.env.NETCATTY_WEB_PORT = "0";
    process.env.NETCATTY_WEB_TOKEN = "test-token";
    delete process.env.NETCATTY_WEB_TOKEN_FILE;
    process.env.NETCATTY_WEB_STATIC_DIR = staticDir;
    delete process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION;

    result = await startWebMode({
      electronModule,
      app,
      path,
      fs,
      preload,
      effectiveDevServerUrl: undefined,
      isDev: false,
      electronDir: "/tmp/app/electron",
      appPath: "/tmp/app",
      appIconManager: { getAppIconPath: () => "/tmp/icon.png" },
      registerBridges,
      getWindowManager: () => windowManager,
    });

    assert.equal(registeredWindow, hostWindow);
    assert.equal(createWindowOptions.preload, preload);
    assert.equal(createWindowOptions.isMac, false);
    assert.equal(createWindowOptions.headless, true);
    assert.equal(createWindowOptions.startHidden, true);
    assert.equal(createWindowOptions.appIcon, "/tmp/icon.png");
    assert.equal(createWindowOptions.electronDir, "/tmp/app/electron");
    assert.equal(createWindowOptions.onRegisterBridge, registerBridges);
    assert.equal(createWindowOptions.isDev, false);

    const urlLine = logged.find((line) => line.startsWith("[Web] Netcatty web UI: "));
    assert.ok(urlLine, `missing web UI log line: ${JSON.stringify(logged)}`);
    const url = urlLine.slice("[Web] Netcatty web UI: ".length);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const login = await fetch(`${url}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: "test-token" }),
      redirect: "manual",
    });
    assert.equal(login.status, 302);
    const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
    assert.match(cookie, /^netcatty_web_session=/);

    socket = new WebSocket(`${url.replace(/^http/, "ws")}/ws`, {
      headers: { cookie, origin: url },
    });
    await once(socket, "open");

    const deadline = Date.now() + 2000;
    while (electronModule.webContents.getAllWebContents().length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const allWebContents = electronModule.webContents.getAllWebContents();
    assert.equal(allWebContents.length, 2);
    const virtual = allWebContents.find((wc) => wc !== originalWebContents);
    assert.ok(virtual, "virtual webContents should be registered");
    assert.equal(electronModule.BrowserWindow.fromWebContents(virtual), hostWindow);
    assert.equal(electronModule.webContents.fromId(virtual.id), virtual);

    const blockedReply = new Promise((resolve) => {
      const listener = (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type === "rpc-reply" && message.id === 99) {
          socket.off("message", listener);
          resolve(message);
        }
      };
      socket.on("message", listener);
    });
    socket.send(JSON.stringify({
      type: "rpc",
      id: 99,
      channel: "netcatty:window:close",
    }));
    const blocked = await blockedReply;
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.message, "Not available in web mode: netcatty:window:close");

    const eventMessage = once(socket, "message");
    hostWindow.webContents.send("netcatty:test:event", { value: 1 });
    const [rawMessage] = await eventMessage;
    const frame = JSON.parse(rawMessage.toString());
    assert.equal(frame.type, "event");
    assert.equal(frame.channel, "netcatty:test:event");
    assert.deepEqual(frame.args, [{ value: 1 }]);

    socket.close();
    await once(socket, "close");
    const closeDeadline = Date.now() + 2000;
    while (electronModule.webContents.getAllWebContents().length > 1 && Date.now() < closeDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(electronModule.webContents.getAllWebContents(), [originalWebContents]);
    assert.equal(electronModule.webContents.fromId(virtual.id), undefined);

    app.emit("before-quit");
    assert.equal(quittingSet, true);
  } finally {
    console.log = originalLog;
    try {
      socket?.terminate();
    } catch {
      // ignore
    }
    if (result?.server) {
      await result.server.stop();
    }
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.rmSync(staticDir, { recursive: true, force: true });
  }
});

test("startWebMode refuses to start when encryption is required but unavailable", async () => {
  const savedRequire = process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION;
  const savedToken = process.env.NETCATTY_WEB_TOKEN;
  process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION = "1";
  process.env.NETCATTY_WEB_TOKEN = "test-token";
  try {
    const electronModule = {
      ipcMain: createFakeIpcMain(),
      BrowserWindow: { fromWebContents: () => null },
      webContents: { fromId: () => undefined, getAllWebContents: () => [] },
      safeStorage: { isEncryptionAvailable: () => false },
    };
    const hostWindow = { webContents: { send() {} } };
    await assert.rejects(
      startWebMode({
        electronModule,
        app: new EventEmitter(),
        path,
        fs,
        preload: "/tmp/preload.cjs",
        effectiveDevServerUrl: undefined,
        isDev: false,
        electronDir: "/tmp/app/electron",
        appPath: "/tmp/app",
        appIconManager: { getAppIconPath: () => "/tmp/icon.png" },
        registerBridges: () => {},
        getWindowManager: () => ({
          createWindow: async () => hostWindow,
          setIsQuitting() {},
        }),
      }),
      /safeStorage encryption unavailable/,
    );
  } finally {
    if (savedRequire === undefined) delete process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION;
    else process.env.NETCATTY_WEB_REQUIRE_ENCRYPTION = savedRequire;
    if (savedToken === undefined) delete process.env.NETCATTY_WEB_TOKEN;
    else process.env.NETCATTY_WEB_TOKEN = savedToken;
  }
});
