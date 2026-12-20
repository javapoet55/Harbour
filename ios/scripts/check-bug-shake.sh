#!/bin/bash
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
ios=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/nexdo-shake.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

# Compile the app's monitoring code and debounce gate with a fake accelerometer.
# Replace the UIKit presentation and preferences store for this macOS check.
sed -n '/^public struct BugShakeGate:/,/^}/p' "$ios/Sources/NexdoCore/BugReport.swift" > "$tmp/Gate.swift"
{
    printf 'import Foundation\nimport Combine\n'
    sed -n '/^@MainActor final class BugReportCoordinator/,/^    func open(from/{
        /func open(from/d
        s/UserDefaults.standard/Preferences.standard/g
        p
    }' "$ios/App/BugReportCoordinator.swift"
    cat <<'SWIFT'
    var opens = 0
    private let overlay = UIViewController()
    func open() { opens += 1; host = overlay; updateMotion() }
    func finish() { host = nil; updateMotion() }
}
SWIFT
} > "$tmp/Coordinator.swift"
xcrun swiftc -swift-version 6 -parse-as-library "$tmp/Gate.swift" "$tmp/Coordinator.swift" \
    "$ios/Tests/AppModelChecks/BugShakeChecks.swift" -o "$tmp/checks"
"$tmp/checks"
