#!/usr/bin/env bash
#
# Build the Netcatty web-service image for linux/amd64 and linux/arm64.
#
# Usage:
#   scripts/build-docker.sh                    build both platforms, load per-arch tags
#   scripts/build-docker.sh --push             build and push a multi-arch manifest
#   scripts/build-docker.sh --platform linux/arm64
#   scripts/build-docker.sh --tag 1.2.3 --no-cache
#
# Options:
#   --platform LIST   Comma-separated platforms (default: linux/amd64,linux/arm64)
#   --image NAME      Image repository (default: netcatty-web, or env IMAGE)
#   --tag TAG         Image tag (default: latest, or env TAG)
#   --push            Push a multi-arch manifest instead of loading images locally
#   --no-cache        Pass --no-cache to the build
#   -h, --help        Show this help
#
# Building a non-native platform needs QEMU emulation:
#   docker run --privileged --rm tonistiigi/binfmt --install all
#
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

IMAGE="${IMAGE:-netcatty-web}"
TAG="${TAG:-latest}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
PUSH=0
NO_CACHE=0

usage() {
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --push) PUSH=1 ;;
    --no-cache) NO_CACHE=1 ;;
    --platform)
      [[ $# -ge 2 ]] || { echo "--platform needs a value" >&2; exit 2; }
      PLATFORMS="$2"
      shift
      ;;
    --platform=*) PLATFORMS="${1#*=}" ;;
    --image)
      [[ $# -ge 2 ]] || { echo "--image needs a value" >&2; exit 2; }
      IMAGE="$2"
      shift
      ;;
    --image=*) IMAGE="${1#*=}" ;;
    --tag)
      [[ $# -ge 2 ]] || { echo "--tag needs a value" >&2; exit 2; }
      TAG="$2"
      shift
      ;;
    --tag=*) TAG="${1#*=}" ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is not installed or not on PATH" >&2
  exit 1
fi

if [[ ! -f Dockerfile ]]; then
  echo "error: Dockerfile not found in $(pwd)" >&2
  exit 1
fi

BUILDX=0
if docker buildx version >/dev/null 2>&1; then
  BUILDX=1
fi

CACHE_ARGS=()
if [[ "$NO_CACHE" == 1 ]]; then
  CACHE_ARGS+=(--no-cache)
fi

IFS=',' read -r -a PLATFORM_LIST <<< "$PLATFORMS"
if [[ ${#PLATFORM_LIST[@]} -eq 0 ]]; then
  echo "error: no platforms given" >&2
  exit 2
fi

host_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "amd64" ;;
    aarch64|arm64) echo "arm64" ;;
    armv7l|armv7) echo "arm/v7" ;;
    *) uname -m ;;
  esac
}

if [[ "$PUSH" == 1 ]]; then
  if [[ "$BUILDX" != 1 ]]; then
    echo "error: --push needs docker buildx" >&2
    exit 1
  fi
  echo "Building and pushing $IMAGE:$TAG for $PLATFORMS"
  docker buildx build \
    --platform "$PLATFORMS" \
    -f Dockerfile \
    -t "$IMAGE:$TAG" \
    --push \
    ${CACHE_ARGS[@]+"${CACHE_ARGS[@]}"} \
    .
  echo "Pushed multi-arch image $IMAGE:$TAG ($PLATFORMS)"
  exit 0
fi

if [[ "$BUILDX" == 1 && ${#PLATFORM_LIST[@]} -eq 1 ]]; then
  docker buildx build \
    --platform "${PLATFORM_LIST[0]}" \
    -f Dockerfile \
    -t "$IMAGE:$TAG" \
    --load \
    ${CACHE_ARGS[@]+"${CACHE_ARGS[@]}"} \
    .
  echo "Loaded $IMAGE:$TAG for ${PLATFORM_LIST[0]}"
  exit 0
fi

if [[ "$BUILDX" == 1 && ${#PLATFORM_LIST[@]} -gt 1 ]]; then
  echo "note: --load only supports one platform; loading per-architecture tags."
  echo "      Use --push to publish a single multi-arch manifest."
fi

BUILT=()
for platform in "${PLATFORM_LIST[@]}"; do
  arch="${platform#linux/}"
  arch="${arch//\//-}"
  tag="$IMAGE:$TAG-$arch"
  echo "Building $tag for $platform"
  if [[ "$BUILDX" == 1 ]]; then
    docker buildx build \
      --platform "$platform" \
      -f Dockerfile \
      -t "$tag" \
      --load \
      ${CACHE_ARGS[@]+"${CACHE_ARGS[@]}"} \
      .
  else
    if [[ "$arch" != "$(host_arch)" ]]; then
      echo "error: docker buildx is required to build $platform on $(uname -m)" >&2
      exit 1
    fi
    docker build -f Dockerfile -t "$tag" ${CACHE_ARGS[@]+"${CACHE_ARGS[@]}"} .
  fi
  BUILT+=("$tag")
done

echo
echo "Built images:"
for tag in "${BUILT[@]}"; do
  echo "  $tag"
done
echo
echo "Run one of them with:"
echo "  docker run --rm -p 127.0.0.1:8787:8787 -e NETCATTY_WEB_TOKEN=change-me ${BUILT[0]}"
