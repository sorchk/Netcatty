const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { WebSocket } = require("ws");
const { createWebServer } = require("./webServer.cjs");
const { installIpcRegistry } = require("./web/ipcRegistry.cjs");
const { encodeValue, decodeValue } = require("./web/protocol.cjs");

const TOKEN = "test-token";

class FakePort {
  constructor() {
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

function createFakeIpcMain() {
  return {
    handle() {},
    on() {},
    once() {},
    removeHandler() {},
    removeListener() {},
    off() {},
    removeAllListeners() {},
  };
}

function createFrameQueue() {
  const frames = [];
  const waiters = [];

  function dispatch() {
    for (let i = 0; i < waiters.length; i += 1) {
      const waiter = waiters[i];
      const index = frames.findIndex((frame) => waiter.predicate(frame));
      if (index === -1) continue;
      const [frame] = frames.splice(index, 1);
      waiters.splice(i, 1);
      i -= 1;
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  }

  return {
    push(frame) {
      frames.push(frame);
      dispatch();
    },
    next(predicate = () => true, timeoutMs = 2000) {
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          reject(
            new Error(`Timed out waiting for frame; pending=${JSON.stringify(frames)}`),
          );
        }, timeoutMs);
        waiters.push(waiter);
        dispatch();
      });
    },
    pending() {
      return frames.slice();
    },
  };
}

function waitFor(predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = async () => {
      let result = false;
      try {
        result = await predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (result) {
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error("Timed out waiting for condition"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

async function setup(t, overrides = {}) {
  const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), "netcatty-webserver-"));
  await fs.writeFile(path.join(staticDir, "web.html"), "<!doctype html><title>web shell</title>");
  await fs.mkdir(path.join(staticDir, "assets"));
  await fs.writeFile(path.join(staticDir, "assets", "app.js"), "console.log('app');");

  const ipcMain = createFakeIpcMain();
  const registry = installIpcRegistry(ipcMain);
  const created = [];
  const destroyed = [];
  const logs = [];

  const server = createWebServer({
    host: "127.0.0.1",
    port: 0,
    staticDir,
    token: TOKEN,
    registry,
    logger: {
      error: (...args) => logs.push(["error", ...args]),
      warn: (...args) => logs.push(["warn", ...args]),
      log: (...args) => logs.push(["log", ...args]),
    },
    onClientCreated: (vc) => created.push(vc),
    onClientDestroyed: (vc) => destroyed.push(vc),
    ...overrides,
  });
  const info = await server.start();

  t.after(async () => {
    await server.stop();
    registry.uninstall();
    await fs.rm(staticDir, { recursive: true, force: true });
  });

  return {
    server,
    info,
    port: info.port,
    base: `http://127.0.0.1:${info.port}`,
    ipcMain,
    registry,
    created,
    destroyed,
    logs,
  };
}

async function login(baseUrl, token = TOKEN, headers = {}) {
  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ token }).toString(),
    redirect: "manual",
  });
  const text = await response.text();
  const setCookie = response.headers.get("set-cookie");
  return {
    response,
    setCookie,
    cookie: setCookie ? setCookie.split(";")[0] : "",
    text,
  };
}

function openClient(port, { cookie, origin, requestPath = "/ws" } = {}) {
  const queue = createFrameQueue();
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const options = { headers };
  if (origin !== undefined) options.origin = origin;
  const ws = new WebSocket(`ws://127.0.0.1:${port}${requestPath}`, options);
  ws.on("message", (data) => {
    queue.push(JSON.parse(data.toString("utf8")));
  });
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve({ ws, queue }));
    ws.once("error", reject);
    ws.once("unexpected-response", (req, res) => {
      res.resume();
      reject(new Error(`Unexpected response ${res.statusCode}`));
    });
  });
}

