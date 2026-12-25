"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

test("terminalBridge can load when the node-pty native addon is unavailable", () => {
  let nodePtyRequireCount = 0;
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request) {
    if (request === "node-pty") {
      nodePtyRequireCount += 1;
      throw new Error(
        "Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-arm64: " +
          "Error: Cannot find module './prebuilds/linux-arm64//pty.node'",
      );
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    assert.doesNotThrow(() => require("./terminalBridge.cjs"));
    assert.equal(nodePtyRequireCount, 1);
  } finally {
    Module._load = originalLoad;
  }
});
