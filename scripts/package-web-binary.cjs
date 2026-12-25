#!/usr/bin/env node
"use strict";

// Build a single-file Linux web-service binary for Netcatty.
//
//   node scripts/package-web-binary.cjs [--skip-build]
//
// The binary embeds the Node.js runtime plus the production runtime files
// (electron/, domain/, lib/, infrastructure/, dist/, pruned node_modules/) and
// extracts them once into ~/.cache/netcatty-web on first run. No Electron
// binary, Chromium, Xvfb or display server is needed.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { scan, formatBytes } = require("./prune-runtime-platform.cjs");
const { resolveAppVersion } = require("../electron/appVersion.cjs");

const ROOT = path.resolve(__dirname, "..");
const RUNTIME_DIRS = [
  "electron",
  "domain",
  "lib",
  "infrastructure",
  "public",
  "skills",
  "resources",
  "dist",
  "packages",
  "examples/plugins",
];
const RUNTIME_FILES = ["package.json", "package-lock.json"];

function log(message) {
  console.log(`[package-web-binary] ${message}`);
}

function copyIntoStage(stageDir) {
  for (const relative of RUNTIME_DIRS) {
    const source = path.join(ROOT, relative);
    if (!fs.existsSync(source)) {
      if (relative === "dist") throw new Error("dist/ not found; run npm run build:web first");
      continue;
    }
    const destination = path.join(stageDir, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true, dereference: true });
  }
  for (const relative of RUNTIME_FILES) {
    const source = path.join(ROOT, relative);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(stageDir, relative));
  }
}

function stampPackageVersion(stageDir, version) {
  const packagePath = path.join(stageDir, "package.json");
  if (!fs.existsSync(packagePath)) return;
  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  pkg.version = version;
  fs.writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
}

const ELF_MACHINE_BY_ARCH = { arm64: 0xb7, x64: 0x3e };

function readElfMachine(filePath) {
  const header = Buffer.alloc(20);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, header, 0, 20, 0);
  } finally {
    fs.closeSync(fd);
  }
  return header.readUInt16LE(18);
}

function copyNativeBuildArtifacts(stageDir) {
  const sourceBuild = path.join(ROOT, "node_modules", "node-pty", "build");
  const sourcePtyNode = path.join(sourceBuild, "Release", "pty.node");
  const targetBuild = path.join(stageDir, "node_modules", "node-pty", "build");
  const targetPtyNode = path.join(targetBuild, "Release", "pty.node");
  const expectedMachine = ELF_MACHINE_BY_ARCH[process.arch];
  if (
    expectedMachine !== undefined &&
    fs.existsSync(sourcePtyNode) &&
    readElfMachine(sourcePtyNode) === expectedMachine
  ) {
    fs.rmSync(targetBuild, { recursive: true, force: true });
    fs.cpSync(sourceBuild, targetBuild, { recursive: true, dereference: true });
  } else if (fs.existsSync(targetBuild)) {
    fs.rmSync(targetBuild, { recursive: true, force: true });
  }
  if (!fs.existsSync(targetPtyNode)) {
    log("Building node-pty native addon for this architecture...");
    execFileSync("npm", ["rebuild", "node-pty"], { cwd: stageDir, stdio: "inherit" });
  }
  if (!fs.existsSync(targetPtyNode)) {
    throw new Error(`node-pty native addon build is missing for ${process.platform}-${process.arch}`);
  }
}

function removeExampleWorkspaceLinks(stageDir) {
  const scopeDir = path.join(stageDir, "node_modules", "@netcatty");
  if (!fs.existsSync(scopeDir)) return;
  for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.name.startsWith("example-")) continue;
    fs.rmSync(path.join(scopeDir, entry.name), { recursive: true, force: true });
  }
}

function removeBrokenSymlinks(rootDir) {
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          fs.statSync(entryPath);
        } catch {
          fs.unlinkSync(entryPath);
        }
      } else if (entry.isDirectory()) {
        stack.push(entryPath);
      }
    }
  }
}

function buildPayload(stageDir, payloadPath) {
  execFileSync(
    "tar",
    [
      "--format=gnu",
      "-czhf",
      payloadPath,
      "--hard-dereference",
      "-C",
      stageDir,
      ".",
    ],
    { stdio: "inherit" },
  );
}

