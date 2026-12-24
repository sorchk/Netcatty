import { build } from "esbuild";
import path from "node:path";
await build({
  entryPoints: ["electron/preload.cjs"],
  bundle: true, format: "iife", platform: "browser", target: "es2022",
  outfile: "public/web-preload.js",
  alias: { electron: path.resolve("web/shims/electron.ts") },
  define: { "process.env.NETCATTY_WEB": '"1"' },
  logLevel: "info",
});
