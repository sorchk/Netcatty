"use strict";

// Bootstrap for the single-file Node SEA web-service binary.
// The Electron-free web runtime is embedded as a gzipped tar asset and
// extracted once into the user cache directory before the normal main-process
// entry (electron/web-node/start.cjs) is required.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { createRequire } = require("node:module");

const BUILD_ID = __NETCATTY_SEA_BUILD_ID__;
const APP_VERSION = __NETCATTY_SEA_APP_VERSION__;
const MARKER = ".netcatty-web-ready";

function cacheBaseDir() {
  if (process.env.NETCATTY_WEB_HOME) return process.env.NETCATTY_WEB_HOME;
  const xdgCache = process.env.XDG_CACHE_HOME;
  const base = xdgCache && xdgCache.trim() ? xdgCache : path.join(os.homedir(), ".cache");
  return path.join(base, "netcatty-web");
}

function readSeaAsset() {
  // eslint-disable-next-line global-require
  const sea = require("node:sea");
  if (!sea.isSea || !sea.isSea()) {
    throw new Error("This entry must be run as a packaged Node SEA binary.");
  }
  const asset = sea.getAsset("app.tar.gz");
  return Buffer.from(asset);
}

function readString(buffer, offset, length) {
  let end = offset;
  const limit = offset + length;
  while (end < limit && buffer[end] !== 0) end += 1;
  return buffer.toString("utf8", offset, end);
}

function normalizeEntryName(name) {
  let normalized = String(name).replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/^\/+/, "");
  if (!normalized || normalized === ".") return null;
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) {
    throw new Error(`Refusing unsafe archive path: ${name}`);
  }
  return parts.join("/");
}

function parsePaxPath(data) {
  const text = data.toString("utf8");
  const match = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(text);
  return match ? match[1] : null;
}

function extractTarGz(tarGz, destDir) {
  const tar = zlib.gunzipSync(tarGz);
  let offset = 0;
  let pendingLongName = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const sizeText = readString(header, 124, 12).trim();
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    if (!Number.isFinite(size) || size < 0) throw new Error(`Invalid tar entry size for ${rawName}`);
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error("Truncated tar payload");
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === "L") {
      pendingLongName = readString(data, 0, data.length);
      continue;
    }
    if (type === "K") {
      continue;
    }
    if (type === "x" || type === "g") {
      if (type === "x") {
        const paxPath = parsePaxPath(data);
        if (paxPath) pendingLongName = paxPath;
      }
      continue;
    }

    const fullName = pendingLongName ? pendingLongName : (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = null;
    const relative = normalizeEntryName(fullName);
    if (!relative) continue;
    const targetPath = path.join(destDir, relative);

    if (type === "5") {
      fs.mkdirSync(targetPath, { recursive: true });
      continue;
    }
    if (type === "0" || type === "7" || type === "\0") {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, data);
      const modeText = readString(header, 100, 8).trim();
      const mode = modeText ? parseInt(modeText, 8) : 0o644;
      if (Number.isFinite(mode)) {
        try {
          fs.chmodSync(targetPath, mode & 0o777);
        } catch {
          // mode is best-effort on filesystems that disallow chmod
        }
      }
      continue;
    }
    // Symlinks/hardlinks are not expected: the archive is built with
    // --dereference; ignore other metadata entries.
  }
}

function isExtracted(targetDir) {
  return fs.existsSync(path.join(targetDir, MARKER));
}

function ensureRuntimeExtracted() {
  const targetDir = path.join(cacheBaseDir(), `${APP_VERSION}-${BUILD_ID}-${process.platform}-${process.arch}`);
  if (isExtracted(targetDir)) return targetDir;

  const parent = path.dirname(targetDir);
  fs.mkdirSync(parent, { recursive: true });
  const tempDir = `${targetDir}.tmp-${process.pid}-${Date.now()}`;
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.mkdirSync(tempDir, { recursive: true });
  process.stdout.write(`[Web] Extracting Netcatty web runtime (first run)...\n`);
  try {
    extractTarGz(readSeaAsset(), tempDir);
    fs.writeFileSync(path.join(tempDir, MARKER), BUILD_ID);
    try {
      fs.renameSync(tempDir, targetDir);
    } catch (error) {
      if (isExtracted(targetDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } else {
        // Windows-like rename failure fallback: remove a stale partial target.
        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.renameSync(tempDir, targetDir);
      }
    }
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
  return targetDir;
}

function main() {
  const runtimeDir = ensureRuntimeExtracted();
  process.env.NETCATTY_APP_PATH = runtimeDir;
  // Inside a SEA the embedded main's require() only resolves builtins and
  // embedded assets, so load the extracted runtime through a normal
  // module resolver rooted at the extraction directory.
  const runtimeRequire = createRequire(path.join(runtimeDir, "package.json"));
  runtimeRequire(path.join(runtimeDir, "electron", "web-node", "start.cjs"));
}

main();
