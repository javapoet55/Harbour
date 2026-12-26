#!/bin/bash
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
# Command Line Tools are enough: these checks compile for macOS only.
[ -d "$DEVELOPER_DIR" ] || export DEVELOPER_DIR=/Library/Developer/CommandLineTools
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
check_dir=$(mktemp -d /private/tmp/nexdo-task-refresh.XXXXXX)
trap 'rm -rf "$check_dir"' EXIT
# Compile the app model and the shopping input with local URL transport on macOS.
# Stub unrelated iOS services and view-only response types that these checks never invoke.
python3 - "$repo_root" "$check_dir" <<'PY'
import pathlib,sys
root=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2])
s=(root/'ios/App/NexdoApp.swift').read_text()
(out/'AppModel.swift').write_text(s[:s.index('@main')] + s[s.index('@MainActor @Observable\nfinal class AppModel'):])
s=(root/'ios/App/FocusSessionStrip.swift').read_text()
(out/'FocusModels.swift').write_text(s[:s.index('/// A single native presentation')])
s=(root/'ios/App/AskNexdoView.swift').read_text()
(out/'Shopping.swift').write_text('import Foundation\n'+s[s.index('struct ShoppingRecommendationContext:'):s.index('struct AskNexdoView:')])
(out/'Stub.swift').write_text("""import Foundation
@MainActor final class VoicePlayback {
    static var heldFarewell: ((Bool) -> Void)?
    func play(_ data: Data, onComplete: ((Bool) -> Void)? = nil) {
        if data == Data("hold-farewell".utf8) { Self.heldFarewell = onComplete }
        else { onComplete?(!data.isEmpty) }
    }
    func stop() { Self.heldFarewell = nil }
    var remaining: TimeInterval? { nil }
}
struct ExecuteEmailSnapshot: Decodable, Sendable {}
enum PomodoroStore { static func cancelAlerts(owner: String) async {} }
struct WeatherLocationProvider {
    func locate(requestPermission: Bool) async throws -> (latitude: Double, longitude: Double) { throw CancellationError() }
}
""")
if not (root/'ios/Sources/NexdoCore/ExecutionPage.swift').exists():
    with (out/'Stub.swift').open('a') as stub:
        stub.write('struct ExecutionPage: Decodable, Sendable {}\n')
PY
"$(xcrun --find swiftc)" \
  -swift-version 6 -parse-as-library -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
  "$repo_root"/ios/Sources/NexdoCore/*.swift \
  "$check_dir/Shopping.swift" "$check_dir/Stub.swift" "$repo_root/ios/Tests/AppModelChecks/UIKitShim.swift" \
  "$repo_root/ios/App/SpokenTaskSession.swift" "$repo_root/ios/App/SpeechPrefetch.swift" \
  "$check_dir/AppModel.swift" "$check_dir/FocusModels.swift" \
  "$repo_root/ios/Tests/AppModelChecks/${1:-TaskRefreshChecks}.swift" \
  -o "$check_dir/checks"
"$check_dir/checks"
