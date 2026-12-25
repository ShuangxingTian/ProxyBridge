#!/usr/bin/env bash
set -euo pipefail

# Modular local macOS release helper for ProxyBridge.
# Supports hybrid releases: GitHub builds Windows/Linux/Android; local Mac builds & uploads macOS.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
MAC_ROOT="$REPO_ROOT/MacOS/ProxyBridge"
OUTPUT_DIR="$MAC_ROOT/output"

MODE="auto"
TAG=""
DO_UPLOAD=0
SKIP_TESTS=0
CLEANUP_ARTIFACT=0
REPO="ShuangxingTian/ProxyBridge"
WORK_DIR=""
ARTIFACT_PATH=""
EFFECTIVE_MODE=""
VERSION=""

usage() {
  cat <<'EOF'
Usage: MacOS/scripts/release-local.sh [options]

Options:
  --tag <vX.Y.Z>       Release tag to match and upload to (e.g. v4.4.1)
  --auto               Auto-detect signing config & Developer ID identity (default)
  --signed             Require signed build and produce .pkg installer
  --unsigned           Force unsigned universal .zip build (no Gatekeeper bypass)
  --upload             Upload resulting artifact to GitHub Release via gh
  --skip-tests         Skip local macOS logic and UI JavaScriptCore tests
  --cleanup-artifact   Remove local artifact in MacOS/ProxyBridge/output/ after upload
  --repo <owner/repo>  Target GitHub repository (default: ShuangxingTian/ProxyBridge)
  -h, --help           Show this help
EOF
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --tag) TAG="${2:-}"; shift 2 ;;
      --auto) MODE="auto"; shift ;;
      --signed) MODE="signed"; shift ;;
      --unsigned) MODE="unsigned"; shift ;;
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
}

cleanup() {
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
}

check_versions() {
  local build_sh_ver pbx_vers tag_ver
  build_sh_ver="$(grep -m1 '^VERSION=' "$MAC_ROOT/build.sh" | cut -d'"' -f2)"
  pbx_vers="$(grep 'MARKETING_VERSION' "$MAC_ROOT/ProxyBridge.xcodeproj/project.pbxproj" | sed -E 's/.*= *([^;]+);.*/\1/' | sort -u)"

  if [ -z "$build_sh_ver" ] || [ "$pbx_vers" != "$build_sh_ver" ]; then
    echo "Error: version mismatch (build.sh='$build_sh_ver', pbxproj='$pbx_vers')" >&2
    exit 1
  fi

  if [ -n "$TAG" ]; then
    tag_ver="${TAG#v}"
    if [ "$tag_ver" != "$build_sh_ver" ]; then
      echo "Error: tag version '$tag_ver' does not match macOS VERSION '$build_sh_ver'" >&2
      exit 1
    fi
  fi

  VERSION="$build_sh_ver"
  echo "Version check passed: $VERSION"
}

run_tests() {
  if [ "$SKIP_TESTS" -eq 1 ]; then
    echo "Skipping tests (--skip-tests)."
    return
  fi

  echo "Running macOS logic tests..."
  CLANG_MODULE_CACHE_PATH="$WORK_DIR/test-clang-cache" \
  DARWIN_USER_CACHE_DIR="$WORK_DIR/test-darwin-cache" \
    bash "$REPO_ROOT/MacOS/tests/logic/run.sh"

  local jsc_bin="/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
  if [ -x "$jsc_bin" ]; then
    echo "Running UI JavaScriptCore tests..."
    (cd "$REPO_ROOT" && "$jsc_bin" -m ui/tests/reliability_tests.mjs)
    (cd "$REPO_ROOT" && "$jsc_bin" -m ui/tests/ui_actions_tests.mjs)
  else
    echo "Warning: JavaScriptCore helper not found; skipping UI JS tests."
  fi
}

has_signing_setup() {
  [ -f "$MAC_ROOT/Signing-Config-app.xcconfig" ] \
    && [ -f "$MAC_ROOT/Signing-Config-ext.xcconfig" ] \
    && security find-identity -v -p codesigning 2>/dev/null | grep -q "Developer ID Application"
}

detect_signing_mode() {
  if [ "$MODE" = "unsigned" ]; then
    EFFECTIVE_MODE="unsigned"
  elif [ "$MODE" = "signed" ]; then
    if ! has_signing_setup; then
      echo "Error: --signed requested, but Signing-Config-*.xcconfig or Developer ID Application identity is missing." >&2
      exit 1
    fi
    EFFECTIVE_MODE="signed"
  else
    if has_signing_setup; then
      EFFECTIVE_MODE="signed"
    else
      EFFECTIVE_MODE="unsigned"
      echo "Warning: no Developer ID Application identity or Signing-Config-*.xcconfig found; building UNSIGNED universal archive."
    fi
  fi
  echo "Build mode: $EFFECTIVE_MODE"
}

