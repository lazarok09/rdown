#!/usr/bin/env sh
# One-line installer for rdown prebuilt binaries from GitHub Releases.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/lazarok09/rdown/main/install.sh | sh
# Optional env vars:
#   RDOWN_VERSION=v0.1.0          Pin a specific release tag (default: latest)
#   RDOWN_INSTALL_DIR=~/.local/bin Override destination directory

set -eu

REPO="lazarok09/rdown"
INSTALL_DIR="${RDOWN_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${RDOWN_VERSION:-latest}"

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "rdown installer error: required command '$1' not found" >&2
    exit 1
  fi
}

need_cmd curl
need_cmd tar
need_cmd uname

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Linux)
    case "$ARCH" in
      x86_64|amd64) TARGET="x86_64-unknown-linux-gnu" ;;
      aarch64|arm64) TARGET="aarch64-unknown-linux-gnu" ;;
      *) echo "Unsupported Linux architecture: $ARCH" >&2; exit 1 ;;
    esac
    ;;
  Darwin)
    case "$ARCH" in
      arm64|aarch64) TARGET="aarch64-apple-darwin" ;;
      x86_64) TARGET="x86_64-apple-darwin" ;;
      *) echo "Unsupported macOS architecture: $ARCH" >&2; exit 1 ;;
    esac
    ;;
  *)
    echo "Unsupported OS: $OS (build from source with Cargo instead)" >&2
    exit 1
    ;;
esac

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
  ARCHIVE="rdown-${TARGET}.tar.gz"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  ARCHIVE="rdown-${TARGET}.tar.gz"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

echo "Downloading rdown (${TARGET}) from ${BASE_URL}/${ARCHIVE}..."
curl -fL --progress-bar "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"

# Require and verify SHA256SUMS.txt (fail closed on missing or mismatched checksum)
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt" || {
  echo "rdown installer error: failed to fetch SHA256SUMS.txt; refusing unverified install." >&2
  exit 1
}
EXPECTED="$(grep " ${ARCHIVE}\$" "${TMP_DIR}/SHA256SUMS.txt" | awk '{print $1}' | head -n 1 || true)"
if [ -z "$EXPECTED" ]; then
  echo "rdown installer error: no checksum entry found for ${ARCHIVE} in SHA256SUMS.txt." >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
else
  echo "rdown installer error: neither sha256sum nor shasum found; refusing unverified install." >&2
  exit 1
fi
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo "Checksum mismatch! expected=${EXPECTED} actual=${ACTUAL}" >&2
  exit 1
fi
echo "Verified SHA256 checksum."

tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}"
mkdir -p "$INSTALL_DIR"
install -m 755 "${TMP_DIR}/rdown" "${INSTALL_DIR}/rdown"

echo ""
echo "Installed rdown to ${INSTALL_DIR}/rdown"

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${INSTALL_DIR} to your PATH:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac

echo ""
echo "Next steps (Antigravity CLI):"
echo "  rdown plugin install   # installs hooks, MCP server & readability skill"
echo "  rdown open             # launches the live Markdown companion"