function expectUpgradeRejected(port, { cookie, origin, requestPath = "/ws" } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    const options = { headers };
    if (origin !== undefined) options.origin = origin;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${requestPath}`, options);
    let settled = false;
    ws.on("unexpected-response", (req, res) => {
      const status = res.statusCode;
      res.resume();
      settled = true;
      resolve(status);
    });
    ws.on("open", () => {
      ws.close();
      if (!settled) reject(new Error("Expected the upgrade to be rejected"));
    });
    ws.on("error", (error) => {
      if (!settled) reject(error);
    });
  });
}

test("GET /login renders a token form and static assets are served", async (t) => {
  const { base } = await setup(t);

  const loginResponse = await fetch(`${base}/login`);
  assert.equal(loginResponse.status, 200);
  assert.match(loginResponse.headers.get("content-type"), /^text\/html/);
  const html = await loginResponse.text();
  assert.match(html, /<form[^>]*method="POST"[^>]*action="\/login"/i);
  assert.match(html, /name="token"/);
  assert.match(html, /type="password"/);

  const { cookie } = await login(base);
  const rootResponse = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(rootResponse.status, 200);
  assert.equal(await rootResponse.text(), "<!doctype html><title>web shell</title>");

  const assetResponse = await fetch(`${base}/assets/app.js`, {
    headers: { Cookie: cookie },
  });
  assert.equal(assetResponse.status, 200);
  assert.match(assetResponse.headers.get("content-type"), /^text\/javascript/);
});

test("GET /login supports light and dark themes and follows the system by default", async (t) => {
  const { base } = await setup(t);

  const response = await fetch(`${base}/login`);
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /<meta name="color-scheme" content="light dark">/i);
  assert.match(html, /color-scheme:\s*light/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /:root\[data-theme="dark"\]/);
  assert.match(html, /:root:not\(\[data-theme="light"\]\)/);
  assert.match(html, /localStorage\.getItem\(THEME_KEY\)/);
  assert.match(html, /netcatty_theme_v1/);
});

test("static routes require a session and redirect to /login", async (t) => {
  const { base } = await setup(t);

  for (const requestPath of ["/", "/assets/app.js"]) {
    const response = await fetch(`${base}${requestPath}`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/login");
  }

  const { cookie } = await login(base);
  const rootResponse = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(rootResponse.status, 200);
  assert.equal(await rootResponse.text(), "<!doctype html><title>web shell</title>");

  const assetResponse = await fetch(`${base}/assets/app.js`, {
    headers: { Cookie: cookie },
  });
  assert.equal(assetResponse.status, 200);
});

test("POST /login rejects a wrong token with 401 and re-renders the form", async (t) => {
  const { base } = await setup(t);

  const { response, setCookie, text } = await login(base, "wrong-token");

  assert.equal(response.status, 401);
  assert.equal(setCookie, null);
  assert.match(text, /name="token"/);
});

test("POST /login creates a session cookie and redirects to /", async (t) => {
  const { base } = await setup(t);

  const { response, setCookie } = await login(base);

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/");
  assert.match(
    setCookie,
    /^netcatty_web_session=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/$/,
  );
});

test("POST /login marks the session cookie Secure behind an HTTPS proxy", async (t) => {
  const { base } = await setup(t);

  const { response, setCookie } = await login(base, TOKEN, {
    "X-Forwarded-Proto": "https",
  });

  assert.equal(response.status, 302);
  assert.match(
    setCookie,
    /^netcatty_web_session=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\/; Secure$/,
  );
});

test("failed logins are rate limited and successful logins clear failures", async (t) => {
  const { base } = await setup(t);

  for (let i = 0; i < 9; i += 1) {
    const { response } = await login(base, "wrong-token");
    assert.equal(response.status, 401);
  }

  const success = await login(base);
  assert.equal(success.response.status, 302);

  for (let i = 0; i < 9; i += 1) {
    const { response } = await login(base, "wrong-token");
    assert.equal(response.status, 401);
  }

  const tenth = await login(base, "wrong-token");
  assert.equal(tenth.response.status, 401);

  const limited = await login(base, "wrong-token");
  assert.equal(limited.response.status, 403);

  const validButLimited = await login(base);
  assert.equal(validButLimited.response.status, 403);
});

test("WebSocket upgrade without a session cookie is rejected with 401", async (t) => {
  const { port } = await setup(t);

  assert.equal(await expectUpgradeRejected(port), 401);
  assert.equal(
    await expectUpgradeRejected(port, { cookie: "netcatty_web_session=not-a-session" }),
    401,
  );
});

test("WebSocket upgrade rejects a mismatched Origin with 403 and accepts a matching one", async (t) => {
  const { base, port } = await setup(t);
  const { cookie } = await login(base);

  assert.equal(
    await expectUpgradeRejected(port, { cookie, origin: "http://evil.example" }),
    403,
  );

  const { ws } = await openClient(port, {
    cookie,
    origin: `http://127.0.0.1:${port}`,
  });
  assert.equal(ws.readyState, WebSocket.OPEN);
  ws.close();
});

