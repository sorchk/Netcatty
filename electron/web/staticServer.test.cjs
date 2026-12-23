const assert = require("node:assert/strict");
const { test } = require("node:test");
const http = require("node:http");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createStaticHandler } = require("./staticServer.cjs");

const FIXTURE_FILES = {
  "web.html": "<!doctype html><title>web shell</title>",
  "index.html": "<!doctype html><title>index</title>",
  "assets/app.js": "console.log('app');",
  "assets/app.mjs": "export {};",
  "assets/style.css": "body { color: red; }",
  "assets/data.json": '{"ok":true}',
  "assets/icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  "assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  "assets/mod.wasm": Buffer.from([0x00, 0x61, 0x73, 0x6d]),
  "assets/font.woff2": Buffer.from([0x77, 0x4f, 0x46, 0x32]),
  "assets/app.js.map": '{"version":3}',
};

async function startServer(t) {
  const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), "netcatty-static-"));
  t.after(() => fs.rm(staticDir, { recursive: true, force: true }));

  for (const [relativePath, content] of Object.entries(FIXTURE_FILES)) {
    const filePath = path.join(staticDir, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  }

  const handler = createStaticHandler({ staticDir });
  const server = http.createServer(async (req, res) => {
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(405, { "Content-Type": "text/plain" });
      res.end("Method Not Allowed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  return { staticDir, port: server.address().port };
}

function request(port, requestPath, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: requestPath, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("serves / as web.html with no-cache", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/");

  assert.equal(response.status, 200);
  assert.equal(response.body, FIXTURE_FILES["web.html"]);
  assert.match(response.headers["content-type"], /^text\/html/);
  assert.equal(response.headers["cache-control"], "no-cache");
});

test("serves static assets with the expected MIME types", async (t) => {
  const { port } = await startServer(t);

  const expectations = [
    ["/assets/app.js", /^text\/javascript/, FIXTURE_FILES["assets/app.js"]],
    ["/assets/app.mjs", /^text\/javascript/, FIXTURE_FILES["assets/app.mjs"]],
    ["/assets/style.css", /^text\/css/, FIXTURE_FILES["assets/style.css"]],
    ["/assets/data.json", /^application\/json/, FIXTURE_FILES["assets/data.json"]],
    ["/assets/icon.svg", /^image\/svg\+xml$/, FIXTURE_FILES["assets/icon.svg"]],
    ["/assets/logo.png", /^image\/png$/, null],
    ["/assets/mod.wasm", /^application\/wasm$/, null],
    ["/assets/font.woff2", /^font\/woff2$/, null],
    ["/assets/app.js.map", /^application\/json/, FIXTURE_FILES["assets/app.js.map"]],
  ];

  for (const [assetPath, contentType, body] of expectations) {
    const response = await request(port, assetPath);
    assert.equal(response.status, 200, assetPath);
    assert.match(response.headers["content-type"], contentType, assetPath);
    assert.equal(
      response.headers["cache-control"],
      "public, max-age=31536000, immutable",
      assetPath,
    );
    if (body !== null) {
      assert.equal(response.body, body, assetPath);
    }
  }
});

test("serves explicit html files with no-cache", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/index.html");

  assert.equal(response.status, 200);
  assert.equal(response.body, FIXTURE_FILES["index.html"]);
  assert.equal(response.headers["cache-control"], "no-cache");
});

test("rejects path traversal with 403", async (t) => {
  const { port } = await startServer(t);

  for (const traversal of [
    "/../../etc/passwd",
    "/%2e%2e/%2e%2e/etc/passwd",
    "/assets/../../etc/passwd",
  ]) {
    const response = await request(port, traversal);
    assert.equal(response.status, 403, traversal);
  }
});

test("falls back to web.html for extensionless unknown routes", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/workspace/session/abc");

  assert.equal(response.status, 200);
  assert.equal(response.body, FIXTURE_FILES["web.html"]);
  assert.equal(response.headers["cache-control"], "no-cache");
});

test("falls back to web.html for extension paths only when the client accepts html", async (t) => {
  const { port } = await startServer(t);

  const withoutHtml = await request(port, "/assets/missing.js");
  assert.equal(withoutHtml.status, 404);

  const withHtml = await request(port, "/assets/missing.js", {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  assert.equal(withHtml.status, 200);
  assert.equal(withHtml.body, FIXTURE_FILES["web.html"]);
});

test("returns 404 for missing assets", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/assets/missing.js");

  assert.equal(response.status, 404);
});

test("HEAD requests carry headers but no body", async (t) => {
  const { port } = await startServer(t);

  const asset = await request(port, "/assets/app.js", { method: "HEAD" });
  assert.equal(asset.status, 200);
  assert.equal(asset.body, "");
  assert.match(asset.headers["content-type"], /^text\/javascript/);
  assert.equal(
    asset.headers["content-length"],
    String(Buffer.byteLength(FIXTURE_FILES["assets/app.js"])),
  );

  const root = await request(port, "/", { method: "HEAD" });
  assert.equal(root.status, 200);
  assert.equal(root.body, "");
  assert.match(root.headers["content-type"], /^text\/html/);
});

test("passes non-GET/HEAD requests through to the caller", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/", { method: "POST" });

  assert.equal(response.status, 405);
});

test("ignores the query string when resolving files", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/assets/app.js?v=123");

  assert.equal(response.status, 200);
  assert.equal(response.body, FIXTURE_FILES["assets/app.js"]);
});

test("returns 400 for malformed percent encoding", async (t) => {
  const { port } = await startServer(t);

  const response = await request(port, "/%E0%A4%A");

  assert.equal(response.status, 400);
});
