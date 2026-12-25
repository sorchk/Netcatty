# Web Service Mode

Netcatty can run as a web service: the Electron main process runs as a
long-lived service on a Linux host, and browsers load the existing React UI over
HTTP and WebSocket. SSH, SFTP, port forwarding and vault operations are executed
by the server's Electron process, so the browser is only the UI and the
"local" machine is the server, not the computer running the browser.

Web mode does not open a visible window. On Linux it starts Chromium on the
headless Ozone platform, so it runs without an X server or Xvfb (see
[Run](#run)). Web mode is the desktop application served as a service for a
single operator; it is not a multi-user server. See
[Limitations](#limitations).

## Requirements

- Node.js 22 or newer and npm (see `engines` in `package.json`) to build or run from source.
- A Linux host. The `npm run start:web` path runs Electron; the single-file
  binary does not need Electron, Chromium or a display server.
- A C/C++ build toolchain if `npm install` needs to rebuild native modules
  (`node-pty`).
- A TLS-terminating reverse proxy such as nginx or Caddy for any non-loopback
  access. The server itself speaks plain HTTP.

## Install and build

```bash
npm install
npm run build:web
```

`npm run build:web` builds the browser preload bundle
(`public/web-preload.js`), the plugin packages, the Monaco assets and the Vite
production bundle into `dist/` (including `dist/web.html`). `dist/` is the
default `NETCATTY_WEB_STATIC_DIR`.

The desktop build (`npm run build`) also builds the web preload as part of its
`prebuild` step, but the desktop output is unchanged.

## Run

```bash
NETCATTY_WEB_TOKEN='choose-a-long-random-token' npm run start:web
```

`npm run start:web` sets `NETCATTY_WEB=1` and launches Electron through
`electron/launch.cjs`, which adds `--ozone-platform=headless` on Linux so no
display server is needed.

On startup the server prints the URL it is listening on:

```
[Web] Netcatty web UI: http://127.0.0.1:8787
```

If neither `NETCATTY_WEB_TOKEN` (non-empty) nor `NETCATTY_WEB_TOKEN_FILE` is set, a random
token (24 random bytes, base64url) is generated and printed once:

```
[Web] Generated access token: <token>
```

Treat that line as a secret: anyone who can read the service log can sign in.
When the token comes from `NETCATTY_WEB_TOKEN` or a token file, it is not
printed.

Open the URL in a browser, sign in with the token, and the UI loads. Stop the
service with Ctrl+C or SIGTERM; the server closes its sockets and exits.

## Single-file Linux binary

For a Linux deployment without Electron, Chromium, Xvfb or the project
`node_modules`, package a self-contained binary on the target architecture:

```bash
npm install
npm run package:web-binary
```

The command runs `npm run build:web`, stages the production runtime files plus
pruned Linux `node_modules`, embeds them into the Node.js runtime as a Node SEA
asset, and writes `build/web-binary/netcatty-web-linux-<arch>`. The resulting
file includes the Node.js runtime and all JavaScript/native runtime
dependencies; it does not include Electron/Chromium or external AI agent SDKs.
The binary is built for the architecture of the machine that packages it
(`arm64` or `x64`); use a matching Linux machine or container to build another
architecture. Pass `--skip-build` to reuse an existing `dist/` build.

Run it directly:

```bash
NETCATTY_WEB_TOKEN='choose-a-long-random-token' ./build/web-binary/netcatty-web-linux-arm64
```

On first run the binary extracts its runtime into
`${NETCATTY_WEB_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/netcatty-web}/<version>-<id>-linux-<arch>/`
and starts the web service. All configuration variables in
[Configuration](#configuration) still apply, including `NETCATTY_WEB_DATA_DIR`,
`NETCATTY_WEB_PORT` and `NETCATTY_WEB_STATIC_DIR`. Subsequent starts reuse the
extracted runtime. A systemd unit can point `ExecStart` at the binary directly.

## Docker

The `Dockerfile` at the repository root packages the web service. The image
runs the Electron main process in web mode as the unprivileged `netcatty` user
(uid 10001), sets `NETCATTY_WEB=1`, `NETCATTY_WEB_HOST=0.0.0.0`,
`NETCATTY_WEB_PORT=8787` and `NETCATTY_WEB_STATIC_DIR=/app/dist`, and disables
the Chromium sandbox with `NETCATTY_NO_SANDBOX=1` (the container boundary is
the isolation; it also disables the GPU and runs it in-process, and uses a
disk-backed `/dev/shm`). Electron starts on the headless Ozone platform, so the
image needs no X server or Xvfb. Runtime dependencies are pruned to Linux
glibc: optional packages and prebuilt binaries for Windows, macOS, other CPUs
and musl are removed by `scripts/prune-runtime-platform.cjs` during the build.
The same step (`--web`) removes the external coding-agent SDKs/CLIs (Claude
Code, Codex, Copilot, Cursor, CodeBuddy, OpenCode) and the Fig completion
specs. The built-in Catty AI is bundled into the renderer and stays available.
Override any environment variable with `-e`.

Build linux/amd64 and linux/arm64 images with the helper script:

```bash
scripts/build-docker.sh                       # both platforms, per-arch local tags
scripts/build-docker.sh --push --tag 1.0.0    # multi-arch manifest in a registry
```

`--load` can only load one platform at a time, so without `--push` the script
loads `netcatty-web:<tag>-amd64` and `netcatty-web:<tag>-arm64`. Building a
non-native platform needs QEMU emulation:
`docker run --privileged --rm tonistiigi/binfmt --install all`.

`docker-compose.yml` is a working example: it binds the port to loopback, reads
the token from `.env`, keeps `/home/netcatty/.config` in a named
volume, and gives Chromium 256 MiB of shared memory.

```bash
printf 'NETCATTY_WEB_TOKEN=%s\n' "$(openssl rand -base64 32)" > .env
docker compose up -d --build
```

Sessions live in memory, so restarting the container signs everyone out. Behind
a reverse proxy, preserve the `Host` header and set `X-Forwarded-Proto` as
described above. Vault secrets fall back to `basic_text` unless the container
has a Secret Service; set `NETCATTY_WEB_REQUIRE_ENCRYPTION=1` to refuse to
start instead.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NETCATTY_WEB` | unset | Set to `1` to start web service mode instead of the desktop UI. `npm run start:web` sets it. |
| `NETCATTY_WEB_HOST` | `127.0.0.1` | Address to bind. Keep the default and use a reverse proxy. |
| `NETCATTY_WEB_PORT` | `8787` | TCP port to listen on. |
| `NETCATTY_WEB_TOKEN` | unset | Access token. When non-empty it takes precedence over `NETCATTY_WEB_TOKEN_FILE`. |
| `NETCATTY_WEB_TOKEN_FILE` | unset | Path to a file containing the access token. The file is read and trimmed at startup; an empty file aborts startup. Used only when `NETCATTY_WEB_TOKEN` is unset or empty. |
| `NETCATTY_WEB_STATIC_DIR` | `<repo>/dist` | Directory containing the built browser UI (`web.html` and assets). |
| `NETCATTY_WEB_REQUIRE_ENCRYPTION` | unset | Set to `1` to refuse to start when Electron `safeStorage` encryption is unavailable. Without it, a warning is printed and credentials fall back to `basic_text`. |

`NETCATTY_WEB_REQUIRE_ENCRYPTION=1` matters on headless servers: without a
Secret Service (gnome-keyring or libsecret), Electron's `safeStorage` uses
`basic_text`, which is obfuscation rather than real encryption. The warning
looks like:

```
[Web] safeStorage unavailable; vault secrets will use basic_text
```

If Electron's Chromium sandbox cannot start (for example in some containers),
the existing `NETCATTY_NO_SANDBOX=1` switch disables it. Prefer running as an
unprivileged user with the sandbox enabled.

## Login and sessions

- `GET /login` renders the token form. Every other route (static files and the
  `/ws` WebSocket upgrade) requires a valid session; unauthenticated page
  requests are redirected to `/login`.
- `POST /login` compares the submitted token with the configured token using
  SHA-256 and a constant-time comparison. A wrong token returns `401`. A
  correct token creates a random 256-bit session and redirects to `/` with the
  `netcatty_web_session` cookie: `HttpOnly; SameSite=Lax; Path=/`, valid for 12
  hours on the server. The cookie also gets `Secure` when the reverse proxy sends
  `X-Forwarded-Proto: https`; the server itself listens on plain HTTP.
- Failed logins are rate limited per source IP: 10 failures within 5 minutes
  block further login attempts with `403` until the window passes. A successful
  login clears the counter. Behind a reverse proxy every request comes from the
  proxy address, so the limit applies to all clients together.
- Sessions are kept in memory. Restarting the service signs everyone out.
- `/ws` accepts a WebSocket upgrade only with a valid session cookie. If the
  browser sends an `Origin` header, it must match `http://<Host>` or
  `https://<Host>`; a mismatch returns `403`. The reverse proxy must preserve
  the browser's `Host` header and set `X-Forwarded-Proto`.
- The server pings every WebSocket client every 30 seconds and terminates a
  connection that does not answer with a pong. A dead connection is detected
  on the next ping tick, so it is dropped within about 30-60 seconds.

## Session lifecycle

Each browser tab opens one WebSocket connection. Closing the tab (or refreshing
the page) closes that WebSocket, destroys the tab's virtual renderer and ends
the SSH/SFTP/port-forward sessions owned by that tab. Other tabs keep their own
sessions. Refreshing keeps the login cookie, so you stay signed in, but the
previous tab's sessions are gone: reconnect or reopen them. There is no session
restore across refreshes. The server process keeps running when the last tab
closes.

## Reverse proxy

Terminate TLS at a reverse proxy and keep the backend on `127.0.0.1`. Do not
expose `NETCATTY_WEB_PORT` directly to untrusted networks: the backend is plain
HTTP and the login cookie and terminal traffic would be unencrypted.

### nginx

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name netcatty.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    http2 on;  # use `listen 443 ssl http2;` on nginx before 1.25.1
    server_name netcatty.example.com;

    ssl_certificate     /etc/letsencrypt/live/netcatty.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/netcatty.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
    }
}
```

`Host $host` omits the port; on a non-standard port use `$http_host` instead so
the forwarded `Host` matches the browser's `Origin`. If nginx rewrites `Host`
to the upstream address, the WebSocket Origin check rejects the upgrade with
`403`.

### Caddy

```caddy
netcatty.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Caddy obtains a certificate automatically, forwards WebSocket upgrades,
preserves the `Host` header and sets `X-Forwarded-Proto` by default. Use
`tls internal` for a private CA.

## systemd

Example unit for a source checkout in `/opt/netcatty`, using a token file:

```ini
[Unit]
Description=Netcatty web service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=netcatty
Group=netcatty
WorkingDirectory=/opt/netcatty
Environment=NETCATTY_WEB=1
Environment=NETCATTY_WEB_HOST=127.0.0.1
Environment=NETCATTY_WEB_PORT=8787
Environment=NETCATTY_WEB_TOKEN_FILE=/etc/netcatty/web-token
ExecStart=/opt/netcatty/node_modules/electron/dist/electron /opt/netcatty --ozone-platform=headless
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Prepare the token file so only the service user can read it:

```bash
sudo install -d -m 700 /etc/netcatty
printf '%s' 'choose-a-long-random-token' | sudo tee /etc/netcatty/web-token >/dev/null
sudo chmod 600 /etc/netcatty/web-token
sudo chown netcatty:netcatty /etc/netcatty/web-token
```

`--ozone-platform=headless` is what lets Electron start without an X server.
On a host with a display the switch can be omitted, though web mode never shows
a window anyway.

The Electron binary ships in `node_modules/electron/dist/electron` after
`npm install`. Make sure the service user can write its Electron user-data
profile directory; Electron keeps its `safeStorage` state and Chromium data
there.

## Limitations

Web mode reuses the desktop application and degrades desktop-only features:

- No window controls, tray icon, app lock, auto-update, external editor,
  native file dialogs or drag-and-drop of local files.
- No Catty AI chat side panel and no plugin side panels; the plugin host is not
  started in web mode.
- No detached windows or pop-out terminal windows. Settings open as a route in
  the same tab.
- FIDO hardware security keys are not supported in web mode. Use passwords or
  SSH keys.
- Desktop-only settings sections (app lock, file associations, updates,
  auto-launch, tray) are hidden.
- SFTP downloads have no save dialog: files and directories are downloaded into
  the local SFTP pane's current directory on the server. Browser uploads still
  use the browser's file picker.
- The vault and settings are stored in the browser's `localStorage` for the
  origin you use, as in the desktop renderer, so a different browser or origin
  has its own vault. Sensitive vault fields are encrypted through the server's
  Electron `safeStorage` when it is available.
- No session restore: refreshing a tab ends that tab's sessions.
- This is the desktop application run as a service for one operator, not a
  multi-user server. There is no per-user isolation; every connected browser
  shares the same server process and broadcast events.

## Security notes

- Default bind address is `127.0.0.1`. Put a TLS reverse proxy in front and do
  not expose the backend port directly.
- The access token is submitted in the `POST /login` body, not in a URL. Set it
  through the environment or a mode-600 token file; avoid committing it.
- Session cookies are `HttpOnly` and `SameSite=Lax`, and become `Secure` when
  the reverse proxy sends `X-Forwarded-Proto: https`. Set it in your proxy so
  this takes effect.
- WebSocket upgrades require a session cookie; when the browser sends an
  `Origin` header it must match the request `Host`.
- Static files are resolved inside `NETCATTY_WEB_STATIC_DIR`; `..`, null bytes
  and encoded traversal attempts are rejected, and static routes require a
  session.
- Inbound WebSocket frames (client to server) are capped at 64 MiB, login
  bodies at 16 KiB, and dead connections are dropped by the 30-second heartbeat.
- Sessions and login failure counters live in memory. A restart signs everyone
  out and clears the rate-limit counters. There is no logout endpoint.

## Troubleshooting

- `Missing X server or $DISPLAY`: web mode was not started through
  `electron/launch.cjs` (or launched without `--ozone-platform=headless` on
  Linux). Use `npm run start:web`, the Docker image, or add the switch to a
  direct Electron launch.
- `[Web] safeStorage unavailable; vault secrets will use basic_text`: install a
  Secret Service such as gnome-keyring/libsecret, or set
  `NETCATTY_WEB_REQUIRE_ENCRYPTION=1` to refuse to start instead.
- WebSocket upgrade returns `403`: the proxy changed `Host` or the browser's
  `Origin` does not match. Preserve `Host` and set `X-Forwarded-Proto`.
- Login returns `403` after several wrong tokens: wait five minutes for the
  rate-limit window to pass.
- `listen EADDRINUSE`: choose another `NETCATTY_WEB_PORT`.
- `Failed to start web mode`: check the logged error; the process exits with
  status 1 when startup fails (for example a missing or empty token file).
