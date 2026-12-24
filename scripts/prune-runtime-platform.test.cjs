const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { scan, platformFromName, platformFromPrefix } = require("./prune-runtime-platform.cjs");

function makeFiles(root, paths) {
  for (const relative of paths) {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x");
  }
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prune-runtime-"));
  const nodeModules = path.join(root, "node_modules");
  makeFiles(nodeModules, [
    // Platform-specific packages installed as optional dependencies.
    "@github/copilot-linux-arm64/package.json",
    "@github/copilot-linux-x64/package.json",
    "@github/copilot-linuxmusl-arm64/package.json",
    "@anthropic-ai/claude-agent-sdk/package.json",
    "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/package.json",
    "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl/package.json",
    "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/package.json",
    "@teddyzhu/clipboard-win32-x64-msvc/package.json",
    "@teddyzhu/clipboard-darwin-arm64/package.json",
    "@vscode/windows-process-tree/package.json",

    // The codex Linux binary lives under a musl-named vendor directory and
    // must NOT be treated as a musl-only duplicate.
    "@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex",

    // Unrelated package whose name mentions Windows must stay.
    "is-windows/package.json",

    // Prebuild folders.
    "node-pty/prebuilds/linux-arm64/node-pty.node",
    "node-pty/prebuilds/linux-x64/node-pty.node",
    "node-pty/prebuilds/win32-x64/node-pty.node",
    "node-pty/prebuilds/darwin-arm64/node-pty.node",
    "bare-fs/prebuilds/linux-arm64/bare_fs.node",
    "bare-fs/prebuilds/win32-arm64/bare_fs.node",
    "@serialport/bindings-cpp/prebuilds/linux-arm64/bindings.node",
    "@serialport/bindings-cpp/prebuilds/darwin-x64+arm64/bindings.node",
    "@github/copilot/prebuilds/linux-arm64/bin",
    "@github/copilot/prebuilds/linux-x64/bin",
    "@github/copilot/prebuilds/linuxmusl-arm64/bin",
    "@github/copilot/prebuilds/win32-arm64/bin",
    "@github/copilot/prebuilds/darwin-x64/bin",

    // ripgrep bin dirs (os-arch naming).
    "@github/copilot/ripgrep/bin/linux-arm64/rg",
    "@github/copilot/ripgrep/bin/linux-x64/rg",
    "@github/copilot/ripgrep/bin/linuxmusl-arm64/rg",
    "@github/copilot/ripgrep/bin/win32-x64/rg",
    "@github/copilot/ripgrep/bin/darwin-arm64/rg",

    // ripgrep vendor dirs (arch-os naming) and native bin dir.
    "@tencent-ai/agent-sdk/cli/vendor/ripgrep/arm64-linux/rg",
    "@tencent-ai/agent-sdk/cli/vendor/ripgrep/x64-linux/rg",
    "@tencent-ai/agent-sdk/cli/vendor/ripgrep/x64-win32/rg",
    "@tencent-ai/agent-sdk/cli/vendor/ripgrep/arm64-darwin/rg",
    "@tencent-ai/agent-sdk/cli/bin/native/win32-x64/native.node",
    "@tencent-ai/agent-sdk/cli/bin/native/job-object.d.ts",

    // External agent/frontend packages that the web image drops entirely,
    // plus the built-in Catty AI packages that must stay.
    "@agentclientprotocol/sdk/package.json",
    "@openai/codex-sdk/package.json",
    "@cursor/sdk/package.json",
    "@opencode-ai/sdk/package.json",
    "@withfig/autocomplete/package.json",
    "@fig/autocomplete-helpers/package.json",
    "@mimo-ai/sdk/package.json",
    "ai/package.json",
  ]);
  return { root, nodeModules };
}

function exists(root, relative) {
  return fs.existsSync(path.join(root, "node_modules", relative));
}

test("platform parsing recognizes os/arch package names both ways", () => {
  assert.deepEqual(platformFromName("copilot-linux-arm64"), { os: "linux", arch: "arm64" });
  assert.deepEqual(platformFromName("copilot-linuxmusl-arm64"), { os: "linux-musl", arch: "arm64" });
  assert.deepEqual(platformFromName("claude-agent-sdk-linux-arm64-musl"), { os: "linux-musl", arch: "arm64" });
  assert.deepEqual(platformFromName("arm64-linux"), { os: "linux", arch: "arm64" });
  assert.deepEqual(platformFromName("x64-win32"), { os: "win32", arch: "x64" });
  assert.deepEqual(platformFromName("clipboard-darwin-arm64"), { os: "darwin", arch: "arm64" });
  assert.equal(platformFromName("is-windows"), null);
  assert.deepEqual(platformFromPrefix("linux-arm64"), { os: "linux", arch: "arm64" });
  assert.deepEqual(platformFromPrefix("linuxmusl-x64"), { os: "linux-musl", arch: "x64" });
  assert.deepEqual(platformFromPrefix("darwin-x64+arm64"), { os: "darwin", arch: "x64+arm64" });
});

