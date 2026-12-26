#!/bin/bash
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
[ -d "$DEVELOPER_DIR" ] || export DEVELOPER_DIR=/Library/Developer/CommandLineTools
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
check_dir=$(mktemp -d /private/tmp/nexdo-moments.XXXXXX)
trap 'rm -rf "$check_dir"' EXIT
# Compile the actual moments store on macOS against a local notification centre and URL transport.
python3 - "$repo_root" "$check_dir" <<'PY'
import pathlib,sys
root=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2])
s=(root/'ios/App/ImportantMomentsStore.swift').read_text()
s=s[:s.index('@MainActor final class MomentEmailOAuth')]
# Temporary permission exists only on iPhone.
s='\n'.join(line for line in s.replace(', .ephemeral]',']').split('\n') if 'case .ephemeral:' not in line)
(out/'Store.swift').write_text(s.replace('UNUserNotificationCenter','NotificationCentreDouble'))
PY
"$(xcrun --find swiftc)" -swift-version 6 -parse-as-library -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
  "$repo_root"/ios/Sources/NexdoCore/*.swift "$check_dir/Store.swift" \
  "$repo_root/ios/Tests/AppModelChecks/MomentStoreChecks.swift" -o "$check_dir/checks"
"$check_dir/checks"
