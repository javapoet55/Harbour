import Foundation

/// Scoped to one user utterance or typed submission. Nuance may retry a
/// delegation with a different call ID, even after the tool has succeeded.
struct BriefTurn {
    private var outputs: [Data: String] = [:]
    private var replied = false

    static func key(_ arguments: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: arguments, options: [.sortedKeys])
    }

    subscript(key: Data) -> String? {
        get { outputs[key] }
        set { outputs[key] = newValue }
    }

    mutating func claimReply() -> Bool {
        guard !replied else { return false }
        replied = true
        return true
    }
}