function writeSeaConfig({ workDir, payloadPath, buildId, appVersion }) {
  const bootstrapSource = fs.readFileSync(path.join(ROOT, "scripts", "web-node-sea-bootstrap.cjs"), "utf8");
  const bootstrap = bootstrapSource
    .replace("__NETCATTY_SEA_BUILD_ID__", JSON.stringify(buildId))
    .replace("__NETCATTY_SEA_APP_VERSION__", JSON.stringify(appVersion));
  const mainPath = path.join(workDir, "sea-main.cjs");
  fs.writeFileSync(mainPath, bootstrap);
  const configPath = path.join(workDir, "sea-config.json");
  const blobPath = path.join(workDir, "sea-prep.blob");
  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        main: mainPath,
        output: blobPath,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets: { "app.tar.gz": payloadPath },
      },
      null,
      2,
    ),
  );
  return { configPath, blobPath };
}

function injectSeaBinary({ workDir, blobPath, outFile }) {
  const postjectCli = path.join(ROOT, "node_modules", "postject", "dist", "cli.js");
  if (!fs.existsSync(postjectCli)) {
    throw new Error("postject is not installed; run npm install before packaging");
  }
  fs.copyFileSync(process.execPath, outFile);
  execFileSync(
    process.execPath,
    [
      postjectCli,
      outFile,
      "NODE_SEA_BLOB",
      blobPath,
      "--sentinel-fuse",
      "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
    ],
    { stdio: "inherit" },
  );
  fs.chmodSync(outFile, 0o755);
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function main() {
  const args = process.argv.slice(2);
  const skipBuild = args.includes("--skip-build");
  const skipInstall = args.includes("--skip-install");
  const packageVersion = require(path.join(ROOT, "package.json")).version || "0.0.0";
  const appVersion = resolveAppVersion({ packageVersion, rootDir: ROOT });
  log(`Version: ${appVersion}`);
  const arch = process.arch;
  if (process.platform !== "linux") {
    throw new Error(`The web binary can only be built on Linux (current platform: ${process.platform})`);
  }

  if (!skipBuild) {
    log("Building web assets (npm run build:web)...");
    execFileSync("npm", ["run", "build:web"], { cwd: ROOT, stdio: "inherit" });
  } else if (!fs.existsSync(path.join(ROOT, "dist", "web.html"))) {
    throw new Error("dist/web.html is missing; run npm run build:web first");
  }

  const outDir = path.join(ROOT, "build", "web-binary");
  const workDir = path.join(outDir, `linux-${arch}`);
  const stageDir = path.join(workDir, "stage");
  if (fs.existsSync(workDir)) fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  log("Staging runtime files...");
  copyIntoStage(stageDir);

  if (skipInstall && fs.existsSync(path.join(stageDir, "node_modules"))) {
    log("Reusing existing staged node_modules");
  } else {
    log("Installing production dependencies (npm ci --omit=dev)...");
    execFileSync(
      "npm",
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: stageDir, stdio: "inherit" },
    );
  }

  log("Pruning non-Linux and external-agent dependencies...");
  const result = scan(path.join(stageDir, "node_modules"), { arch, web: true });
  if (result.failures.length > 0) {
    for (const failure of result.failures) console.error(`  failed: ${failure.path}: ${failure.error}`);
    throw new Error("Failed to prune staged node_modules");
  }
  let removedBytes = 0;
  for (const item of result.removals) removedBytes += item.bytes;
  log(`Removed ${result.removals.length} paths (${formatBytes(removedBytes)})`);

  copyNativeBuildArtifacts(stageDir);
  removeExampleWorkspaceLinks(stageDir);
  removeBrokenSymlinks(stageDir);
  // The embedded runtime reads its version from the staged package.json.
  stampPackageVersion(stageDir, appVersion);

  const payloadPath = path.join(workDir, "app.tar.gz");
  log("Creating runtime archive...");
  buildPayload(stageDir, payloadPath);
  const payloadSize = fs.statSync(payloadPath).size;
  log(`Runtime archive: ${formatBytes(payloadSize)}`);

  const buildId = sha256File(payloadPath).slice(0, 12);
  log("Preparing Node SEA blob...");
  const { configPath, blobPath } = writeSeaConfig({ workDir, payloadPath, buildId, appVersion });
  execFileSync(process.execPath, ["--experimental-sea-config", configPath], { cwd: workDir, stdio: "inherit" });

  const outFile = path.join(outDir, `netcatty-web-linux-${arch}`);
  log("Injecting SEA blob into Node runtime...");
  injectSeaBinary({ workDir, blobPath, outFile });
  const binarySize = fs.statSync(outFile).size;
  log(`Built ${path.relative(ROOT, outFile)} (${formatBytes(binarySize)})`);
  log(`Run: ${path.relative(ROOT, outFile)}  (set NETCATTY_WEB_TOKEN or use the printed token)`);
}

main();
