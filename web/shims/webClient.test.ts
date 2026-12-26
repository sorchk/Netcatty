/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createWebClient,
  type WebSocketLike,
} from "./webClient.ts";
import { encodeValue } from "../../electron/web/protocol.cjs";

type Listener = (event: any) => void;

class FakeSocket implements WebSocketLike {
  sent: any[] = [];
  listeners = new Map<string, Set<Listener>>();
  closed = false;

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.closed = true;
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  emit(type: string, event: any = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of Array.from(set)) {
      listener(event);
    }
  }

  open(): void {
    this.emit("open", {});
  }

  receive(frame: unknown): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }
}

test("invoke sends an encoded rpc frame and resolves the decoded reply", async () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  const pending = client.invoke("test:echo", { hello: "world" }, new Uint8Array([1, 2]));
  assert.equal(socket.sent.length, 1);
  assert.deepEqual(socket.sent[0], {
    type: "rpc",
    id: 1,
    channel: "test:echo",
    args: encodeValue([{ hello: "world" }, new Uint8Array([1, 2])]),
  });

  socket.receive({
    type: "rpc-reply",
    id: 1,
    ok: true,
    result: encodeValue({ ok: true, bytes: new Uint8Array([3, 4]) }),
  });

  assert.deepEqual(await pending, { ok: true, bytes: new Uint8Array([3, 4]) });
});

test("invoke restores errors from failed replies", async () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  const pending = client.invoke("test:fail");
  assert.equal(socket.sent[0].id, 1);

  socket.receive({
    type: "rpc-reply",
    id: 1,
    ok: false,
    error: { name: "TypeError", message: "boom", stack: "TypeError: boom\n    at test" },
  });

  await assert.rejects(pending, (error: Error) => {
    assert.equal(error.name, "TypeError");
    assert.equal(error.message, "boom");
    assert.equal(error.stack, "TypeError: boom\n    at test");
    return true;
  });
});

test("invoke queues frames until the socket opens", async () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);

  const pending = client.invoke("test:queued", 42);
  assert.equal(socket.sent.length, 0);

  socket.open();
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].channel, "test:queued");
  assert.deepEqual(socket.sent[0].args, encodeValue([42]));

  socket.receive({
    type: "rpc-reply",
    id: socket.sent[0].id,
    ok: true,
    result: "done",
  });
  assert.equal(await pending, "done");
});

test("send and postMessage emit send frames with encoded args", () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  client.send("test:send", { value: new Uint8Array([9]) });
  client.postMessage("test:portless", { kind: "ping" });

  assert.deepEqual(socket.sent, [
    {
      type: "send",
      channel: "test:send",
      args: encodeValue([{ value: new Uint8Array([9]) }]),
    },
    {
      type: "send",
      channel: "test:portless",
      args: encodeValue([{ kind: "ping" }]),
    },
  ]);
});

test("on receives decoded event args and can be removed", () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  const calls: any[] = [];
  const unsubscribe = client.on("test:event", (event, ...args) => {
    calls.push({ event, args });
  });

  socket.receive({
    type: "event",
    channel: "test:event",
    args: encodeValue([{ count: 1 }, new Uint8Array([5, 6]), undefined]),
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].event, { sender: { id: "web" } });
  assert.deepEqual(calls[0].args, [{ count: 1 }, new Uint8Array([5, 6]), undefined]);

  unsubscribe();
  socket.receive({
    type: "event",
    channel: "test:event",
    args: encodeValue(["ignored"]),
  });
  assert.equal(calls.length, 1);
});

test("once fires a single time and removeListener removes handlers", () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  let onceCalls = 0;
  client.once("test:once", () => {
    onceCalls += 1;
  });

  socket.receive({ type: "event", channel: "test:once", args: encodeValue(["a"]) });
  socket.receive({ type: "event", channel: "test:once", args: encodeValue(["b"]) });
  assert.equal(onceCalls, 1);

  let removedCalls = 0;
  const handler = () => {
    removedCalls += 1;
  };
  client.on("test:remove", handler);
  client.removeListener("test:remove", handler);
  socket.receive({ type: "event", channel: "test:remove", args: encodeValue([]) });
  assert.equal(removedCalls, 0);
});

