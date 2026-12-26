"use strict";

const http = require("node:http");
const { WebSocketServer, WebSocket } = require("ws");
const { createAuth } = require("./web/auth.cjs");
const { createStaticHandler } = require("./web/staticServer.cjs");
const { createVirtualWebContents } = require("./web/virtualWebContents.cjs");
const {
  encodeValue,
  decodeValue,
  isProtocolFrame,
} = require("./web/protocol.cjs");

const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
const MAX_LOGIN_BODY_BYTES = 16 * 1024;
const DEFAULT_RECONNECT_GRACE_MS = 5 * 60 * 1000;
const MAX_RECONNECT_QUEUE_FRAMES = 2048;
const MAX_RECONNECT_QUEUE_BYTES = 4 * 1024 * 1024;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLoginPage({ error } = {}) {
  const message = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Netcatty Web Login</title>
<style>
  :root {
    color-scheme: light;
    --background: 216 33% 96%;
    --foreground: 222 47% 12%;
    --card: 0 0% 100%;
    --border: 220 16% 82%;
    --input: 220 16% 82%;
    --input-background: 0 0% 100%;
    --primary: 208 100% 50%;
    --primary-foreground: 0 0% 100%;
    --error: 0 72% 45%;
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --background: 220 28% 8%;
    --foreground: 210 40% 95%;
    --card: 220 22% 12%;
    --border: 220 22% 18%;
    --input: 220 22% 18%;
    --input-background: 220 28% 8%;
    --primary: 200 100% 61%;
    --primary-foreground: 220 40% 96%;
    --error: 0 90% 71%;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --background: 220 28% 8%;
      --foreground: 210 40% 95%;
      --card: 220 22% 12%;
      --border: 220 22% 18%;
      --input: 220 22% 18%;
      --input-background: 220 28% 8%;
      --primary: 200 100% 61%;
      --primary-foreground: 220 40% 96%;
      --error: 0 90% 71%;
    }
  }
  body { font-family: system-ui, sans-serif; background: hsl(var(--background)); color: hsl(var(--foreground)); display: flex; min-height: 100vh; align-items: center; justify-content: center; margin: 0; }
  form { background: hsl(var(--card)); border: 1px solid hsl(var(--border)); border-radius: 10px; padding: 28px; width: min(360px, 90vw); display: flex; flex-direction: column; gap: 14px; }
  h1 { font-size: 18px; margin: 0; }
  input { padding: 10px 12px; border-radius: 6px; border: 1px solid hsl(var(--input)); background: hsl(var(--input-background)); color: inherit; font-size: 14px; }
  input:focus-visible { outline: 2px solid hsl(var(--primary)); outline-offset: 1px; }
  button { padding: 10px 12px; border: 0; border-radius: 6px; background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); font-size: 14px; cursor: pointer; }
  button:focus-visible { outline: 2px solid hsl(var(--primary)); outline-offset: 2px; }
  .error { color: hsl(var(--error)); font-size: 13px; margin: 0; }
</style>
<script>
  (function () {
    var THEME_KEY = 'netcatty_theme_v1';
    var root = document.documentElement;
    var apply = function () {
      var theme = null;
      try {
        theme = localStorage.getItem(THEME_KEY);
      } catch (e) {
        theme = null;
      }
      if (theme === 'dark' || theme === 'light') {
        root.setAttribute('data-theme', theme);
      } else {
        root.removeAttribute('data-theme');
      }
    };
    apply();
    window.addEventListener('storage', function (event) {
      if (event.key === THEME_KEY) apply();
    });
  })();
</script>
</head>
<body>
<form method="POST" action="/login">
  <h1>Netcatty Web</h1>
  ${message}
  <input type="password" name="token" autocomplete="current-password" placeholder="Access token" required autofocus>
  <button type="submit">Sign in</button>