test("WebSocket upgrade for a path other than /ws is destroyed", async (t) => {
  const { base, port } = await setup(t);
  const { cookie } = await login(base);

  await assert.rejects(openClient(port, { cookie, requestPath: "/not-ws" }));
});

test("rpc frame invokes a registered handler and replies with the encoded result", async (t) => {
  const { base, port, server, ipcMain } = await setup(t);

  ipcMain.handle("test:sum", (event, a, b) => ({
    sum: a + b,
    bytes: new Uint8Array([1, 2, 3]),
    senderId: event.sender.id,
    senderUrl: event.sender.getURL(),
    senderOrigin: event.senderFrame.origin,
    replyMessage: (() => {
      try {
        event.reply();
        return null;
      } catch (error) {
        return error.message;
      }
    })(),
  }));

  const { cookie } = await login(base);
  const { ws, queue } = await openClient(port, { cookie });

  ws.send(
    JSON.stringify({
      type: "rpc",
      id: 7,
      channel: "test:sum",
      args: encodeValue([2, 3]),
    }),
  );

  const reply = await queue.next((frame) => frame.type === "rpc-reply" && frame.id === 7);
  assert.equal(reply.ok, true);
  const result = decodeValue(reply.result);
  assert.equal(result.sum, 5);
  assert.deepEqual(result.bytes, new Uint8Array([1, 2, 3]));
  assert.equal(result.senderId, server.getClients()[0].id);
  assert.equal(result.senderOrigin, `http://127.0.0.1:${port}`);
  assert.equal(result.senderUrl, `http://127.0.0.1:${port}/`);
  assert.equal(result.replyMessage, "event.reply is not supported in web mode");

  ws.close();
});

test("rpc frame returns an error reply when the handler throws or is missing", async (t) => {
  const { base, port, ipcMain } = await setup(t);

  ipcMain.handle("test:throw", () => {
    throw new TypeError("boom");
  });
  ipcMain.handle("test:reject", async () => {
    const error = new Error("async failure");
    error.name = "CustomError";
    throw error;
  });

  const { cookie } = await login(base);
  const { ws, queue } = await openClient(port, { cookie });

  ws.send(
    JSON.stringify({
      type: "rpc",
      id: 1,
      channel: "test:throw",
      args: encodeValue([]),
    }),
  );
  const thrown = await queue.next((frame) => frame.type === "rpc-reply" && frame.id === 1);
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error.name, "TypeError");
  assert.equal(thrown.error.message, "boom");
  assert.equal(typeof thrown.error.stack, "string");

  ws.send(
    JSON.stringify({
      type: "rpc",
      id: 2,
      channel: "test:reject",
      args: encodeValue([]),
    }),
  );
  const rejected = await queue.next((frame) => frame.type === "rpc-reply" && frame.id === 2);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.name, "CustomError");
  assert.equal(rejected.error.message, "async failure");
  assert.equal(typeof rejected.error.stack, "string");

  ws.send(
    JSON.stringify({
      type: "rpc",
      id: 3,
      channel: "test:missing",
      args: encodeValue([]),
    }),
  );
  const missing = await queue.next((frame) => frame.type === "rpc-reply" && frame.id === 3);
  assert.equal(missing.ok, false);
  assert.match(missing.error.message, /No handler registered for 'test:missing'/);

  ws.close();
});