test("port-open, port-message and port-close relay both directions", () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  const opens: Array<{ event: any; message: unknown }> = [];
  client.on("terminal:output", (event, message) => {
    opens.push({ event, message });
  });

  socket.receive({
    type: "port-open",
    portId: "p1",
    channel: "terminal:output",
    message: encodeValue({ sessionId: "s1", initial: new Uint8Array([7, 8]) }),
  });

  assert.equal(opens.length, 1);
  assert.deepEqual(opens[0].message, {
    sessionId: "s1",
    initial: new Uint8Array([7, 8]),
  });
  assert.equal(opens[0].event.sender.id, "web");
  const port = opens[0].event.ports[0];
  assert.ok(port);

  port.postMessage({ input: "ls" });
  assert.deepEqual(socket.sent[socket.sent.length - 1], {
    type: "port-message",
    portId: "p1",
    data: encodeValue({ input: "ls" }),
  });

  const received: any[] = [];
  port.onmessage = (event: any) => {
    received.push(event.data);
  };
  socket.receive({
    type: "port-message",
    portId: "p1",
    data: encodeValue({ output: "file.txt", bytes: new Uint8Array([1, 2]) }),
  });
  assert.deepEqual(received, [{ output: "file.txt", bytes: new Uint8Array([1, 2]) }]);

  port.close();
  assert.deepEqual(socket.sent[socket.sent.length - 1], {
    type: "port-close",
    portId: "p1",
  });

  socket.receive({ type: "port-close", portId: "p1" });
  socket.receive({
    type: "port-message",
    portId: "p1",
    data: encodeValue({ output: "late" }),
  });
  assert.equal(received.length, 1);
});

test("closing the socket rejects pending invokes", async () => {
  const socket = new FakeSocket();
  const client = createWebClient(socket);
  socket.open();

  const pending = client.invoke("test:never");
  socket.emit("close", {});

  await assert.rejects(pending, (error: Error) => {
    assert.equal(error.message, "Netcatty web connection closed");
    return true;
  });

  await assert.rejects(client.invoke("test:after-close"), (error: Error) => {
    assert.equal(error.message, "Netcatty web connection closed");
    return true;
  });
});

test("reconnect creates a new socket and keeps pending invokes and queued frames", async () => {
  const first = new FakeSocket();
  const sockets: FakeSocket[] = [];
  const client = createWebClient(first, {
    reconnect: true,
    createSocket: () => {
      const next = new FakeSocket();
      sockets.push(next);
      return next;
    },
    reconnectDelayMs: 1,
    maxReconnectDelayMs: 5,
    reconnectGraceMs: 1000,
  });
  first.open();

  const pending = client.invoke("test:keep");
  assert.equal(first.sent.length, 1);

  first.emit("close", {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sockets.length, 1);
  const second = sockets[0];

  const queued = client.invoke("test:queued");
  assert.equal(second.sent.length, 0);
  second.open();
  assert.equal(second.sent.length, 1);
  assert.equal(second.sent[0].channel, "test:queued");

  second.receive({ type: "rpc-reply", id: 1, ok: true, result: "kept" });
  second.receive({ type: "rpc-reply", id: 2, ok: true, result: "queued" });
  assert.equal(await pending, "kept");
  assert.equal(await queued, "queued");
  client.close();
});

test("reconnect gives up after the grace window and rejects pending invokes", async () => {
  const first = new FakeSocket();
  const sockets: FakeSocket[] = [];
  const client = createWebClient(first, {
    reconnect: true,
    createSocket: () => {
      const next = new FakeSocket();
      sockets.push(next);
      return next;
    },
    reconnectDelayMs: 2,
    maxReconnectDelayMs: 5,
    reconnectGraceMs: 30,
  });
  first.open();

  const pending = client.invoke("test:never");
  first.emit("close", {});

  await assert.rejects(pending, (error: Error) => {
    assert.equal(error.message, "Netcatty web connection closed");
    return true;
  });
  assert.ok(sockets.length >= 1);
  await assert.rejects(client.invoke("test:after-window"), (error: Error) => {
    assert.equal(error.message, "Netcatty web connection closed");
    return true;
  });
});
