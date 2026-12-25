"use strict";

const { execFileSync } = require("node:child_process");

/**
 * The repository keeps package.json at 0.0.0; release CI stamps the real
 * version (`npm pkg set version=...`) before packaging. Web-service builds
 * (source checkout, Docker image, single-file binary) do not go through that
 * job, so derive a displayable version from the nearest version tag instead.
 */

const PLACEHOLDER_VERSION = "0.0.0";
const gitVersionCache = new Map();

function isRealVersion(value) {
  return typeof value === "string" && value.trim() !== "" && value.trim() !== PLACEHOLDER_VERSION;
}

/**
 * Turn `git describe --tags --always --match "v[0-9]*"` output into a semver
 * string: v1.2.4 -> 1.2.4, v1.2.4-82-gaed670e0e -> 1.2.4-82-gaed670e0e,
 * bare sha (no version tag yet) -> 0.0.0-sha-<sha> (the CI convention).
 */
function formatGitVersion(described) {
  const raw = typeof described === "string" ? described.trim() : "";
  if (!raw) return "";
  const tagged = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:-(\d+)-g([0-9a-f]{4,}))?$/.exec(raw);
  if (tagged) {
    return tagged[2] ? `${tagged[1]}-${tagged[2]}-g${tagged[3]}` : tagged[1];
  }
  if (/^[0-9a-f]{4,}$/.test(raw)) {
    return `${PLACEHOLDER_VERSION}-sha-${raw.slice(0, 7)}`;
  }
  return "";
}

function gitDescribeVersion(rootDir) {
  if (!rootDir || typeof rootDir !== "string") return "";
  if (gitVersionCache.has(rootDir)) return gitVersionCache.get(rootDir);
  let version = "";
  try {
    const described = execFileSync(
      "git",
      ["describe", "--tags", "--always", "--match", "v[0-9]*"],
      { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 },
    );
    version = formatGitVersion(described);
  } catch {
    // Not a git checkout (packaged app, container image, source tarball) or
    // git is unavailable; fall back to the package version.
  }
  gitVersionCache.set(rootDir, version);
  return version;
}

/**
 * Version shown in Settings and reported to plugin/runtime consumers.
 *
 * Precedence: NETCATTY_APP_VERSION override -> stamped package.json version
 * (release builds) -> git tag description (source builds) -> package version.
 */
function resolveAppVersion(options = {}) {
  const env = options.env || process.env;
  const override =
    typeof env.NETCATTY_APP_VERSION === "string" ? env.NETCATTY_APP_VERSION.trim() : "";
  if (isRealVersion(override)) return override;

  const packageVersion =
    typeof options.packageVersion === "string" ? options.packageVersion.trim() : "";
  if (isRealVersion(packageVersion)) return packageVersion;

  const gitVersion = gitDescribeVersion(options.rootDir);
  if (gitVersion) return gitVersion;

  return packageVersion || PLACEHOLDER_VERSION;
}

/**
 * Version for the running process: desktop dev keeps Electron's placeholder
 * 0.0.0 (so electron-updater stays disabled), while web service mode resolves
 * the git-derived version from a source checkout.
 */
function resolveRuntimeAppVersion(app, env = process.env) {
  const packageVersion = typeof app?.getVersion === "function" ? app.getVersion() : "";
  if (env.NETCATTY_WEB !== "1" || isRealVersion(packageVersion)) {
    return packageVersion || PLACEHOLDER_VERSION;
  }
  const rootDir = typeof app?.getAppPath === "function" ? app.getAppPath() : undefined;
  return resolveAppVersion({ packageVersion, rootDir, env });
}

module.exports = {
  PLACEHOLDER_VERSION,
  formatGitVersion,
  gitDescribeVersion,
  resolveAppVersion,
  resolveRuntimeAppVersion,
};