</form>
</body>
</html>
`;
}

function sendHtml(req, res, statusCode, html, extraHeaders = {}) {
  const body = Buffer.from(html, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

function sendText(res, statusCode, message, extraHeaders = {}) {
  const body = Buffer.from(message, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        settled = true;
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function isSecureRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  const forwarded = req.headers && req.headers["x-forwarded-proto"];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return String(value || "").split(",")[0].trim().toLowerCase() === "https";
}

function decodeArgs(encoded) {
  if (encoded === undefined) return [];
  const decoded = decodeValue(encoded);
  return Array.isArray(decoded) ? decoded : [decoded];
}

function parseClientId(rawUrl) {
  try {
    const url = new URL(rawUrl || "/", "http://localhost");
    const value = url.searchParams.get("clientId");
    return typeof value === "string" && CLIENT_ID_PATTERN.test(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

function normalizeReconnectGraceMs(value) {
  if (value === undefined) return DEFAULT_RECONNECT_GRACE_MS;
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_RECONNECT_GRACE_MS;
  return Math.max(0, Math.floor(number));
}

function makeEvent(vc) {
  return {
    sender: vc,
    senderFrame: vc.senderFrame,
    returnValue: undefined,
    ports: [],
    preventDefault() {},
    reply() {
      throw new Error("event.reply is not supported in web mode");
    },
  };
}

function serializeError(error) {
  if (error !== null && typeof error === "object") {
    return {
      name: typeof error.name === "string" ? error.name : "Error",
      message: typeof error.message === "string" ? error.message : String(error),
      stack: typeof error.stack === "string" ? error.stack : undefined,
    };
  }
  return { name: "Error", message: String(error), stack: undefined };
}

function rejectUpgrade(socket, statusCode, statusText) {
  try {
    socket.end(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        "Connection: close\r\n" +
        "Content-Length: 0\r\n" +
        "\r\n",
    );
  } catch {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  }
}

function formatHostForUrl(hostname) {
  return hostname.includes(":") && !hostname.startsWith("[")
    ? `[${hostname}]`
    : hostname;
}

function createWebServer({
  host = "127.0.0.1",
  port = 8787,
  staticDir,
  token,
  registry,
  sessionTtlMs,
  reconnectGraceMs,
  logger = console,
  onClientCreated,
  onClientDestroyed,
} = {}) {
  const auth = createAuth({ token, ttlMs: sessionTtlMs });
  const handleStatic = createStaticHandler({ staticDir });
  const graceMs = normalizeReconnectGraceMs(reconnectGraceMs);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  const clients = new Set();
  const clientDisposers = new Map();
  const resumableClients = new Map();

  let nextClientId = 1_000_000;
  let boundPort = port;
  let boundInfo = null;
  let startPromise = null;
  let stopPromise = null;
  let heartbeatTimer = null;

  function logError(...args) {
    if (logger && typeof logger.error === "function") {
      logger.error(...args);
    }
  }

  function enqueueFrame(entry, data) {
    entry.pendingFrames.push(data);
    entry.pendingBytes += data.length;
    while (
      entry.pendingFrames.length > MAX_RECONNECT_QUEUE_FRAMES ||
      entry.pendingBytes > MAX_RECONNECT_QUEUE_BYTES
    ) {
      const dropped = entry.pendingFrames.shift();
      if (dropped === undefined) break;
      entry.pendingBytes -= dropped.length;
    }
  }

  function flushEntryQueue(entry) {
    const ws = entry.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    while (entry.pendingFrames.length > 0) {
      const data = entry.pendingFrames[0];
      try {
        ws.send(data);
      } catch (error) {
        logError("[Web] failed to send queued frame:", error);
        return;
      }
      entry.pendingFrames.shift();
      entry.pendingBytes -= data.length;
    }
  }

  function sendEntryFrame(entry, frame) {
    if (!entry || entry.disposed) return;
    const data = JSON.stringify(frame);
    const ws = entry.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(data);
        return;
      } catch (error) {
        logError("[Web] failed to send frame:", error);
      }
    }
    if (entry.resumable) enqueueFrame(entry, data);
  }

  function sendEvent(entry, channel, args) {
    if (channel === "port-message") {
      const info = args && typeof args === "object" ? args : {};
      sendEntryFrame(entry, {
        type: "port-message",
        portId: info.portId,
        data: info.data,
      });
      return;
    }
    sendEntryFrame(entry, {
      type: "event",
      channel,
      args: encodeValue(args),
    });
  }

  function handleMessage(entry, data, isBinary) {
    if (isBinary) return;
    let frame;
    try {
      const text = typeof data === "string" ? data : data.toString("utf8");
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!isProtocolFrame(frame)) return;

    try {
      const vc = entry.vc;
      switch (frame.type) {
        case "rpc": {
          const event = makeEvent(vc);
          const args = decodeArgs(frame.args);
          Promise.resolve()
            .then(() => registry.dispatchInvoke(frame.channel, event, args))
            .then(
              (result) => {
                let encoded;
                try {
                  encoded = encodeValue(result);
                } catch (error) {
                  sendEntryFrame(entry, {
                    type: "rpc-reply",
                    id: frame.id,
                    ok: false,
                    error: serializeError(error),
                  });
                  return;
                }
                sendEntryFrame(entry, {
                  type: "rpc-reply",
                  id: frame.id,
                  ok: true,
                  result: encoded,
                });
              },
              (error) => {
                sendEntryFrame(entry, {
                  type: "rpc-reply",
                  id: frame.id,
                  ok: false,
                  error: serializeError(error),
                });
              },
            );
          break;
        }
        case "send": {
          const event = makeEvent(vc);
          registry.dispatchSend(frame.channel, event, decodeArgs(frame.args));
          break;
        }
        case "port-message":
          vc.deliverPortMessage(frame.portId, decodeValue(frame.data));
          break;
        case "port-close":
          vc.closePort(frame.portId);
          break;
        default:
          break;
      }
    } catch (error) {
      logError("[Web] failed to handle frame:", error);
    }
  }

  function disposeEntry(entry) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    if (entry.clientId && resumableClients.get(entry.clientId) === entry) {
      resumableClients.delete(entry.clientId);
    }
    const vc = entry.vc;
    if (!vc) return;
    clientDisposers.delete(vc);
    clients.delete(vc);
    try {
      vc.destroy();
    } catch (error) {
      logError("[Web] failed to destroy client:", error);
    }
    if (typeof onClientDestroyed === "function") {
      try {
        onClientDestroyed(vc);
      } catch (error) {
        logError("[Web] onClientDestroyed callback failed:", error);
      }
    }
  }

  function createClientEntry({ clientId, sessionId, origin, url }) {
    const entry = {
      clientId,
      sessionId,
      resumable: Boolean(clientId),
      vc: null,
      ws: null,
      generation: 0,
      graceTimer: null,
      pendingFrames: [],
      pendingBytes: 0,
      disposed: false,
    };
    const vc = createVirtualWebContents({
      id: (nextClientId += 1),
      url,
      origin,
      sendEvent: (channel, args) => sendEvent(entry, channel, args),
      openPort: (info) => {
        sendEntryFrame(entry, {
          type: "port-open",
          portId: info.portId,
          channel: info.channel,
          message: info.message,
        });
      },
      closePort: (portId) => {
        sendEntryFrame(entry, { type: "port-close", portId });
      },
    });
    entry.vc = vc;
    clientDisposers.set(vc, () => disposeEntry(entry));
    clients.add(vc);
    if (entry.resumable) {
      resumableClients.set(clientId, entry);
    }
    return entry;
  }

  function armGrace(entry) {
    if (entry.disposed) return;
    if (!entry.resumable || graceMs === 0) {
      disposeEntry(entry);
      return;
    }
    if (entry.graceTimer) clearTimeout(entry.graceTimer);
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = null;
      if (!entry.disposed && !entry.ws) {
        disposeEntry(entry);
      }
    }, graceMs);
    if (typeof entry.graceTimer.unref === "function") {
      entry.graceTimer.unref();
    }
  }

  function bindSocket(entry, ws) {
    if (!entry || entry.disposed) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      return;
    }
    const previousWs = entry.ws;
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    const generation = ++entry.generation;
    entry.ws = ws;
    const isCurrent = () =>
      !entry.disposed && entry.ws === ws && entry.generation === generation;

    ws.isAlive = true;
    ws.on("pong", () => {
      if (isCurrent()) ws.isAlive = true;
    });
    ws.on("close", () => {
      if (!isCurrent()) return;
      entry.ws = null;
      entry.generation += 1;
      armGrace(entry);
    });
    ws.on("error", () => {
      if (!isCurrent()) return;
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });
    ws.on("message", (data, isBinary) => {
      if (!isCurrent()) return;
      handleMessage(entry, data, isBinary);
    });
    if (previousWs && previousWs !== ws) {
      try {
        previousWs.terminate();
      } catch {
        // ignore
      }
    }
    flushEntryQueue(entry);
  }

  function onConnection(ws, req, sessionId, clientId) {
    const hostHeader =
      (req && req.headers && req.headers.host) ||
      `${formatHostForUrl(host)}:${boundPort}`;
    const origin = `http://${hostHeader}`;
    const url = `${origin}/`;

    let entry = null;
    if (clientId) {
      const existing = resumableClients.get(clientId);
      if (existing && !existing.disposed) {
        if (existing.sessionId !== sessionId) {
          try {
            ws.close(1008, "Session mismatch");
          } catch {
            // ignore
          }
          return;
        }
        entry = existing;
      }
    }

    if (!entry) {
      entry = createClientEntry({ clientId, sessionId, origin, url });
      if (typeof onClientCreated === "function") {
        try {
          onClientCreated(entry.vc);
        } catch (error) {
          logError("[Web] onClientCreated callback failed:", error);
        }
      }
    }
    bindSocket(entry, ws);
  }

  async function handleLogin(req, res) {
    const ip = clientIp(req);

    if (auth.isRateLimited(ip)) {
      sendHtml(
        req,
        res,
        403,
        renderLoginPage({ error: "Too many failed attempts. Try again later." }),
      );
      return;
    }

    let tokenValue = "";
    try {
      const body = await readBody(req, MAX_LOGIN_BODY_BYTES);
      tokenValue = new URLSearchParams(body).get("token") || "";
    } catch {
      sendHtml(req, res, 400, renderLoginPage({ error: "Invalid request." }));
      return;
    }

    if (!auth.verifyToken(tokenValue)) {
      auth.recordFailure(ip);
      sendHtml(req, res, 401, renderLoginPage({ error: "Invalid token." }));
      return;
    }

    auth.clearFailures(ip);
    const sid = auth.createSession();
    res.writeHead(302, {
      Location: "/",
      "Set-Cookie": auth.cookieHeader(sid, { secure: isSecureRequest(req) }),
      "Cache-Control": "no-store",
      "Content-Length": "0",
    });
    res.end();
  }

  async function handleRequest(req, res) {
    try {
      const rawUrl = typeof req.url === "string" && req.url.length > 0 ? req.url : "/";
      const pathname = rawUrl.split("?")[0];

      if (pathname === "/login") {
        if (req.method === "GET" || req.method === "HEAD") {
          sendHtml(req, res, 200, renderLoginPage());
          return;
        }
        if (req.method === "POST") {
          await handleLogin(req, res);
          return;
        }
        sendText(res, 405, "Method Not Allowed", { Allow: "GET, HEAD, POST" });
        return;
      }

      if (req.method === "GET" || req.method === "HEAD") {
        if (!auth.getSession(req.headers.cookie)) {
          res.writeHead(302, {
            Location: "/login",
            "Cache-Control": "no-store",
            "Content-Length": "0",
          });
          res.end();
          return;
        }
      }

      const handled = await handleStatic(req, res);
      if (!handled) {
        sendText(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      }
    } catch (error) {
      logError("[Web] request failed:", error);
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
      } else {
        try {
          sendText(res, 500, "Internal Server Error");
        } catch {
          // ignore
        }
      }
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const rawUrl = typeof req.url === "string" && req.url.length > 0 ? req.url : "/";
    const pathname = rawUrl.split("?")[0];

    if (pathname !== "/ws") {
      socket.destroy();
      return;
    }

    const originHeader = req.headers.origin;
    if (originHeader) {
      const normalizedOrigin = String(originHeader).toLowerCase();
      const hostHeader = String(req.headers.host || "").toLowerCase();
      const allowedHttp = `http://${hostHeader}`;
      const allowedHttps = `https://${hostHeader}`;
      if (normalizedOrigin !== allowedHttp && normalizedOrigin !== allowedHttps) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
    }

    const sessionId = auth.getSession(req.headers.cookie);
    if (!sessionId) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }

    const clientId = parseClientId(rawUrl);
    if (clientId) {
      const existing = resumableClients.get(clientId);
      if (existing && !existing.disposed && existing.sessionId !== sessionId) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection(ws, req, sessionId, clientId);
    });
  });

  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      for (const ws of wss.clients) {
        if (ws.isAlive === false) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    if (typeof heartbeatTimer.unref === "function") {
      heartbeatTimer.unref();
    }
  }

  function start() {
    if (boundInfo) return Promise.resolve(boundInfo);
    if (startPromise) return startPromise;

    startPromise = new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off("listening", onListening);
        startPromise = null;
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        const address = server.address();
        const actualPort =
          address && typeof address === "object" ? address.port : port;
        boundPort = actualPort;
        const displayHost =
          host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
        const url = `http://${formatHostForUrl(displayHost)}:${actualPort}`;
        boundInfo = { host, port: actualPort, url };
        startHeartbeat();
        resolve(boundInfo);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

    return startPromise;
  }

  async function stop() {
    if (stopPromise) return stopPromise;

    stopPromise = (async () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      for (const ws of Array.from(wss.clients)) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      for (const dispose of Array.from(clientDisposers.values())) {
        dispose();
      }

      await new Promise((resolve) => {
        let wssDone = false;
        let serverDone = !server.listening;
        const finish = () => {
          if (wssDone && serverDone) resolve();
        };

        try {
          wss.close(() => {
            wssDone = true;
            finish();
          });
        } catch {
          wssDone = true;
        }

        if (server.listening) {
          server.close(() => {
            serverDone = true;
            finish();
          });
          if (typeof server.closeIdleConnections === "function") {
            server.closeIdleConnections();
          }
        } else {
          serverDone = true;
        }
        finish();
      });

      boundInfo = null;
      startPromise = null;
    })();

    return stopPromise;
  }

  function broadcast(channel, args = []) {
    const list = Array.isArray(args) ? args : [args];
    for (const vc of Array.from(clients)) {
      vc.send(channel, ...list);
    }
  }

  function getClients() {
    return Array.from(clients);
  }

  return { start, stop, broadcast, getClients };
}

module.exports = { createWebServer };
