#!/usr/bin/env node
"use strict";

// Prune platform-specific files from node_modules before they are copied into
// the Linux web-service image. npm installs optional dependencies for every
// CPU that matches the OS (not the libc), so a Linux glibc build ends up with
// Windows/macOS packages, other-CPU builds and musl duplicates.
//
// With --web it also drops the external coding-agent SDKs/CLIs and the Fig
// terminal-completion specs. The web image keeps the built-in Catty AI, which
// is bundled into the renderer by Vite and does not need these packages.
//
// Usage: node scripts/prune-runtime-platform.cjs [--dry-run] [--web]
// Target platform/arch default to the current process (the build stage runs on
// the image's own architecture).

const fs = require("node:fs");
const path = require("node:path");

const OS_TOKENS = new Map([
  ["win32", "win32"],
  ["windows", "win32"],
  ["win", "win32"],
  ["darwin", "darwin"],
  ["macos", "darwin"],
  ["macosx", "darwin"],
  ["mac", "darwin"],
  ["linuxmusl", "linux-musl"],
  ["linux", "linux"],
]);

const ARCH_TOKENS = new Set([
  "x64",
  "arm64",
  "arm",
  "armv7",
  "ia32",
  "universal",
  "x64+arm64",
  "arm64+x64",
]);

// Packages that only contain Windows binaries and are loaded lazily with a
// fallback on Windows.
const WINDOWS_ONLY_PACKAGES = new Set(["@vscode/windows-process-tree"]);

// Packages that back external coding-agent backends (Claude Code, Codex,
// Copilot, Cursor, CodeBuddy, OpenCode) or Fig shell-completion specs. They are
// loaded lazily and fail gracefully, so the web image does not need them.
const WEB_OPTIONAL_PACKAGES = [
  "@agentclientprotocol",
  "@anthropic-ai",
  "@cursor",
  "@fig",
  "@github",
  "@openai",
  "@opencode-ai",
  "@tencent-ai",
  "@withfig",
];

function platformFromName(name) {
  const parts = name.split(/[-_]/);
  for (let i = 0; i < parts.length; i += 1) {
    const os = OS_TOKENS.get(parts[i]);
    if (!os) continue;
    const next = parts[i + 1];
    if (next && ARCH_TOKENS.has(next)) {
      const musl = os === "linux" && parts[i + 2] === "musl";
      return { os: musl ? "linux-musl" : os, arch: next };
    }
    if (ARCH_TOKENS.has(parts[i - 1])) {
      return { os, arch: parts[i - 1] };
    }
  }
  return null;
}

function platformFromPrefix(name) {
  // Matches "<os>-<arch>..." names used inside prebuilds/, bin/native/ and
  // ripgrep/ (for example win32-x64, linuxmusl-arm64, linux-arm64+arm64).
  for (const os of OS_TOKENS.keys()) {
    const prefix = `${os}-`;
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    const firstToken = rest.split("-")[0];
    if (ARCH_TOKENS.has(firstToken)) {
      const musl = (os === "linux" || os === "linuxmusl") && rest.includes("musl");
      const normalized = os === "linuxmusl" ? "linux-musl" : os;
      return { os: musl ? "linux-musl" : normalized, arch: firstToken };
    }
  }
  return null;
}

function isPackageRoot(dir) {
  const containing = path.basename(path.dirname(dir));
  if (containing === "node_modules") return true;
  return (
    containing.startsWith("@") &&
    path.basename(path.dirname(path.dirname(dir))) === "node_modules"
  );
}

function keepPlatform(target, platform) {
  return platform.os === "linux" && platform.arch === target.arch;
}

function measure(target) {
  let stats;
  try {
    stats = fs.lstatSync(target);
  } catch {
    return 0;
  }
  if (stats.isSymbolicLink()) return 0;
  if (!stats.isDirectory()) return stats.size;
  let total = stats.size;
  let entries;
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch {
    return total;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    total += measure(path.join(target, entry.name));
  }
  return total;
}

function scan(root, options = {}) {
  const arch = options.arch || process.arch;
  const dryRun = options.dryRun === true;
  const web = options.web === true;
  const target = { os: "linux", arch };
  const removals = [];
  const failures = [];

  const remove = (entryPath, note) => {
    removals.push({ path: entryPath, bytes: measure(entryPath), note });
    if (dryRun) return;
    try {
      fs.rmSync(entryPath, { recursive: true, force: true });
    } catch (error) {
      failures.push({ path: entryPath, error: String(error) });
    }
  };

  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const base = path.basename(dir);
    const parentBase = path.basename(path.dirname(dir));
    const isPrebuilds = base === "prebuilds";
    const isNativeBin = base === "native" && parentBase === "bin";
    const isRipgrep = base === "ripgrep" || (base === "bin" && parentBase === "ripgrep");

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const entryPath = path.join(dir, entry.name);
      const relative = path.relative(root, entryPath).split(path.sep).join("/");

      if (isPrebuilds || isNativeBin || isRipgrep) {
        const platform = platformFromName(entry.name) || platformFromPrefix(entry.name);
        if (platform) {
          if (!keepPlatform(target, platform)) {
            remove(entryPath, relative);
            continue;
          }
          walk(entryPath);
          continue;
        }
      }

      if (isPackageRoot(entryPath)) {
        if (WINDOWS_ONLY_PACKAGES.has(relative)) {
          remove(entryPath, relative);
          continue;
        }
        const platform = platformFromName(entry.name);
        if (platform) {
          if (!keepPlatform(target, platform)) {
            remove(entryPath, relative);
            continue;
          }
          walk(entryPath);
          continue;
        }
      }

      walk(entryPath);
    }
  };

  if (web) {
    for (const name of WEB_OPTIONAL_PACKAGES) {
      const entryPath = path.join(root, name);
      if (!fs.existsSync(entryPath)) continue;
      const relative = path.relative(root, entryPath).split(path.sep).join("/");
      remove(entryPath, `${relative} (web image drops external agents/Fig specs)`);
    }
  }

  walk(root);
  return { removals, failures, arch, dryRun };
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function main() {
  const root = path.join(process.cwd(), "node_modules");
  if (!fs.existsSync(root)) {
    console.error(`prune-runtime-platform: ${root} not found`);
    process.exit(1);
  }
  const dryRun = process.argv.includes("--dry-run");
  const web = process.argv.includes("--web");
  const { removals, failures, arch } = scan(root, { arch: process.arch, dryRun, web });
  let bytes = 0;
  for (const item of removals) bytes += item.bytes;
  const verb = dryRun ? "Would remove" : "Removed";
  console.log(
    `prune-runtime-platform: target linux/${arch}${web ? " (web)" : ""}, ${verb} ${removals.length} paths (${formatBytes(bytes)})`,
  );
  for (const item of removals) {
    console.log(`  ${item.note} (${formatBytes(item.bytes)})`);
  }
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`  failed: ${failure.path}: ${failure.error}`);
    }
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  scan,
  platformFromName,
  platformFromPrefix,
  formatBytes,
  WEB_OPTIONAL_PACKAGES,
};
