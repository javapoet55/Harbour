import Foundation

public struct TodayActionQueue: Sendable {
    public static let windowMinutes = 15
    public let primaryAction: TaskAction?
    public let dueActions: [TaskAction]
    public var upcomingActions: [TaskAction] {
        let dueIDs = Set(dueActions.map(\.id))
        return nextActions.filter { !dueIDs.contains($0.id) }
    }
    public let nextActions: [TaskAction]
    public let laterActions: [TaskAction]
    public let overdueCount: Int
    public let deferredTaskIDs: Set<String>
    public var immediateTaskIDs: Set<String> { Set(([primaryAction].compactMap { $0 } + nextActions).map(\.taskId)) }
    public var reservedTaskIDs: Set<String> { immediateTaskIDs.union(laterActions.map(\.taskId)).union(deferredTaskIDs) }
    public var hasImmediateActions: Bool { primaryAction != nil || !nextActions.isEmpty }
    public var recommendation: String? {
        primaryAction.map { "You have a follow-up with \($0.contactName) due now. Contact them before starting your next task." }
    }

    public init(actions: [TaskAction], tasks: [NexdoTask], now: Date, timeZone: TimeZone,
                windowMinutes: Int = Self.windowMinutes) {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now))!
        let window = now.addingTimeInterval(Double(max(0, windowMinutes)) * 60)
        let active = tasks.filter { !$0.isDone && $0.status != "CANCELLED" }
        let priorities = Dictionary(active.map { ($0.id, Self.priority($0.priority)) }, uniquingKeysWith: max)
        deferredTaskIDs = Set(actions.filter {
            priorities[$0.taskId] != nil && $0.status != .completed && $0.status != .cancelled &&
            ($0.notificationDate ?? .distantPast) >= end
        }.map(\.taskId))
        var seen = Set<String>()
        let ordered = actions.filter {
            priorities[$0.taskId] != nil && $0.status != .completed && $0.status != .cancelled &&
            $0.notificationDate != nil && $0.notificationDate! < end
        }.sorted {
            if $0.notificationDate != $1.notificationDate { return $0.notificationDate! < $1.notificationDate! }
            if priorities[$0.taskId] != priorities[$1.taskId] { return priorities[$0.taskId, default: 0] > priorities[$1.taskId, default: 0] }
            return $0.id < $1.id
        }.filter { seen.insert($0.taskId).inserted }
        let due = ordered.filter { $0.notificationDate! <= now }
        dueActions = due
        primaryAction = due.first
        nextActions = ordered.filter { $0.id != due.first?.id && $0.notificationDate! <= window }
        laterActions = ordered.filter { $0.notificationDate! > window }
        overdueCount = due.filter { $0.notificationDate! < now }.count
    }
    private static func priority(_ value: String) -> Int {
        switch value { case "CRITICAL": 3; case "HIGH": 2; case "LOW": 0; default: 1 }
    }
}

/// "in 5 min", "Due now", "1 hr 30 min overdue" for an action due `seconds` from now (negative: overdue).
public enum ActionTimeLabel {
    /// Both directions round to the nearest minute. Overdue ages used to truncate while future times rounded up,
    /// so 90 seconds read "in 2 min" before the due time and "1 min overdue" after it.
    public static func text(seconds: TimeInterval) -> String {
        let minutes = Int((abs(seconds) / 60).rounded())
        if seconds > 0 { return "in \(duration(minutes: max(1, minutes)))" }
        if seconds > -60 { return "Due now" }
        // Past 48 hours an age reads in whole days: "10 days overdue", not "257 hr 1 min overdue".
        if minutes >= 48 * 60 { return "\(minutes / (24 * 60)) days overdue" }
        return "\(duration(minutes: max(1, minutes))) overdue"
    }
    public static func duration(minutes: Int) -> String {
        let hours = minutes / 60, remainder = minutes % 60
        guard hours > 0 else { return "\(minutes) min" }
        return remainder == 0 ? "\(hours) hr" : "\(hours) hr \(remainder) min"
    }
}

extension TaskAction {
    // Restoring a dismissed reminder only returns it to the due list.
    // It never selects a communication channel or grants execution approval.
    func canRestoreFollowUp(at now: Date) -> Bool {
        status == .cancelled && (notificationDate ?? .distantFuture) <= now
    }

    @discardableResult
    mutating func restoreFollowUp(at now: Date) -> Bool {
        guard canRestoreFollowUp(at: now) else { return false }
        return transition(to: .scheduled, now: now)
    }
}

/// One task row per ID. A due follow-up can also belong to an overdue task.
struct TodayAttention: Sendable {
    let overdue: [NexdoTask]
    let followUpByTask: [String: TaskAction]
    let standaloneFollowUps: [TaskAction]
    let checks: [ScheduleIntelligenceResponse.Today.AttentionItem]

    init(tasks: [NexdoTask], queue: TodayActionQueue, now: Date,
         checks: [ScheduleIntelligenceResponse.Today.AttentionItem] = []) {
        var seen = Set<String>()
        overdue = OverdueTasks.results(tasks, now: now).filter { seen.insert($0.id).inserted }
        // The queue selects one live action per task and excludes snoozed and future actions.
        followUpByTask = Dictionary(uniqueKeysWithValues: queue.dueActions.map { ($0.taskId, $0) })
        standaloneFollowUps = queue.dueActions.filter { !seen.contains($0.taskId) }
        self.checks = checks.filter { $0.id != "overdue" }
    }

    var isEmpty: Bool { overdue.isEmpty && standaloneFollowUps.isEmpty && checks.isEmpty }

    var summary: String {
        let included = followUpByTask.count - standaloneFollowUps.count
        var parts = [String]()
        if !overdue.isEmpty {
            var text = "\(overdue.count) overdue task\(overdue.count == 1 ? "" : "s")"
            if included > 0 {
                let label = included == 1 ? "with a follow-up" : "with follow-ups"
                text += overdue.count == 1 ? " \(label)" : " (\(included) \(label))"
            }
            parts.append(text)
        }
        let count = standaloneFollowUps.count
        if count > 0 {
            let other = included > 0 ? "other " : ""
            parts.append("\(count) \(other)follow-up\(count == 1 ? "" : "s") due")
        }
        if !checks.isEmpty {
            parts.append("\(checks.count) schedule check\(checks.count == 1 ? "" : "s")")
        }
        return parts.joined(separator: " · ")
    }
}
