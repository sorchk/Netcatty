"use strict";

const IPC_METHODS = [
  "handle",
  "on",
  "once",
  "removeHandler",
  "removeListener",
  "off",
  "removeAllListeners",
];

function installIpcRegistry(ipcMain) {
  const handlers = new Map();
  const listeners = new Map();

  const savedDescriptors = new Map();
  for (const name of IPC_METHODS) {
    savedDescriptors.set(name, Object.getOwnPropertyDescriptor(ipcMain, name));
  }

  const original = {};
  for (const name of IPC_METHODS) {
    original[name] = ipcMain[name];
  }

  function defineMethod(name, value) {
    Object.defineProperty(ipcMain, name, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  function addEntry(channel, entry) {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(entry);
  }

  function getEntry(channel, fn) {
    const set = listeners.get(channel);
    if (!set) return undefined;
    for (const entry of set) {
      if (entry.fn === fn || entry.wrapper === fn) return entry;
    }
    return undefined;
  }

  function removeEntry(channel, entry) {
    const set = listeners.get(channel);
    if (!set) return;
    set.delete(entry);
    if (set.size === 0) listeners.delete(channel);
  }

  defineMethod("handle", function handle(channel, fn) {
    original.handle.call(ipcMain, channel, fn);
    handlers.set(channel, fn);
  });

  defineMethod("on", function on(channel, fn) {
    const entry = { fn, wrapper: null, once: false };
    original.on.call(ipcMain, channel, fn);
    addEntry(channel, entry);
  });

  defineMethod("once", function once(channel, fn) {
    const entry = { fn, wrapper: null, once: true };
    const wrapper = (...args) => {
      removeEntry(channel, entry);
      return fn(...args);
    };
    entry.wrapper = wrapper;
    original.once.call(ipcMain, channel, wrapper);
    addEntry(channel, entry);
  });

  defineMethod("removeHandler", function removeHandler(channel) {
    handlers.delete(channel);
    original.removeHandler.call(ipcMain, channel);
  });

  function removeListenerLike(originalMethod, channel, fn) {
    const entry = getEntry(channel, fn);
    if (entry) removeEntry(channel, entry);
    originalMethod.call(
      ipcMain,
      channel,
      entry && entry.wrapper ? entry.wrapper : fn,
    );
  }

  defineMethod("removeListener", function removeListener(channel, fn) {
    removeListenerLike(original.removeListener, channel, fn);
  });

  defineMethod("off", function off(channel, fn) {
    removeListenerLike(original.off, channel, fn);
  });

  defineMethod("removeAllListeners", function removeAllListeners(channel) {
    if (arguments.length === 0) {
      listeners.clear();
      original.removeAllListeners.call(ipcMain);
    } else {
      listeners.delete(channel);
      original.removeAllListeners.call(ipcMain, channel);
    }
  });

  function getHandler(channel) {
    return handlers.get(channel);
  }

  function dispatchInvoke(channel, event, args = []) {
    if (!handlers.has(channel)) {
      throw new Error(`No handler registered for '${channel}'`);
    }
    const handler = handlers.get(channel);
    const list = Array.isArray(args) ? args : [args];
    return handler(event, ...list);
  }

  function dispatchSend(channel, event, args = []) {
    const set = listeners.get(channel);
    if (!set) return;
    const entries = Array.from(set);
    const list = Array.isArray(args) ? args : [args];
    for (const entry of entries) {
      try {
        entry.fn(event, ...list);
      } finally {
        if (entry.once) removeEntry(channel, entry);
      }
    }
  }

  function uninstall() {
    for (const name of IPC_METHODS) {
      const descriptor = savedDescriptors.get(name);
      if (descriptor) {
        Object.defineProperty(ipcMain, name, descriptor);
      } else {
        delete ipcMain[name];
      }
    }
  }

  return { getHandler, dispatchInvoke, dispatchSend, uninstall };
}

module.exports = { installIpcRegistry };
