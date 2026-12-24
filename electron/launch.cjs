const { spawn } = require("node:child_process");
const electronPath = require("electron"); // returns binary path
const { applyElectronLaunchEnv } = require("./launchEnv.cjs");

const env = applyElectronLaunchEnv(process.env);

const args = ["."];
// Web mode never shows a window. Chromium's headless Ozone platform lets
// Electron start on Linux hosts without an X server, so no Xvfb is needed.
const isLinuxWeb = process.env.NETCATTY_WEB === "1" && process.platform === "linux";
if (isLinuxWeb) {
  args.push("--ozone-platform=headless");
}
// Chromium checks the SUID sandbox helper before the app script runs, so the
// switch has to be on the command line. app.commandLine is too late in
// containers where chrome-sandbox is not owned by root.
if (process.env.NETCATTY_NO_SANDBOX === "1") {
  args.push("--no-sandbox");
}
if (process.env.NETCATTY_NO_SANDBOX === "1" || isLinuxWeb) {
  // A container has no usable GPU and often a small /dev/shm. Disabling the
  // GPU and running the GPU service in-process keeps Chromium alive in
  // environments where a separate GPU process cannot launch (containers,
  // emulated builds); a disk-backed shared memory file avoids /dev/shm limits.
  args.push(
    "--disable-gpu",
    "--in-process-gpu",
    "--disable-dev-shm-usage",
  );
}

const child = spawn(electronPath, args, { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));

// Forward SIGINT/SIGTERM to the Electron child process so Ctrl+C works
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (!child.killed) {
      child.kill(sig);
    }
  });
}
