#!/bin/bash
set -euo pipefail

REPO="nav0-org/nav0-browser"
APP_NAME="Nav0"
INSTALL_DIR="/Applications"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

echo "Installing Nav0 browser..."

# Detect architecture
ARCH=$(uname -m)
case "$ARCH" in
  arm64) ARCH_SUFFIX="arm64" ;;
  x86_64) ARCH_SUFFIX="x64" ;;
  *)
    echo "Error: Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

# Read the installed Nav0 version from the bundle's Info.plist, if present.
get_installed_version() {
  local path
  for path in "/Applications/$APP_NAME.app" "$HOME/Desktop/$APP_NAME.app"; do
    if [ -d "$path" ]; then
      local v
      v=$(defaults read "$path/Contents/Info" CFBundleShortVersionString 2>/dev/null || true)
      if [ -n "$v" ]; then
        echo "$v"
        return 0
      fi
    fi
  done
  return 1
}

# Returns 0 if $1 >= $2 using semver-style ordering via sort -V.
version_ge() {
  [ "$1" = "$2" ] && return 0
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" = "$1" ]
}

# Get latest release tag
echo "Fetching latest release..."
TAG=$(curl -sfL "https://api.github.com/repos/$REPO/releases/latest" | grep '"tag_name"' | head -1 | cut -d'"' -f4)

if [ -z "$TAG" ]; then
  echo "Error: Could not determine latest release"
  exit 1
fi

VERSION="${TAG#v}"
DMG_NAME="${APP_NAME}-${VERSION}-${ARCH_SUFFIX}.dmg"
DOWNLOAD_URL="https://github.com/$REPO/releases/download/$TAG/$DMG_NAME"

# Skip the install if the user already has this version (or newer).
# Bail before the running-app prompt so we don't kill Nav0 just to no-op.
if [ "${NAV0_FORCE_REINSTALL:-}" != "1" ]; then
  if INSTALLED_VERSION=$(get_installed_version); then
    if version_ge "$INSTALLED_VERSION" "$VERSION"; then
      echo "Nav0 $INSTALLED_VERSION is already installed (latest: $VERSION)."
      echo "Set NAV0_FORCE_REINSTALL=1 to reinstall anyway."
      exit 0
    fi
    echo "Updating Nav0 from $INSTALLED_VERSION to $VERSION..."
  fi
fi

# Check if Nav0 is currently running; offer to quit and continue.
if pgrep -x "$APP_NAME" >/dev/null 2>&1 \
   || pgrep -f "/${APP_NAME}.app/Contents/MacOS/${APP_NAME}" >/dev/null 2>&1; then
  echo ""
  echo "Warning: Nav0 is currently running."
  echo "Continuing will quit and restart the browser."

  ANSWER=""
  if [ "${NAV0_ASSUME_YES:-}" = "1" ]; then
    ANSWER="y"
  elif [ -r /dev/tty ]; then
    printf "Do you want to continue? [y/N] " > /dev/tty
    IFS= read -r ANSWER < /dev/tty || ANSWER=""
  else
    echo "Error: Nav0 is running and no TTY is available for confirmation."
    echo "Re-run in an interactive shell, or set NAV0_ASSUME_YES=1 to proceed."
    exit 1
  fi

  case "$ANSWER" in
    y|Y|yes|YES|Yes) ;;
    *) echo "Aborted."; exit 0 ;;
  esac

  echo "Quitting Nav0..."
  osascript -e "tell application \"$APP_NAME\" to quit" >/dev/null 2>&1 || true

  # Wait up to ~5s for graceful exit.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -x "$APP_NAME" >/dev/null 2>&1 || break
    sleep 0.5
  done

  # Escalate if still alive: SIGTERM, then SIGKILL.
  if pgrep -x "$APP_NAME" >/dev/null 2>&1; then
    echo "Nav0 did not quit gracefully; sending SIGTERM..."
    pkill -x "$APP_NAME" >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6; do
      pgrep -x "$APP_NAME" >/dev/null 2>&1 || break
      sleep 0.5
    done
  fi
  if pgrep -x "$APP_NAME" >/dev/null 2>&1; then
    echo "Nav0 still running; sending SIGKILL..."
    pkill -9 -x "$APP_NAME" >/dev/null 2>&1 || true
    sleep 1
  fi

  if pgrep -x "$APP_NAME" >/dev/null 2>&1; then
    echo "Error: Could not stop Nav0. Please quit it manually and retry."
    exit 1
  fi
  echo "Nav0 stopped."
fi

TMPDIR_INSTALL=$(mktemp -d)
COPY_ERROR_LOG="$TMPDIR_INSTALL/copy-error.log"
STAGE_DIR=""

