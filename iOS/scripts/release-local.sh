#!/usr/bin/env bash
set -euo pipefail

# Modular local iOS unsigned IPA build & upload helper for ProxyBridge.
# Builds hev-socks5-tunnel, generates the Xcode project with xcodegen, compiles
# ProxyBridge.app + PlugIns/Tunnel.appex for iphoneos without signing, packages an
# unsigned .ipa, optionally uploads it to GitHub Release, and cleans all temp files.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
IOS_ROOT="$REPO_ROOT/iOS"
OUTPUT_DIR="$IOS_ROOT/build"

TAG=""
VERSION=""
DO_UPLOAD=0
SKIP_TESTS=0
CLEANUP_ARTIFACT=0
REPO="ShuangxingTian/ProxyBridge"
WORK_DIR=""
XCODEGEN_BIN=""
ARTIFACT_PATH=""

usage() {
  cat <<'EOF'
Usage: iOS/scripts/release-local.sh [options]

Options:
  --tag <vX.Y.Z>       Release tag to name and upload the IPA (e.g. v4.4.1)
  --upload             Upload resulting IPA to GitHub Release via gh
  --skip-tests         Skip standalone iOS logic tests
  --cleanup-artifact   Remove local IPA in iOS/build/ after upload
  --repo <owner/repo>  Target GitHub repository (default: ShuangxingTian/ProxyBridge)
  -h, --help           Show this help
EOF
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --tag) TAG="${2:-}"; shift 2 ;;
      --upload) DO_UPLOAD=1; shift ;;
      --skip-tests) SKIP_TESTS=1; shift ;;
      --cleanup-artifact) CLEANUP_ARTIFACT=1; shift ;;
      --repo) REPO="${2:-}"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
  done

  if [ "$DO_UPLOAD" -eq 1 ] && [ -z "$TAG" ]; then
    echo "Error: --upload requires --tag <vX.Y.Z>" >&2
    exit 2
  fi

  if [ -n "$TAG" ]; then
    VERSION="${TAG#v}"
  else
    VERSION="$(grep -m1 'MARKETING_VERSION:' "$IOS_ROOT/project.yml" | sed -E 's/.*"([^"]+)".*/\1/')"
  fi
}

cleanup() {
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
}

resolve_xcodegen() {
  if command -v xcodegen >/dev/null 2>&1; then
    XCODEGEN_BIN="$(command -v xcodegen)"
  elif [ -x "$HOME/.local/bin/xcodegen" ]; then
    XCODEGEN_BIN="$HOME/.local/bin/xcodegen"
  else
    echo "Error: xcodegen not found in PATH or $HOME/.local/bin/xcodegen" >&2
    exit 1
  fi
  echo "Using xcodegen: $XCODEGEN_BIN ($("$XCODEGEN_BIN" --version))"
}

run_tests() {
  if [ "$SKIP_TESTS" -eq 1 ]; then
    echo "Skipping iOS logic tests (--skip-tests)."
    return
  fi

  echo "Running standalone iOS logic tests..."
  local tdir="$WORK_DIR/logic-tests"
  local src="$IOS_ROOT/ProxyBridge"
  mkdir -p "$tdir/main"
  clang -c "$src/Tunnel/SystemDNS.c" -I "$src/Tunnel" -o "$tdir/SystemDNS.o"
  cp "$IOS_ROOT/tests/logic_tests.swift" "$tdir/main/main.swift"

  local tunnel_swift=()
  while IFS= read -r f; do
    tunnel_swift+=("$f")
  done < <(ls "$src"/Tunnel/*.swift | grep -v 'HevTunnel\|PacketTunnelProvider')

  CLANG_MODULE_CACHE_PATH="$WORK_DIR/test-clang-cache" \
  DARWIN_USER_CACHE_DIR="$WORK_DIR/test-darwin-cache" \
    swiftc -o "$tdir/router" -lresolv \
      -import-objc-header "$src/Tunnel/Tunnel-Bridging-Header.h" \
      "$tdir/main/main.swift" "$REPO_ROOT/tests/SharedSuite.swift" "$tdir/SystemDNS.o" \
      "$src"/Shared/*.swift "${tunnel_swift[@]}"

  PB_SHARED_CASES="$REPO_ROOT/tests/shared_rule_cases.json" "$tdir/router"
}

prepare_isolated_sources() {
  mkdir -p "$WORK_DIR/src"
  cp -R "$IOS_ROOT" "$WORK_DIR/src/iOS"
}

build_hev_tunnel() {
  local dev_dir="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  echo "Building hev-socks5-tunnel xcframework in isolated workspace..."
  DEVELOPER_DIR="$dev_dir" bash "$WORK_DIR/src/iOS/Vendor/build-hev.sh"
}

build_ios_app() {
  local dev_dir="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  local ios_dir="$WORK_DIR/src/iOS"

  echo "Generating Xcode project with xcodegen..."
  (cd "$ios_dir" && "$XCODEGEN_BIN" generate)

  echo "Building unsigned Release iOS app and Tunnel extension..."
  DEVELOPER_DIR="$dev_dir" \
  CLANG_MODULE_CACHE_PATH="$WORK_DIR/clang-cache" \
    xcodebuild \
      -project "$ios_dir/ProxyBridge.xcodeproj" \
      -target ProxyBridge \
      -configuration Release \
      -sdk iphoneos \
      CODE_SIGNING_ALLOWED=NO \
      SYMROOT="$WORK_DIR/build-Release" \
      build

  local app_path="$WORK_DIR/build-Release/Release-iphoneos/ProxyBridge.app"
  if [ ! -d "$app_path/PlugIns/Tunnel.appex" ]; then
    echo "Error: missing embedded extension at $app_path/PlugIns/Tunnel.appex" >&2
    exit 1
  fi
}

package_ipa() {
  local app_path="$WORK_DIR/build-Release/Release-iphoneos/ProxyBridge.app"
  local ipa_root="$WORK_DIR/ipa"
  mkdir -p "$ipa_root/Payload" "$OUTPUT_DIR"
  cp -R "$app_path" "$ipa_root/Payload/ProxyBridge.app"

  ARTIFACT_PATH="$OUTPUT_DIR/ProxyBridge-iOS-v${VERSION}-unsigned.ipa"
  rm -f "$ARTIFACT_PATH"
  (cd "$ipa_root" && zip -qry "$ARTIFACT_PATH" Payload)

  echo "Packaged IPA: $ARTIFACT_PATH"
  ls -lh "$ARTIFACT_PATH"
}

upload_artifact() {
  if [ "$DO_UPLOAD" -ne 1 ]; then
    return
  fi

  echo "Uploading $ARTIFACT_PATH to $REPO release $TAG..."
  gh -R "$REPO" release upload "$TAG" "$ARTIFACT_PATH" --clobber
  echo "Upload complete."

  if [ "$CLEANUP_ARTIFACT" -eq 1 ]; then
    rm -f "$ARTIFACT_PATH"
    echo "Removed local artifact after upload: $ARTIFACT_PATH"
  fi
}

main() {
  parse_args "$@"
  trap cleanup EXIT
  WORK_DIR="$(mktemp -d /tmp/pb-ios-release.XXXXXX)"

  resolve_xcodegen
  run_tests
  prepare_isolated_sources
  build_hev_tunnel
  build_ios_app
  package_ipa
  upload_artifact
}

main "$@"
