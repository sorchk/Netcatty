#!/usr/bin/env bash
# Package Netcatty as a headless Electron web-service bundle for Linux.

set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

log() {
  printf '[package-web-service] %s\n' "$*" >&2
}

die() {
  printf '[package-web-service] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat >&2 <<'EOF'
Usage: scripts/package-web-service.sh [--arch arm64|amd64] [--skip-build]

Package Netcatty as a headless Electron web service. The bundle contains:
  bin/netcatty-web-service   launcher (web mode + headless Chromium flags)
  app/                       unpacked Electron application
  systemd/netcatty-web.service
  README.md

Options:
  --arch arm64|amd64   Target architecture. Defaults to the current host.
                       amd64 is passed to electron-builder as x64.
  --skip-build         Skip native module preparation and `npm run build`.

Native modules are compiled for the target architecture, so run this on a
matching host: arm64 on aarch64 and amd64 on x86_64. For example:
  scripts/package-web-service.sh --arch arm64

Outputs:
  release/netcatty-web-service-linux-<arch>.tar.gz
  release/netcatty-web-service-linux-<arch>/
EOF
}

target_arch=""
skip_build=0

while (($#)); do
  case "$1" in
    --arch)
      (($# >= 2)) || die "--arch requires a value"
      target_arch="$2"
      shift 2
      ;;
    --arch=*)
      target_arch="${1#*=}"
      shift
      ;;
    --skip-build)
      skip_build=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1 (try --help)"
      ;;
  esac
done

[[ "$(uname -s)" == "Linux" ]] || die "Linux packaging must run on Linux"

case "$(uname -m)" in
  aarch64|arm64) host_arch="arm64" ;;
  x86_64|amd64) host_arch="x64" ;;
  *) die "unsupported host architecture: $(uname -m)" ;;
esac

if [[ -z "$target_arch" ]]; then
  target_arch="$host_arch"
fi

case "$target_arch" in
  arm64|aarch64)
    target_arch="arm64"
    builder_arch="arm64"
    ;;
  amd64|x64|x86_64)
    target_arch="amd64"
    builder_arch="x64"
    ;;
  *)
    die "unsupported target architecture: $target_arch (use arm64 or amd64)"
    ;;
esac

if [[ "$host_arch" != "$builder_arch" ]]; then
  die "linux-$target_arch packaging requires a $builder_arch host (current: $(uname -m)). Native node-pty and serialport modules must be built on the target architecture."
fi

[[ -x node_modules/.bin/electron-builder ]] || die "node_modules/electron-builder not found; run npm ci first"
command -v tar >/dev/null 2>&1 || die "tar is required"

version="$(node - <<'NODE'
const pkg = require("./package.json");
const { resolveAppVersion } = require("./electron/appVersion.cjs");
process.stdout.write(
  resolveAppVersion({ rootDir: process.cwd(), packageVersion: pkg.version }),
);
NODE
)"
[[ -n "$version" ]] || version="0.0.0"

log "Packaging linux-$target_arch (electron-builder arch: $builder_arch, version: $version)"

if (( skip_build == 0 )); then
  log "Preparing native modules for linux-$builder_arch"
  npm_config_arch="$builder_arch" npm_config_target_arch="$builder_arch" \
    bash scripts/ensure-node-pty-linux.sh prepare "$builder_arch"

  log "Building renderer and preload bundles"
  npm_config_arch="$builder_arch" npm_config_target_arch="$builder_arch" npm run build
else
  log "Skipping native preparation and build (--skip-build)"
  [[ -f dist/web.html ]] || die "dist/web.html is missing; run without --skip-build"
fi

build_root="$ROOT/build/web-service/$builder_arch"
release_dir="$ROOT/release/netcatty-web-service-linux-$target_arch"
tarball="$release_dir.tar.gz"
mkdir -p "$ROOT/build/web-service"
stage_parent="$(mktemp -d "$ROOT/build/web-service/stage-${target_arch}.XXXXXX")"
trap 'rm -rf -- "$stage_parent"' EXIT

rm -rf -- "$build_root"
mkdir -p "$build_root"

log "Building unpacked Electron application"
NODE_OPTIONS=--disable-warning=DEP0190 \
ELECTRON_BUILDER_PUBLISH=never \
npm_config_arch="$builder_arch" \
npm_config_target_arch="$builder_arch" \
  npx electron-builder --config electron-builder.config.cjs --linux "--$builder_arch" --dir --publish=never \
    -c.directories.output="$build_root" \
    -c.extraMetadata.version="$version"