test("send frame dispatches to registered listeners with a made event", async (t) => {
  const { base, port, server, ipcMain } = await setup(t);
  const received = [];
  ipcMain.on("test:send", (event, ...args) => {
    received.push({ senderId: event.sender.id, args });
  });

  const { cookie } = await login(base);
  const { ws } = await openClient(port, { cookie });

  ws.send(
    JSON.stringify({
      type: "send",
      channel: "test:send",
      args: encodeValue([{ hello: "world" }, new Uint8Array([9])]),
    }),
  );

  await waitFor(() => received.length === 1);
  assert.equal(received[0].senderId, server.getClients()[0].id);
  assert.deepEqual(received[0].args, [{ hello: "world" }, new Uint8Array([9])]);
  assert.equal(received.length, 1);

  ws.close();
});

test("broadcast delivers an event to every connected client", async (t) => {
  const { base, port, server } = await setup(t);
  const { cookie } = await login(base);
  const first = await openClient(port, { cookie });
  const second = await openClient(port, { cookie });
  await waitFor(() => server.getClients().length === 2);

  server.broadcast("netcatty:event", [{ count: 1 }, new Uint8Array([4, 5])]);

  for (const client of [first, second]) {
    const frame = await client.queue.next(
      (item) => item.type === "event" && item.channel === "netcatty:event",
    );
    assert.deepEqual(decodeValue(frame.args), [{ count: 1 }, new Uint8Array([4, 5])]);
  }

  first.ws.close();
  second.ws.close();
});

test("port-open, port-message and port-close are relayed in both directions", async (t) => {
  const { base, port, server } = await setup(t);
  const { cookie } = await login(base);
  const { ws, queue } = await openClient(port, { cookie });
  await waitFor(() => server.getClients().length === 1);
  const vc = server.getClients()[0];
  const port1 = new FakePort();

  vc.postMessage(
    "terminal:output",
    { initial: new Uint8Array([7, 8]) },
    [port1],
  );

  const open = await queue.next((frame) => frame.type === "port-open");
  assert.equal(open.channel, "terminal:output");
  assert.equal(typeof open.portId, "string");
  assert.deepEqual(decodeValue(open.message), { initial: new Uint8Array([7, 8]) });
  assert.equal(port1.started, true);

  ws.send(
    JSON.stringify({
      type: "port-message",
      portId: open.portId,
      data: encodeValue({ input: "ls" }),
    }),
  );
  await waitFor(() => port1.messages.length === 1);
  assert.deepEqual(port1.messages[0], { input: "ls" });

  port1.emit("message", { data: { output: "file.txt" } });
  const relayed = await queue.next(
    (frame) => frame.type === "port-message" && frame.portId === open.portId,
  );
  assert.deepEqual(decodeValue(relayed.data), { output: "file.txt" });

  ws.send(
    JSON.stringify({
      type: "port-close",
      portId: open.portId,
    }),
  );
  await waitFor(() => port1.closed);
  assert.equal(port1.closed, true);

  ws.close();
});

test("closing the socket destroys the virtual client and runs lifecycle callbacks", async (t) => {
  const { base, port, server, created, destroyed } = await setup(t);
  const { cookie } = await login(base);
  const { ws } = await openClient(port, { cookie });
  await waitFor(() => server.getClients().length === 1);
  const vc = server.getClients()[0];
  let destroyedEvents = 0;
  vc.on("destroyed", () => {
    destroyedEvents += 1;
  });

  assert.equal(created.length, 1);
  assert.equal(created[0], vc);

  ws.close();

  await waitFor(() => destroyed.length === 1);
  assert.equal(destroyed[0], vc);
  assert.equal(destroyedEvents, 1);
  assert.equal(vc.isDestroyed(), true);
  assert.equal(server.getClients().length, 0);

  assert.doesNotThrow(() => server.broadcast("netcatty:event", [1]));
});

