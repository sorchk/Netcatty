import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const entryPoint = path.join(rootDir, "electron", "preload.cjs");
const aliasDir = path.join(rootDir, "web", "shims", "electron.ts");
const outfile = path.join(rootDir, "public", "web-preload.js");

await build({
  entryPoints: [entryPoint],
  bundle: true, format: "iife", platform: "browser", target: "es2022",
  outfile,
  alias: { electron: aliasDir },
  define: { "process.env.NETCATTY_WEB": '"1"' },
  logLevel: "info",
});
