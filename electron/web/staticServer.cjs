"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function cacheControlFor(filePath) {
  return path.extname(filePath).toLowerCase() === ".html" ? "no-cache" : IMMUTABLE_CACHE;
}

function createStaticHandler({
  staticDir,
  webHtml = "web.html",
  readFile = fs.promises.readFile,
}) {
  const rootDir = path.resolve(staticDir);
  const webHtmlPath = path.resolve(rootDir, webHtml);

  function send(req, res, status, headers, body) {
    const payload = body === undefined ? "" : body;
    res.writeHead(status, {
      "Content-Length": String(Buffer.byteLength(payload)),
      ...headers,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(payload);
  }

  function sendText(req, res, status, message) {
    send(
      req,
      res,
      status,
      { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      message,
    );
  }

  async function serveWebHtml(req, res) {
    try {
      const body = await readFile(webHtmlPath);
      send(
        req,
        res,
        200,
        {
          "Content-Type": contentTypeFor(webHtmlPath),
          "Cache-Control": cacheControlFor(webHtmlPath),
        },
        body,
      );
    } catch {
      sendText(req, res, 404, "Not Found");
    }
  }

  return async function handleStatic(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return false;
    }

    const rawUrl = typeof req.url === "string" && req.url.length > 0 ? req.url : "/";
    const rawPath = rawUrl.split("?")[0];
    let pathname;
    try {
      pathname = decodeURIComponent(rawPath);
    } catch {
      sendText(req, res, 400, "Bad Request");
      return true;
    }
    if (!pathname.startsWith("/")) {
      pathname = `/${pathname}`;
    }
    if (pathname.includes("\0")) {
      sendText(req, res, 400, "Bad Request");
      return true;
    }

    if (pathname === "/") {
      await serveWebHtml(req, res);
      return true;
    }

    const resolved = path.resolve(rootDir, `.${pathname}`);
    if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
      sendText(req, res, 403, "Forbidden");
      return true;
    }

    let body;
    try {
      body = await readFile(resolved);
    } catch {
      body = undefined;
    }

    if (body !== undefined) {
      send(
        req,
        res,
        200,
        {
          "Content-Type": contentTypeFor(resolved),
          "Cache-Control": cacheControlFor(resolved),
        },
        body,
      );
      return true;
    }

    const accept = String(req.headers?.accept || "").toLowerCase();
    const hasExtension = path.extname(pathname) !== "";
    if (!hasExtension || accept.includes("text/html")) {
      await serveWebHtml(req, res);
      return true;
    }

    sendText(req, res, 404, "Not Found");
    return true;
  };
}

module.exports = { createStaticHandler, MIME_TYPES };
