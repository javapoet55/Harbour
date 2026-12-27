#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Exercise the real session controller on macOS without the iOS view or microphone.
sed '/^\/\/\/ Capture one utterance/,$d' App/SpokenTaskSession.swift > "$tmp/Input.swift"
sed '/^struct ShoppingVoiceView:/,$d' App/ShoppingVoice.swift > "$tmp/Controller.swift"
xcrun swiftc -swift-version 6 -parse-as-library "$tmp/Input.swift" "$tmp/Controller.swift" \
    Sources/NexdoCore/ShoppingList.swift Sources/NexdoCore/ShoppingProductFacts.swift Tests/AppModelChecks/ShoppingVoiceChecks.swift -o "$tmp/check"
"$tmp/check"