test("destroying a client with open ports while the socket is closing does not throw", async (t) => {
  const { base, port, server, destroyed, logs } = await setup(t);
  const { cookie } = await login(base);
  const { queue } = await openClient(port, { cookie });
  await waitFor(() => server.getClients().length === 1);
  const vc = server.getClients()[0];
  const port1 = new FakePort();

  vc.postMessage("terminal:output", "hello", [port1]);
  await queue.next((frame) => frame.type === "port-open");

  await server.stop();

  assert.equal(port1.closed, true);
  assert.equal(destroyed.length, 1);
  assert.equal(destroyed[0], vc);
  assert.equal(server.getClients().length, 0);
  assert.deepEqual(logs.filter((entry) => entry[0] === "error"), []);
});

test("a clientId keeps the virtual client alive during the reconnect grace period", async (t) => {
  const { base, port, server, destroyed } = await setup(t, {
    reconnectGraceMs: 100,
  });
  const { cookie } = await login(base);
  const { ws } = await openClient(port, {
    cookie,
    requestPath: "/ws?clientId=resumable-client-1",
  });
  await waitFor(() => server.getClients().length === 1);
  const vc = server.getClients()[0];

  ws.close();
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(server.getClients().length, 1);
  assert.equal(destroyed.length, 0);
  assert.equal(vc.isDestroyed(), false);

  await waitFor(() => destroyed.length === 1);
  assert.equal(destroyed[0], vc);
  assert.equal(vc.isDestroyed(), true);
  assert.equal(server.getClients().length, 0);
});

test("reconnecting with the same clientId resumes the same client and flushes queued events", async (t) => {
  const { base, port, server, created, destroyed } = await setup(t, {
    reconnectGraceMs: 200,
  });
  const { cookie } = await login(base);
  const first = await openClient(port, {
    cookie,
    requestPath: "/ws?clientId=resumable-client-2",
  });
  await waitFor(() => server.getClients().length === 1);
  const vc = server.getClients()[0];
  const vcId = vc.id;

  first.ws.close();
  await new Promise((resolve) => setTimeout(resolve, 30));
  server.broadcast("netcatty:event", ["queued-during-gap"]);

  const second = await openClient(port, {
    cookie,
    requestPath: "/ws?clientId=resumable-client-2",
  });
  const frame = await second.queue.next((candidate) => candidate.type === "event");

  assert.equal(frame.channel, "netcatty:event");
  assert.deepEqual(decodeValue(frame.args), ["queued-during-gap"]);
  assert.equal(created.length, 1);
  assert.equal(destroyed.length, 0);
  assert.equal(server.getClients().length, 1);
  assert.equal(server.getClients()[0], vc);
  assert.equal(server.getClients()[0].id, vcId);

  second.ws.close();
});

test("reconnecting with the same clientId from another login session is rejected", async (t) => {
  const { base, port, server } = await setup(t, { reconnectGraceMs: 200 });
  const { cookie: firstCookie } = await login(base);
  const { cookie: secondCookie } = await login(base);
  const { ws } = await openClient(port, {
    cookie: firstCookie,
    requestPath: "/ws?clientId=resumable-client-3",
  });
  await waitFor(() => server.getClients().length === 1);

  ws.close();
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(
    await expectUpgradeRejected(port, {
      cookie: secondCookie,
      requestPath: "/ws?clientId=resumable-client-3",
    }),
    403,
  );
});

test("start resolves host, port and url and stop closes the server", async (t) => {
  const { server, info, port } = await setup(t);

  assert.equal(info.host, "127.0.0.1");
  assert.equal(info.port, port);
  assert.equal(info.url, `http://127.0.0.1:${port}`);

  await server.stop();
  await server.stop();
  assert.equal(server.getClients().length, 0);

  await assert.rejects(fetch(`http://127.0.0.1:${port}/login`));
});