test("linux arm64 target keeps only arm64 glibc files", () => {
  const { root } = makeFixture();
  try {
    const { removals, failures } = scan(path.join(root, "node_modules"), { arch: "arm64" });
    assert.deepEqual(failures, []);

    const keep = [
      "@github/copilot-linux-arm64/package.json",
      "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/package.json",
      "@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex",
      "is-windows/package.json",
      "node-pty/prebuilds/linux-arm64/node-pty.node",
      "bare-fs/prebuilds/linux-arm64/bare_fs.node",
      "@serialport/bindings-cpp/prebuilds/linux-arm64/bindings.node",
      "@github/copilot/prebuilds/linux-arm64/bin",
      "@github/copilot/ripgrep/bin/linux-arm64/rg",
      "@tencent-ai/agent-sdk/cli/vendor/ripgrep/arm64-linux/rg",
      "@tencent-ai/agent-sdk/cli/bin/native/job-object.d.ts",
    ];
    for (const relative of keep) {
      assert.equal(exists(root, relative), true, `expected to keep ${relative}`);
    }

    const removed = [
      "@github/copilot-linux-x64",
      "@github/copilot-linuxmusl-arm64",
      "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
      "@anthropic-ai/claude-agent-sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64",
      "@teddyzhu/clipboard-win32-x64-msvc",
      "@teddyzhu/clipboard-darwin-arm64",
      "@vscode/windows-process-tree",
      "node-pty/prebuilds/linux-x64",
      "node-pty/prebuilds/win32-x64",
      "node-pty/prebuilds/darwin-arm64",
      "bare-fs/prebuilds/win32-arm64",
      "@serialport/bindings-cpp/prebuilds/darwin-x64+arm64",
      "@github/copilot/prebuilds/linux-x64",
      "@github/copilot/prebuilds/linuxmusl-arm64",
      "@github/copilot/prebuilds/win32-arm64",
      "@github/copilot/prebuilds/darwin-x64",
      "@github/copilot/ripgrep/bin/linux-x64",
      "@github/copilot/ripgrep/bin/linuxmusl-arm64",
      "@github/copilot/ripgrep/bin/win32-x64",
      "@github/copilot/ripgrep/bin/darwin-arm64",
      "@tencent-ai/agent-sdk/cli/vendor/ripgrep/x64-linux",
      "@tencent-ai/agent-sdk/cli/vendor/ripgrep/x64-win32",
      "@tencent-ai/agent-sdk/cli/vendor/ripgrep/arm64-darwin",
      "@tencent-ai/agent-sdk/cli/bin/native/win32-x64",
    ];
    for (const relative of removed) {
      assert.equal(exists(root, relative), false, `expected to remove ${relative}`);
    }
    assert.ok(removals.length > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("linux x64 target keeps x64 files and dry-run removes nothing", () => {
  const { root, nodeModules } = makeFixture();
  try {
    const dryRun = scan(nodeModules, { arch: "x64", dryRun: true });
    assert.ok(dryRun.removals.length > 0);
    assert.equal(exists(root, "node-pty/prebuilds/linux-arm64/node-pty.node"), true);
    assert.equal(exists(root, "node-pty/prebuilds/win32-x64/node-pty.node"), true);

    scan(nodeModules, { arch: "x64" });
    assert.equal(exists(root, "@github/copilot-linux-x64/package.json"), true);
    assert.equal(exists(root, "node-pty/prebuilds/linux-x64/node-pty.node"), true);
    assert.equal(exists(root, "@github/copilot/ripgrep/bin/linux-x64/rg"), true);
    assert.equal(exists(root, "@tencent-ai/agent-sdk/cli/vendor/ripgrep/x64-linux/rg"), true);
    assert.equal(exists(root, "@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/codex"), false);
    assert.equal(exists(root, "node-pty/prebuilds/linux-arm64/node-pty.node"), false);
    assert.equal(exists(root, "node-pty/prebuilds/win32-x64/node-pty.node"), false);
    assert.equal(exists(root, "@github/copilot/prebuilds/linux-arm64"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("web image drops external agent SDKs and Fig specs but keeps built-in AI", () => {
  const { root, nodeModules } = makeFixture();
  try {
    const platformOnly = scan(nodeModules, { arch: "arm64" });
    assert.deepEqual(platformOnly.failures, []);
    assert.equal(exists(root, "@withfig/autocomplete/package.json"), true);
    assert.equal(exists(root, "@openai/codex-sdk/package.json"), true);

    const { failures } = scan(nodeModules, { arch: "arm64", web: true });
    assert.deepEqual(failures, []);

    const dropped = [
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
    for (const name of dropped) {
      assert.equal(fs.existsSync(path.join(nodeModules, name)), false, `expected to drop ${name}`);
    }

    const kept = [
      "@mimo-ai/sdk/package.json",
      "ai/package.json",
      "node-pty/prebuilds/linux-arm64/node-pty.node",
      "is-windows/package.json",
    ];
    for (const relative of kept) {
      assert.equal(exists(root, relative), true, `expected to keep ${relative}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
