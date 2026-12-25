const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { test } = require("node:test");
const {
  formatGitVersion,
  resolveAppVersion,
  resolveRuntimeAppVersion,
} = require("./appVersion.cjs");

function hasGit() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function createGitCheckout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-version-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, stdio: "ignore", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Netcatty Test");
  fs.writeFileSync(path.join(dir, "file.txt"), "one\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "first");
  git("tag", "v2.3.4");
  fs.writeFileSync(path.join(dir, "file.txt"), "two\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "second");
  return dir;
}

test("formatGitVersion formats tag, described, and untagged output", () => {
  assert.equal(formatGitVersion("v1.2.4"), "1.2.4");
  assert.equal(formatGitVersion("v1.2.4-82-gaed670e0e"), "1.2.4-82-gaed670e0e");
  assert.equal(formatGitVersion("v1.2.4-rc.1-3-gabcdef1"), "1.2.4-rc.1-3-gabcdef1");
  assert.equal(formatGitVersion("aed670e0e"), "0.0.0-sha-aed670e");
  assert.equal(formatGitVersion(""), "");
  assert.equal(formatGitVersion("not a version"), "");
});

test("resolveAppVersion prefers an explicit override, then a stamped package version", () => {
  assert.equal(
    resolveAppVersion({ env: { NETCATTY_APP_VERSION: "9.9.9" }, packageVersion: "1.2.4", rootDir: "/nonexistent" }),
    "9.9.9",
  );
  assert.equal(
    resolveAppVersion({ env: {}, packageVersion: "1.2.4", rootDir: "/nonexistent" }),
    "1.2.4",
  );
});

test("resolveAppVersion derives a version from the git tag when package.json is 0.0.0", (t) => {
  if (!hasGit()) {
    t.skip("git is not available");
    return;
  }
  const dir = createGitCheckout(t);
  const version = resolveAppVersion({ env: {}, packageVersion: "0.0.0", rootDir: dir });
  assert.match(version, /^2\.3\.4-1-g[0-9a-f]+$/);
});

test("resolveAppVersion falls back to 0.0.0 outside a git checkout", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-no-git-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(resolveAppVersion({ env: {}, packageVersion: "0.0.0", rootDir: dir }), "0.0.0");
});

test("resolveRuntimeAppVersion only derives versions in web service mode", (t) => {
  const dir = createGitCheckout(t);
  const app = () => ({
    getVersion: () => "0.0.0",
    getAppPath: () => dir,
  });
  assert.equal(resolveRuntimeAppVersion(app(), {}), "0.0.0");
  assert.match(
    resolveRuntimeAppVersion(app(), { NETCATTY_WEB: "1" }),
    /^2\.3\.4-1-g[0-9a-f]+$/,
  );
  assert.equal(
    resolveRuntimeAppVersion(
      { getVersion: () => "1.0.0", getAppPath: () => dir },
      { NETCATTY_WEB: "1" },
    ),
    "1.0.0",
  );
});
