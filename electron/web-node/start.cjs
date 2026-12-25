"use strict";

/**
 * Entry point for the Node-only web runtime. Run with the system/runtime Node
 * binary (no Electron binary or Chromium required):
 *
 *   NETCATTY_WEB=1 node electron/web-node/start.cjs
 */

const path = require("node:path");
const Module = require("node:module");

process.env.NETCATTY_WEB = "1";
process.env.NETCATTY_NODE_WEB = "1";
process.env.NETCATTY_APP_PATH = process.env.NETCATTY_APP_PATH || path.resolve(__dirname, "..", "..");

const electronCompat = require("./electronCompat.cjs");
const originalLoad = Module._load;
Module._load = function loadWithElectronCompat(request, parent, isMain) {
  if (request === "electron" || request === "node:electron") {
    return electronCompat;
  }
  return originalLoad.call(this, request, parent, isMain);
};

require("../main.cjs");
