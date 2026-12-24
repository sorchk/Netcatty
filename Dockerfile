# syntax=docker/dockerfile:1
#
# Netcatty web service image.
#
# The image runs the Electron main process as a web service (NETCATTY_WEB=1):
# the browser UI is served from /app/dist and every SSH/SFTP/port-forward
# operation runs inside the container. Build both linux/amd64 and linux/arm64
# with scripts/build-docker.sh.

ARG NODE_VERSION=22

# ---------------------------------------------------------------------------
# Builder: install dependencies and build the browser bundle.
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS builder

ENV DEBIAN_FRONTEND=noninteractive

# Toolchain for native modules rebuilt during npm ci (node-pty, sqlite3,
# @serialport/bindings-cpp).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# npm workspaces and file: dependencies need these manifests before npm ci;
# the root postinstall also runs scripts/patch-*.cjs.
COPY package.json package-lock.json .npmrc ./
COPY patches ./patches
COPY scripts ./scripts
COPY lib ./lib
COPY packages ./packages
COPY examples ./examples

# postinstall rebuilds native modules against Electron. The electron package
# has no install script and downloads its binary on first require, so fetch it
# now: the runtime image must not need network access to start.
RUN npm ci --no-audit --no-fund \
  && node node_modules/electron/install.js

COPY . .

# Builds public/web-preload.js, the plugin packages, Monaco assets and the
# Vite bundle (dist/, including dist/web.html).
RUN npm run build:web

# Drop devDependencies (bundlers, type definitions, test tooling) from the
# runtime image. electron itself is a devDependency, so keep its directory.
RUN cp -a node_modules/electron /tmp/electron-pkg \
  && npm prune --omit=dev --no-audit --no-fund \
  && cp -a /tmp/electron-pkg node_modules/electron

# The image only runs on Linux glibc, so drop optional packages and prebuilt
# binaries for Windows/macOS, other CPUs and musl (the Debian base is glibc).
# The web image also drops the external coding-agent SDKs/CLIs and Fig
# completion specs; the built-in Catty AI is bundled into the renderer.
RUN node scripts/prune-runtime-platform.cjs --web

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive

# Electron/Chromium shared libraries. Web mode starts Chromium on the headless
# Ozone platform, so no X server (or Xvfb) is required in the image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       libgtk-3-0 libnotify4 libnss3 libxss1 libxtst6 xdg-utils \
       libatspi2.0-0 libuuid1 libsecret-1-0 libgbm1 libasound2 \
       libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 \
       libxfixes3 libxrandr2 libpango-1.0-0 libcairo2 libatk1.0-0 \
       libatk-bridge2.0-0 libglib2.0-0 libx11-xcb1 libxcb-dri3-0 \
       libxshmfence1 libxi6 libxcursor1 libxinerama1 libfontconfig1 \
       libfreetype6 libdbus-1-3 libudev1 libavahi-client3 fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

# Electron writes its Chromium profile and safeStorage state under HOME.
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin netcatty \
  && install -d -o netcatty -g netcatty /home/netcatty/.config

WORKDIR /app

COPY --from=builder --chown=netcatty:netcatty /app /app

ENV HOME=/home/netcatty \
    NETCATTY_WEB=1 \
    NETCATTY_WEB_HOST=0.0.0.0 \
    NETCATTY_WEB_PORT=8787 \
    NETCATTY_WEB_STATIC_DIR=/app/dist \
    NETCATTY_NO_SANDBOX=1 \
    XDG_RUNTIME_DIR=/tmp/xdg-runtime

# Chromium's setuid sandbox helper is not usable inside the image, and the
# container boundary already isolates the process. Override with
# NETCATTY_NO_SANDBOX=0 only if you provide a working sandbox.
RUN mkdir -p /tmp/xdg-runtime \
  && chown netcatty:netcatty /tmp/xdg-runtime

USER netcatty

EXPOSE 8787
# The unpackaged app profile is ~/.config/Netcatty Dev/dev.
VOLUME ["/home/netcatty/.config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "const p=process.env.NETCATTY_WEB_PORT||8787;fetch('http://127.0.0.1:'+p+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# launch.cjs forwards SIGTERM to Electron. Sessions live in memory, so
# `docker stop` signs everyone out.
CMD ["node", "electron/launch.cjs"]
