const assert = require("node:assert/strict");
const { test } = require("node:test");
const { installIpcRegistry } = require("./ipcRegistry.cjs");

function createFakeIpcMain() {
  const calls = {
    handle: [],
    on: [],
    once: [],
    removeHandler: [],
    removeListener: [],
    off: [],
    removeAllListeners: [],
  };
  const ipcMain = {
    handle(channel, fn) {
      calls.handle.push([channel, fn]);
    },
    on(channel, fn) {
      calls.on.push([channel, fn]);
    },
    once(channel, fn) {
      calls.once.push([channel, fn]);
    },
    removeHandler(channel) {
      calls.removeHandler.push(channel);
    },
    removeListener(channel, fn) {
      calls.removeListener.push([channel, fn]);
    },
    off(channel, fn) {
      calls.off.push([channel, fn]);
    },
    removeAllListeners(channel) {
      calls.removeAllListeners.push(channel);
    },
  };
  return { ipcMain, calls };
}

test("handle records the handler and forwards to the original method", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const handler = () => "ok";

  ipcMain.handle("demo:invoke", handler);

  assert.equal(registry.getHandler("demo:invoke"), handler);
  assert.equal(calls.handle.length, 1);
  assert.equal(calls.handle[0][0], "demo:invoke");
  assert.equal(calls.handle[0][1], handler);
  assert.equal(registry.getHandler("missing"), undefined);
});

test("a later handle call overrides the earlier one", () => {
  const { ipcMain } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const first = () => "first";
  const second = () => "second";

  ipcMain.handle("demo:override", first);
  ipcMain.handle("demo:override", second);

  assert.equal(registry.getHandler("demo:override"), second);
  assert.equal(registry.dispatchInvoke("demo:override", {}, []), "second");
});

test("dispatchInvoke passes the event and argument list to the handler", () => {
  const { ipcMain } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  let receivedEvent;
  let receivedArgs;
  ipcMain.handle("demo:args", (event, ...args) => {
    receivedEvent = event;
    receivedArgs = args;
    return args[0] + args[1];
  });

  const event = { sender: "virtual" };
  const result = registry.dispatchInvoke("demo:args", event, [2, 3]);

  assert.equal(result, 5);
  assert.equal(receivedEvent, event);
  assert.deepEqual(receivedArgs, [2, 3]);
});

test("dispatchInvoke supports async handlers and default empty args", async () => {
  const { ipcMain } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  ipcMain.handle("demo:async", async (event, value) => {
    return value * 2;
  });

  assert.equal(await registry.dispatchInvoke("demo:async", {}, [4]), 8);

  ipcMain.handle("demo:noargs", (event, ...args) => args.length);
  assert.equal(registry.dispatchInvoke("demo:noargs", {}), 0);
});

test("dispatchInvoke throws when no handler is registered", () => {
  const { ipcMain } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);

  assert.throws(
    () => registry.dispatchInvoke("demo:missing", {}, []),
    {
      name: "Error",
      message: "No handler registered for 'demo:missing'",
    },
  );
});

test("removeHandler removes the record and calls the original method", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  ipcMain.handle("demo:removed", () => "value");

  ipcMain.removeHandler("demo:removed");

  assert.equal(registry.getHandler("demo:removed"), undefined);
  assert.deepEqual(calls.removeHandler, ["demo:removed"]);
  assert.throws(
    () => registry.dispatchInvoke("demo:removed", {}, []),
    /No handler registered for 'demo:removed'/,
  );
});

test("on records listeners, calls the original method and dispatchSend invokes them in order", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];
  const first = (event, value) => seen.push(["first", event, value]);
  const second = (event, value) => seen.push(["second", event, value]);

  ipcMain.on("demo:send", first);
  ipcMain.on("demo:send", second);

  assert.equal(calls.on.length, 2);
  assert.equal(calls.on[0][0], "demo:send");
  assert.equal(calls.on[0][1], first);

  const event = { sender: "virtual" };
  registry.dispatchSend("demo:send", event, ["payload"]);

  assert.deepEqual(seen, [
    ["first", event, "payload"],
    ["second", event, "payload"],
  ]);
});

test("dispatchSend iterates over a copy and ignores listeners added mid-dispatch", () => {
  const { ipcMain } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const calls = [];
  let added = false;

  const first = () => {
    calls.push("first");
    ipcMain.removeListener("demo:mutate", second);
    if (!added) {
      added = true;
      ipcMain.on("demo:mutate", late);
    }
  };
  const second = () => calls.push("second");
  const late = () => calls.push("late");

  ipcMain.on("demo:mutate", first);
  ipcMain.on("demo:mutate", second);

  registry.dispatchSend("demo:mutate", {}, []);

  assert.deepEqual(calls, ["first", "second"]);
});

