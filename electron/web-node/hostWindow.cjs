"use strict";

const { EventEmitter } = require("node:events");

let nextWindowId = 1;

/**
 * Minimal stand-in for Electron's BrowserWindow used by the Node web runtime.
 * Bridges only ever need the handful of window methods below; renderer
 * traffic goes through VirtualWebContents and the web server, not a Chromium
 * window.
 */
function createHeadlessHostWindow() {
  const id = nextWindowId++;
  const webContents = new EventEmitter();
  webContents.id = id;
  webContents.getType = () => "window";
  webContents.getURL = () => "netcatty-web://app/";
  webContents.isDestroyed = () => false;
  webContents.destroy = () => {};
  webContents.send = () => {};
  webContents.postMessage = () => {};
  webContents.setWindowOpenHandler = () => {};
  webContents.getZoomFactor = () => 1;
  webContents.setZoomFactor = () => {};
  webContents.executeJavaScript = () => Promise.resolve();
  webContents.reload = () => {};
  webContents.reloadIgnoringCache = () => {};
  webContents.openDevTools = () => {};
  webContents.closeDevTools = () => {};
  webContents.focus = () => {};
  webContents.getOwnerBrowserWindow = () => win;
  webContents.senderFrame = { url: "netcatty-web://app/", origin: "netcatty-web://app" };

  const win = new EventEmitter();
  win.id = id;
  win.webContents = webContents;
  win.__netcattyHeadlessHost = true;
  win._title = "Netcatty";
  win.setTitle = (title) => { win._title = title; };
  win.getTitle = () => win._title;
  win.isDestroyed = () => false;
  win.isFocused = () => false;
  win.isMinimized = () => false;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isVisible = () => true;
  win.getBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
  win.getContentBounds = win.getBounds;
  win.getNormalBounds = win.getBounds;
  win.setBounds = () => {};
  win.setPosition = () => {};
  win.setSize = () => {};
  win.center = () => {};
  win.show = () => {};
  win.showInactive = () => {};
  win.hide = () => {};
  win.focus = () => {};
  win.blur = () => {};
  win.close = () => { win.emit("closed"); };
  win.destroy = win.close;
  win.loadURL = () => Promise.resolve();
  win.loadFile = () => Promise.resolve();
  win.setBackgroundColor = () => {};
  win.setMenuBarVisibility = () => {};
  win.removeMenu = () => {};
  win.setIcon = () => {};
  win.getNativeWindowHandle = () => Buffer.alloc(0);
  win.autoHideMenuBar = true;
  win.webContents.setWindowOpenHandler = () => {};
  return win;
}

module.exports = { createHeadlessHostWindow };
