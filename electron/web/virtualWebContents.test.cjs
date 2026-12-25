const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  VirtualWebContents,
  createVirtualWebContents,
} = require("./virtualWebContents.cjs");

class FakePort {
  constructor(label = "port") {
    this.label = label;
    this.handlers = new Map();
    this.messages = [];
    this.closed = false;
    this.started = false;
  }

  on(event, handler) {
    this.handlers.set(event, handler);
    return this;
  }

  start() {
    this.started = true;
  }

  postMessage(data) {
    this.messages.push(data);
  }

  close() {
    this.closed = true;
  }

  emit(event, payload) {
    const handler = this.handlers.get(event);
    if (handler) handler(payload);
  }
}

function setup(overrides = {}) {
  const events = [];
  const opened = [];
  const closed = [];
  const vc = createVirtualWebContents({
    id: 1_000_001,
    url: "http://127.0.0.1:8787/",
    origin: "http://127.0.0.1:8787",
    sendEvent: (channel, args) => events.push({ channel, args }),
    openPort: (info) => opened.push(info),
    closePort: (portId) => closed.push(portId),
    ...overrides,
  });
  return { vc, events, opened, closed };
}

test("send forwards the channel and argument array to sendEvent", () => {
  const { vc, events } = setup();

  vc.send("netcatty:event", { value: 1 }, "second");

  assert.deepEqual(events, [
    { channel: "netcatty:event", args: [{ value: 1 }, "second"] },
  ]);
});

test("exposes id, url and senderFrame from the constructor options", () => {
  const { vc } = setup();

  assert.equal(vc.id, 1_000_001);
  assert.equal(vc.getURL(), "http://127.0.0.1:8787/");
  assert.deepEqual(vc.senderFrame, {
    url: "http://127.0.0.1:8787/",
    origin: "http://127.0.0.1:8787",
  });
  assert.equal(vc.mainFrame, vc.senderFrame);
  assert.equal(vc.__netcattyWebClient, true);
  assert.equal(vc.isDestroyed(), false);
});

test("postMessage registers transferable ports and opens virtual browser ports", () => {
  const { vc, opened } = setup();
  const port1 = new FakePort("port2");
  const port2 = new FakePort("port2");
  const message = { sessionId: "s-1", bytes: Buffer.from([1, 2]) };

  vc.postMessage("netcatty:terminal-output-port", message, [
    port1,
    { on() {} },
    port2,
  ]);

  assert.equal(opened.length, 2);
  assert.deepEqual(opened[0], {
    portId: "p1",
    channel: "netcatty:terminal-output-port",
    message: {
      sessionId: "s-1",
      bytes: { __ncBytes: "AQI=" },
    },
  });
  assert.deepEqual(opened[1], {
    portId: "p2",
    channel: "netcatty:terminal-output-port",
    message: {
      sessionId: "s-1",
      bytes: { __ncBytes: "AQI=" },
    },
  });
  assert.equal(port1.started, true);
  assert.equal(port2.started, true);
  assert.equal(typeof port1.handlers.get("message"), "function");

  const port3 = new FakePort("port2");
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-2" }, [
    port3,
  ]);
  assert.equal(opened[2].portId, "p3");
});

test("main-process port messages reach the client as port-message events", () => {
  const { vc, events } = setup();
  const port = new FakePort("port2");
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-1" }, [port]);

  port.emit("message", {
    data: { sessionId: "s-1", data: Buffer.from("hi") },
  });

  assert.deepEqual(events, [
    {
      channel: "port-message",
      args: {
        portId: "p1",
        data: {
          sessionId: "s-1",
          data: { __ncBytes: Buffer.from("hi").toString("base64") },
        },
      },
    },
  ]);
});

test("deliverPortMessage posts data to the matching port and ignores unknown ids", () => {
  const { vc } = setup();
  const port = new FakePort("port2");
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-1" }, [port]);

  vc.deliverPortMessage("p1", { kind: "input", data: "ls\n" });
  vc.deliverPortMessage("missing", { kind: "input", data: "ignored" });

  assert.deepEqual(port.messages, [{ kind: "input", data: "ls\n" }]);
});

test("closePort closes and removes a port", () => {
  const { vc } = setup();
  const port = new FakePort("port2");
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-1" }, [port]);

  vc.closePort("p1");
  vc.deliverPortMessage("p1", { ignored: true });
  vc.closePort("p1");

  assert.equal(port.closed, true);
  assert.deepEqual(port.messages, []);
});

test("destroy closes all ports, notifies closePort once per port and emits destroyed once", () => {
  const { vc, events, closed } = setup();
  const port1 = new FakePort("port2");
  const port2 = new FakePort("port2");
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-1" }, [port1]);
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-2" }, [port2]);
  let destroyedEvents = 0;
  vc.on("destroyed", () => {
    destroyedEvents += 1;
  });

  vc.destroy();
  assert.equal(vc.isDestroyed(), true);
  assert.equal(port1.closed, true);
  assert.equal(port2.closed, true);
  assert.deepEqual(closed, ["p1", "p2"]);
  assert.equal(destroyedEvents, 1);

  const later = new FakePort("port2");
  vc.destroy();
  vc.postMessage("netcatty:terminal-output-port", { sessionId: "s-3" }, [later]);
  vc.send("netcatty:event", "ignored");

  assert.equal(port1.closed, true);
  assert.deepEqual(closed, ["p1", "p2"]);
  assert.equal(destroyedEvents, 1);
  assert.equal(later.closed, false);
  assert.deepEqual(events, []);
});

test("createVirtualWebContents returns an EventEmitter subclass instance", () => {
  const { vc } = setup();
  assert.ok(vc instanceof VirtualWebContents);
});