app_dir=""
for candidate in "$build_root"/*-unpacked; do
  if [[ -d "$candidate" ]]; then
    app_dir="$candidate"
    break
  fi
done
[[ -n "$app_dir" ]] || die "electron-builder output not found in $build_root"
[[ -x "$app_dir/netcatty" ]] || die "packaged Netcatty executable not found at $app_dir/netcatty"

package_dir="$stage_parent/netcatty-web-service"
mkdir -p "$package_dir/bin" "$package_dir/systemd"
mv "$app_dir" "$package_dir/app"
chmod 755 "$package_dir/app/netcatty"

cat > "$package_dir/bin/netcatty-web-service" <<'LAUNCHER'
#!/usr/bin/env bash
# Launch the packaged Netcatty application as a headless web service.

set -euo pipefail

BIN_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_ROOT="$(cd -- "$BIN_DIR/.." && pwd)"
APP_BIN="$PACKAGE_ROOT/app/netcatty"

if [[ ! -x "$APP_BIN" ]]; then
  echo "[netcatty-web-service] packaged app not found: $APP_BIN" >&2
  exit 1
fi

export NETCATTY_WEB=1

# Ignore an inherited address from a previous boot or a screen session when its
# Unix socket no longer exists.
session_bus_address_usable() {
  local address="$1"
  local entry
  local socket_path
  local -a entries

  IFS=';' read -r -a entries <<< "$address"
  for entry in "${entries[@]}"; do
    case "$entry" in
      unix:path=*)
        socket_path="${entry#unix:path=}"
        socket_path="${socket_path%%,*}"
        [[ -S "$socket_path" ]] && return 0
        ;;
      *)
        return 0
        ;;
    esac
  done
  return 1
}

bus_address="${DBUS_SESSION_BUS_ADDRESS:-}"
if [[ -n "$bus_address" ]] && ! session_bus_address_usable "$bus_address"; then
  echo "[netcatty-web-service] warning: ignoring stale DBUS_SESSION_BUS_ADDRESS" >&2
  bus_address=""
fi

# Systemd user units and non-interactive shells often lack the session bus
# address. Find the standard per-user bus or the local wrapper's address file.
if [[ -z "$bus_address" ]]; then
  runtime_dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  if [[ -S "$runtime_dir/bus" ]]; then
    bus_address="unix:path=$runtime_dir/bus"
  elif [[ -r "$runtime_dir/dbus-session-address" ]]; then
    session_bus_address="$(<"$runtime_dir/dbus-session-address")"
    if [[ -n "$session_bus_address" ]] && session_bus_address_usable "$session_bus_address"; then
      bus_address="$session_bus_address"
    fi
  fi
fi

if [[ -n "$bus_address" ]]; then
  export DBUS_SESSION_BUS_ADDRESS="$bus_address"
else
  echo "[netcatty-web-service] warning: no usable session D-Bus address found; credential protection may be unavailable" >&2
fi

unset ELECTRON_RUN_AS_NODE

# Keep the same NODE_OPTIONS sanitation as electron/launchEnv.cjs.
if [[ -n "${NODE_OPTIONS:-}" ]]; then
  read -r -a node_options <<< "$NODE_OPTIONS"
  filtered_node_options=()
  for option in "${node_options[@]}"; do
    [[ "$option" == "--openssl-legacy-provider" ]] || filtered_node_options+=("$option")
  done
  if (( ${#filtered_node_options[@]} )); then
    export NODE_OPTIONS="${filtered_node_options[*]}"
  else
    unset NODE_OPTIONS
  fi
fi

electron_args=(
  --ozone-platform=headless
  --disable-gpu
  --in-process-gpu
  --disable-dev-shm-usage
)
if [[ "${NETCATTY_NO_SANDBOX:-}" == "1" ]]; then
  electron_args+=(--no-sandbox)
fi

exec "$APP_BIN" "${electron_args[@]}" "$@"
LAUNCHER
chmod 755 "$package_dir/bin/netcatty-web-service"

cat > "$package_dir/systemd/netcatty-web.service" <<'UNIT'
[Unit]
Description=Netcatty web service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/netcatty-web-service
ExecStart=%h/netcatty-web-service/bin/netcatty-web-service
Environment=NETCATTY_WEB_HOST=127.0.0.1
Environment=NETCATTY_WEB_PORT=8787
Environment=NETCATTY_WEB_REQUIRE_ENCRYPTION=1
# Optional stable access token file (uncomment and create the file):
# Environment=NETCATTY_WEB_TOKEN_FILE=%h/.config/netcatty-web.token
# Optional when Chromium's sandbox is unavailable:
# Environment=NETCATTY_NO_SANDBOX=1
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT

cat > "$package_dir/README.md" <<EOF
# Netcatty Web Service (linux-${target_arch})

This bundle runs Netcatty as a headless Electron web service. It was built
from version ${version}.

## Requirements

- A running user session D-Bus with an unlocked Secret Service (gnome-keyring
  or equivalent) for credential protection.
- Write access to Electron's user-data directory (normally
  \`~/.config/Netcatty\`).

## Quick test (foreground)

Stop any other Netcatty instance that uses the same user-data directory first;
the app enforces a single-instance lock. To test beside a running instance, set
an isolated \`XDG_CONFIG_HOME\` and a different \`NETCATTY_WEB_PORT\`.

\`\`\`bash
tar -xzf netcatty-web-service-linux-${target_arch}.tar.gz -C ~
cd ~/netcatty-web-service
export NETCATTY_WEB_TOKEN='choose-a-long-random-token'
export NETCATTY_WEB_REQUIRE_ENCRYPTION=1
# Optional side-by-side test:
# export XDG_CONFIG_HOME="\$HOME/.config/netcatty-web-service-test"
# export NETCATTY_WEB_PORT=8788
./bin/netcatty-web-service
\`\`\`

Open \`http://127.0.0.1:8787\` and log in with the token. Without
\`NETCATTY_WEB_TOKEN\`, the service prints a generated token in its log. Set
\`NETCATTY_WEB_HOST\` and \`NETCATTY_WEB_PORT\` to change the listen address.

## Run in the background (systemd user unit)

Extract the tarball so this directory is at \`~/netcatty-web-service\`, then:

\`\`\`bash
install -Dm644 ~/netcatty-web-service/systemd/netcatty-web.service \\
  ~/.config/systemd/user/netcatty-web.service
systemctl --user daemon-reload
systemctl --user enable --now netcatty-web.service
journalctl --user -u netcatty-web.service -f
\`\`\`

If the bundle is not at \`~/netcatty-web-service\`, update
\`WorkingDirectory\` and \`ExecStart\` in the unit file.
EOF

mkdir -p "$ROOT/release"
rm -rf -- "$release_dir" "$tarball"
tar -czf "$tarball" -C "$stage_parent" netcatty-web-service
mv "$package_dir" "$release_dir"

log "Created $tarball"
log "Created $release_dir"