test("once listeners fire once across dispatchSend and remove themselves", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];
  const handler = (event, value) => seen.push(value);

  ipcMain.once("demo:once", handler);

  assert.equal(calls.once.length, 1);
  assert.equal(calls.once[0][0], "demo:once");
  assert.equal(typeof calls.once[0][1], "function");

  registry.dispatchSend("demo:once", {}, ["a"]);
  registry.dispatchSend("demo:once", {}, ["b"]);

  assert.deepEqual(seen, ["a"]);
});

test("once wrapper registered with the original method removes the record when emitted", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];
  ipcMain.once("demo:emit", (event, value) => seen.push(value));

  const wrapper = calls.once[0][1];
  wrapper({}, "from-emitting");
  registry.dispatchSend("demo:emit", {}, ["from-dispatch"]);

  assert.deepEqual(seen, ["from-emitting"]);
});

test("removeListener and off remove matching on and once entries and call the original", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];
  const onHandler = (event, value) => seen.push(["on", value]);
  const onceHandler = (event, value) => seen.push(["once", value]);
  const untouched = (event, value) => seen.push(["untouched", value]);

  ipcMain.on("demo:remove", onHandler);
  ipcMain.on("demo:remove", untouched);
  ipcMain.once("demo:remove", onceHandler);

  ipcMain.removeListener("demo:remove", onHandler);
  ipcMain.off("demo:remove", onceHandler);

  assert.equal(calls.removeListener.length, 1);
  assert.equal(calls.removeListener[0][0], "demo:remove");
  assert.equal(calls.removeListener[0][1], onHandler);
  assert.equal(calls.off.length, 1);
  assert.equal(calls.off[0][0], "demo:remove");
  assert.equal(typeof calls.off[0][1], "function");

  registry.dispatchSend("demo:remove", {}, ["value"]);
  assert.deepEqual(seen, [["untouched", "value"]]);
});

test("removeListener with a once handler passes the registered wrapper to the original", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const handler = () => {};

  ipcMain.once("demo:once-remove", handler);
  const wrapper = calls.once[0][1];
  ipcMain.removeListener("demo:once-remove", handler);

  assert.equal(calls.removeListener.length, 1);
  assert.equal(calls.removeListener[0][1], wrapper);
  registry.dispatchSend("demo:once-remove", {}, []);
});

test("removeAllListeners clears the channel and forwards to the original", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];
  const onOther = () => seen.push("other");

  ipcMain.on("demo:clear", () => seen.push("clear"));
  ipcMain.on("demo:other", onOther);

  ipcMain.removeAllListeners("demo:clear");

  assert.deepEqual(calls.removeAllListeners, ["demo:clear"]);
  registry.dispatchSend("demo:clear", {}, []);
  registry.dispatchSend("demo:other", {}, []);
  assert.deepEqual(seen, ["other"]);
});

test("removeAllListeners with no channel clears every channel", () => {
  const { ipcMain, calls } = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const seen = [];

  ipcMain.on("demo:a", () => seen.push("a"));
  ipcMain.on("demo:b", () => seen.push("b"));

  ipcMain.removeAllListeners();

  assert.equal(calls.removeAllListeners.length, 1);
  registry.dispatchSend("demo:a", {}, []);
  registry.dispatchSend("demo:b", {}, []);
  assert.deepEqual(seen, []);
});

test("uninstall restores the original methods", () => {
  const { ipcMain } = createFakeIpcMain();
  const original = {
    handle: ipcMain.handle,
    on: ipcMain.on,
    once: ipcMain.once,
    removeHandler: ipcMain.removeHandler,
    removeListener: ipcMain.removeListener,
    off: ipcMain.off,
    removeAllListeners: ipcMain.removeAllListeners,
  };

  const registry = installIpcRegistry(ipcMain);
  assert.notEqual(ipcMain.handle, original.handle);
  assert.notEqual(ipcMain.on, original.on);
  assert.notEqual(ipcMain.once, original.once);
  assert.notEqual(ipcMain.removeHandler, original.removeHandler);
  assert.notEqual(ipcMain.removeListener, original.removeListener);
  assert.notEqual(ipcMain.off, original.off);
  assert.notEqual(ipcMain.removeAllListeners, original.removeAllListeners);

  registry.uninstall();

  assert.equal(ipcMain.handle, original.handle);
  assert.equal(ipcMain.on, original.on);
  assert.equal(ipcMain.once, original.once);
  assert.equal(ipcMain.removeHandler, original.removeHandler);
  assert.equal(ipcMain.removeListener, original.removeListener);
  assert.equal(ipcMain.off, original.off);
  assert.equal(ipcMain.removeAllListeners, original.removeAllListeners);
});
