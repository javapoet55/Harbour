import Foundation

extension APIError {
    var taskVoiceLimitMessage: String? {
        switch self {
        case .server(429, let message) where !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty:
            return message
        case .server(429, _), .response(429):
            return "Voice requests are temporarily limited. Please try again later or add your task manually."
        default:
            return nil
        }
    }
}

/// One welcome per presentation, including microphone retries and resumes.
struct SpokenTaskWelcome {
    private var greeted = false

    mutating func take(profileName: String) -> String? {
        guard !greeted else { return nil }
        greeted = true
        let first = ProfileName.firstName(from: profileName) ?? ""
        let usable = first.count <= 40 && first.first?.isLetter == true &&
            first.allSatisfy { $0.isLetter || "-’'".contains($0) }
        let name = usable ? first : "there"
        return "Hi \(name)! What task can I create for you? Please include the due date and time."
    }
}

/// The planner cannot supply a tool name, an ID, or approval for a conflict.
struct SpokenTaskPlan: Decodable, Sendable {
    enum Action: String, Decodable { case create, correct, clarify, finish }
    let action: Action
    let title: String?
    let durationMin: Int?
    let scheduledAt: String?
    let question: String?

    struct Mutation: Encodable, Sendable {
        let title: String
        let durationMin: Int
        let scheduledAt: String?
        let taskId: String?
        var allowScheduleConflict: Bool?
        var tool: String { taskId == nil ? "create_task" : "update_task" }
    }

    func mutation(lastID: String?, now: Date = Date()) throws -> Mutation {
        guard action == .create || (action == .correct && lastID != nil),
              let title = title?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty, title.count <= 200, let durationMin, (1...1440).contains(durationMin)
        else { throw VoiceTaskValidationError.invalid }
        var start = scheduledAt
        if let start {
            guard let date = ServerDate.parse(start), date > now else { throw VoiceTaskValidationError.invalid }
        } else if action == .create {
            // Match Quick Add's "today" default, leaving time for the future-only voice tool.
            start = ISO8601DateFormatter().string(from: now.addingTimeInterval(60))
        }
        return Mutation(title: title, durationMin: durationMin, scheduledAt: start,
                        taskId: action == .correct ? lastID : nil)
    }
}
