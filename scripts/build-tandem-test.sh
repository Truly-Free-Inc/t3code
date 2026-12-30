#!/bin/bash
# Builds "Hub Tandem Test.app", the separate Mac test build. Usage: scripts/build-tandem-test.sh <output-dir> <N>
# N makes the version unique for the day: 0.5.0-preview.YYYYMMDD.N
set -euo pipefail
cd "$(dirname "$0")/.."
out=$1
version="0.5.0-preview.$(date +%Y%m%d).$2"
export PATH="$HOME/.cargo/bin:$HOME/.local/share/vite-plus/js_runtime/node/26.15.1/bin:$PATH"
[ "$(node -v)" = v26.15.1 ]
# Never notarized, never another app id, and no private Work extension.
unset APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER APPLE_ID APPLE_APP_SPECIFIC_PASSWORD \
  APPLE_TEAM_ID APPLE_KEYCHAIN_PROFILE CSC_LINK CSC_KEY_PASSWORD T3CODE_DESKTOP_APP_ID TRUCODE_EXTENSION_DIR
export T3CODE_MACOS_PASSKEYS=off
export TRUCODE_TEAM_RELAY_URL=wss://chat.trulyfreehome.com
export TRUCODE_TEAM_RELAY_TRUSPHERE_URL=https://trusphere.trulyfreehome.com
# Assets.car is over 1 MB, so it is compiled here instead of committed.
icons=assets/tandem-test
xcrun actool "$icons/app-icon.icon" --compile "$icons" --app-icon app-icon \
  --output-partial-info-plist /dev/null --target-device mac --platform macosx \
  --minimum-deployment-target 26.0 >/dev/null
rm -f "$icons/app-icon.icns"
exec node scripts/build-desktop-artifact.ts --platform mac --target dir --arch arm64 \
  --build-version "$version" --output-dir "$out" --signed
