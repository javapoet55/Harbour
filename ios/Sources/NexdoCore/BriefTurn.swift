import Foundation

/// Scoped to one user utterance or typed submission. Nuance may retry a
/// delegation with a different call ID, even after the tool has succeeded.
final class BriefTurn {
    private var outputs: [Data: String] = [:]
    private var replied = false
    private(set) var input = ""

    func appendInput(_ delta: String) { input += delta }
    func finalizeInput(_ text: String?) {
        if let text, !text.isEmpty { input = text }
    }

    // Only unambiguous overdue reads should override a generic or stale delegation.
    var asksOverdue: Bool {
        let words = Set(input.lowercased().split { !$0.isLetter }.map(String.init))
        let phrase = input.lowercased().split { !$0.isLetter }.joined(separator: " ")
        let overdue = words.contains("overdue") || phrase.contains("past due") || phrase.contains("over due")
        let other = ["overlap", "overlaps", "conflict", "conflicts", "free", "reschedule", "delete", "complete", "move", "create", "edit", "cancel", "add"]
        return overdue && words.isDisjoint(with: other) && !phrase.contains("not overdue")
    }

    func readArguments(_ args: [String: Any]) -> [String: Any] {
        guard asksOverdue else { return args }
        var result: [String: Any] = ["kind": "overdue"]
        if let query = args["query"] as? String, !query.isEmpty,
           input.localizedCaseInsensitiveContains(query),
           !["overdue", "overdue tasks", "tasks", "past due"].contains(query.lowercased()) {
            result["query"] = query
        }
        return result
    }

    static func key(_ arguments: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: arguments, options: [.sortedKeys])
    }

    subscript(key: Data) -> String? {
        get { outputs[key] }
        set { outputs[key] = newValue }
    }

    func claimReply() -> Bool {
        guard !replied else { return false }
        replied = true
        return true
    }
}