cleanup() {
  rm -rf "$TMPDIR_INSTALL"
  if [ -n "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR"
  fi
}
trap cleanup EXIT

# Install the app from the mounted DMG into the folder $1.
#
# The new bundle is copied to a hidden staging folder beside the destination and
# then renamed into place. Finder never sees a half-copied Nav0.app that way (it
# draws the generic placeholder icon for one, and keeps drawing it), and the
# installed version stays put until its replacement is complete.
#
# Returns 1 if the folder can't be written to, 2 if the installed copy can't be
# replaced.
install_app_to() {
  local dest_dir="$1"
  local dest="$dest_dir/$APP_NAME.app"

  if ! STAGE_DIR=$(mktemp -d "$dest_dir/.nav0-install.XXXXXX" 2>"$COPY_ERROR_LOG"); then
    STAGE_DIR=""
    return 1
  fi

  if ! cp -R "$APP_PATH" "$STAGE_DIR/$APP_NAME.app" 2>"$COPY_ERROR_LOG"; then
    rm -rf "$STAGE_DIR"
    STAGE_DIR=""
    return 1
  fi

  if [ -e "$dest" ]; then
    if ! mv "$dest" "$STAGE_DIR/previous" 2>"$COPY_ERROR_LOG"; then
      rm -rf "$STAGE_DIR"
      STAGE_DIR=""
      return 2
    fi
  fi

  if ! mv "$STAGE_DIR/$APP_NAME.app" "$dest" 2>"$COPY_ERROR_LOG"; then
    # Put the old version back rather than leave nothing installed. If even
    # that fails, keep it on disk and say where it is.
    if [ -e "$STAGE_DIR/previous" ] && ! mv "$STAGE_DIR/previous" "$dest" 2>/dev/null; then
      rm -rf "$STAGE_DIR/$APP_NAME.app"
      echo "The previous version was kept at $STAGE_DIR/previous"
    else
      rm -rf "$STAGE_DIR"
    fi
    STAGE_DIR=""
    return 2
  fi

  rm -rf "$STAGE_DIR"
  STAGE_DIR=""
  return 0
}

# Download DMG
echo "Downloading $DMG_NAME..."
if ! curl -#fL "$DOWNLOAD_URL" -o "$TMPDIR_INSTALL/$DMG_NAME"; then
  echo "Error: Failed to download $DOWNLOAD_URL"
  exit 1
fi

# Mount DMG
echo "Installing..."
MOUNT_POINT=$(hdiutil attach "$TMPDIR_INSTALL/$DMG_NAME" -nobrowse -quiet | tail -1 | awk '{print $NF}')

if [ -z "$MOUNT_POINT" ] || [ ! -d "$MOUNT_POINT" ]; then
  # Fallback: find the mount point
  MOUNT_POINT="/Volumes/$APP_NAME"
  if [ ! -d "$MOUNT_POINT" ]; then
    MOUNT_POINT=$(find /Volumes -maxdepth 1 -name "*nav0*" -type d 2>/dev/null | head -1)
  fi
fi

APP_PATH=$(find "$MOUNT_POINT" -maxdepth 1 -name "*.app" -type d 2>/dev/null | head -1)

if [ -z "$APP_PATH" ]; then
  hdiutil detach "$MOUNT_POINT" -quiet 2>/dev/null || true
  echo "Error: Could not find .app in DMG"
  exit 1
fi

# Install to Applications, fall back to ~/Desktop on permission errors
INSTALL_RESULT=0
install_app_to "$INSTALL_DIR" || INSTALL_RESULT=$?

if [ "$INSTALL_RESULT" -eq 1 ]; then
  INSTALL_DIR="$HOME/Desktop"
  echo "No write access to /Applications, installing to $INSTALL_DIR instead..."
  INSTALL_RESULT=0
  install_app_to "$INSTALL_DIR" || INSTALL_RESULT=$?
fi

# Unmount DMG
hdiutil detach "$MOUNT_POINT" -quiet 2>/dev/null || true

if [ "$INSTALL_RESULT" -ne 0 ]; then
  if [ "$INSTALL_RESULT" -eq 2 ]; then
    echo "Error: Failed to replace the existing $APP_NAME.app in $INSTALL_DIR. Is it still running?"
    echo "Please close Nav0 and try again."
  else
    echo "Error: Failed to copy $APP_NAME.app to $INSTALL_DIR"
  fi
  if [ -s "$COPY_ERROR_LOG" ]; then
    cat "$COPY_ERROR_LOG"
  fi
  exit 1
fi

# Remove quarantine attribute to prevent Gatekeeper "damaged" warning
xattr -cr "$INSTALL_DIR/$APP_NAME.app"

# Finder and the Dock draw an app's icon from a cache, and a bundle replaced at
# the same path can stay on a stale entry: the generic placeholder icon. Mark
# the bundle as changed and register it with Launch Services again so the icon
# is read from the new bundle.
touch "$INSTALL_DIR/$APP_NAME.app" 2>/dev/null || true
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$INSTALL_DIR/$APP_NAME.app" >/dev/null 2>&1 || true
fi

echo ""
echo "Nav0 browser $VERSION ($ARCH_SUFFIX) installed to $INSTALL_DIR"
echo "Launching Nav0..."
open "$INSTALL_DIR/$APP_NAME.app"
