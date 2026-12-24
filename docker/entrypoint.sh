#!/bin/sh
# Start a virtual X display, run the given command, and forward SIGTERM.
#
# xvfb-run is not used here: it waits for Xvfb's SIGUSR1 readiness signal,
# which can arrive before its `wait` and then leave the container hanging.
set -eu

DISPLAY_NUMBER="${NETCATTY_WEB_DISPLAY:-:99}"
export DISPLAY="$DISPLAY_NUMBER"

Xvfb "$DISPLAY_NUMBER" -screen 0 1280x1024x24 -nolisten tcp &
XVFB_PID=$!

# Wait for the X socket instead of a signal.
SOCKET="/tmp/.X11-unix/X${DISPLAY_NUMBER#:}"
tries=0
while [ ! -S "$SOCKET" ]; do
  tries=$((tries + 1))
  if [ "$tries" -gt 100 ]; then
    echo "entrypoint: Xvfb did not create $SOCKET" >&2
    kill "$XVFB_PID" 2>/dev/null || true
    exit 1
  fi
  sleep 0.1
done

"$@" &
APP_PID=$!

shutdown() {
  kill -TERM "$APP_PID" 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  kill "$XVFB_PID" 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT

set +e
wait "$APP_PID"
STATUS=$?
set -e

kill "$XVFB_PID" 2>/dev/null || true
exit "$STATUS"