prepare_isolated_sources() {
  mkdir -p "$WORK_DIR/src"
  cp -R "$REPO_ROOT/MacOS" "$REPO_ROOT/ui" "$WORK_DIR/src/"

  if [ "$EFFECTIVE_MODE" = "unsigned" ]; then
    cat <<'EOF' > "$WORK_DIR/src/MacOS/ProxyBridge/Signing-Config-app.xcconfig"
PRODUCT_NAME = ProxyBridge
PRODUCT_BUNDLE_IDENTIFIER = com.interceptsuite.ProxyBridge
PRODUCT_MODULE_NAME = ProxyBridge
EOF
    cat <<'EOF' > "$WORK_DIR/src/MacOS/ProxyBridge/Signing-Config-ext.xcconfig"
PRODUCT_NAME = com.interceptsuite.ProxyBridge.extension
PRODUCT_BUNDLE_IDENTIFIER = com.interceptsuite.ProxyBridge.extension
PRODUCT_MODULE_NAME = ProxyBridgeExtension
EOF
  fi
}

verify_universal() {
  local bin="$1"
  local archs
  archs="$(lipo -archs "$bin")"
  echo "  archs: $archs ($bin)"
  if [[ "$archs" != *"arm64"* || "$archs" != *"x86_64"* ]]; then
    echo "Error: binary is not universal: $bin ($archs)" >&2
    exit 1
  fi
}

build_universal() {
  local dev_dir="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  local proj="$WORK_DIR/src/MacOS/ProxyBridge/ProxyBridge.xcodeproj"
  local derived="$WORK_DIR/DerivedData"

  echo "Building universal Release binary (arm64 + x86_64)..."
  if [ "$EFFECTIVE_MODE" = "signed" ]; then
    DEVELOPER_DIR="$dev_dir" \
    CLANG_MODULE_CACHE_PATH="$WORK_DIR/clang-cache" \
      xcodebuild \
        -project "$proj" \
        -scheme ProxyBridge \
        -configuration Release \
        -derivedDataPath "$derived" \
        ARCHS="arm64 x86_64" \
        ONLY_ACTIVE_ARCH=NO \
        build
  else
    DEVELOPER_DIR="$dev_dir" \
    CLANG_MODULE_CACHE_PATH="$WORK_DIR/clang-cache" \
      xcodebuild \
        -project "$proj" \
        -scheme ProxyBridge \
        -configuration Release \
        -derivedDataPath "$derived" \
        ARCHS="arm64 x86_64" \
        ONLY_ACTIVE_ARCH=NO \
        CODE_SIGNING_ALLOWED=NO \
        CODE_SIGNING_REQUIRED=NO \
        CODE_SIGN_IDENTITY="" \
        PROVISIONING_PROFILE_SPECIFIER="" \
        DEVELOPMENT_TEAM="" \
        build
  fi

  local app_path="$derived/Build/Products/Release/ProxyBridge.app"
  local ext_bin="$app_path/Contents/Library/SystemExtensions/com.interceptsuite.ProxyBridge.extension.systemextension/Contents/MacOS/com.interceptsuite.ProxyBridge.extension"
  echo "Verifying universal slices..."
  verify_universal "$app_path/Contents/MacOS/ProxyBridge"
  verify_universal "$ext_bin"
}

notarize_if_configured() {
  local target="$1"
  if [ -n "${NOTARY_PROFILE:-}" ]; then
    echo "Notarizing with keychain profile '$NOTARY_PROFILE'..."
    xcrun notarytool submit "$target" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$target"
  elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
    echo "Notarizing with Apple ID credentials..."
    xcrun notarytool submit "$target" \
      --apple-id "$APPLE_ID" \
      --password "$APPLE_APP_PASSWORD" \
      --team-id "$APPLE_TEAM_ID" \
      --wait
    xcrun stapler staple "$target"
  else
    echo "Skipping notarization (no NOTARY_PROFILE or APPLE_ID/APPLE_APP_PASSWORD/APPLE_TEAM_ID configured)."
  fi
}

package_artifact() {
  local app_path="$WORK_DIR/DerivedData/Build/Products/Release/ProxyBridge.app"
  mkdir -p "$OUTPUT_DIR"

  if [ "$EFFECTIVE_MODE" = "signed" ]; then
    local app_zip="$WORK_DIR/ProxyBridge-notary.zip"
    ditto -c -k --keepParent "$app_path" "$app_zip"
    if [ -n "${NOTARY_PROFILE:-}" ] || { [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; }; then
      notarize_if_configured "$app_zip"
      xcrun stapler staple "$app_path"
    fi

    rm -rf "$OUTPUT_DIR/ProxyBridge.app"
    cp -R "$app_path" "$OUTPUT_DIR/ProxyBridge.app"
    (cd "$MAC_ROOT" && bash build.sh)
    ARTIFACT_PATH="$OUTPUT_DIR/ProxyBridge-v${VERSION}-Universal-Installer.pkg"
    if [ ! -f "$ARTIFACT_PATH" ]; then
      echo "Error: expected installer not found at $ARTIFACT_PATH" >&2
      exit 1
    fi
  else
    ARTIFACT_PATH="$OUTPUT_DIR/ProxyBridge-macOS-v${VERSION}-Universal-unsigned.zip"
    rm -f "$ARTIFACT_PATH"
    ditto -c -k --keepParent "$app_path" "$ARTIFACT_PATH"
  fi

  echo "Packaged artifact: $ARTIFACT_PATH"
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
  WORK_DIR="$(mktemp -d /tmp/pb-mac-release.XXXXXX)"

  check_versions
  run_tests
  detect_signing_mode
  prepare_isolated_sources
  build_universal
  package_artifact
  upload_artifact
}

main "$@"
