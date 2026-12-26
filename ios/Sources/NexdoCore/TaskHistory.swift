import Foundation

/// Where the finished tasks stand on the server: how many there are, when one last changed, and a digest of the
/// folder, category and tag names they show. Finished tasks held under an equal state are still right.
public struct TaskHistoryState: Decodable, Equatable, Sendable {
    public let total: Int
    public let latest: String?
    public let labels: String?
    public init(total: Int, latest: String?, labels: String?) { self.total = total; self.latest = latest; self.labels = labels }
}

/// Completed and cancelled tasks, read apart from open work because they only grow.
public struct TaskHistory: Sendable {
    /// Nil when what was read does not add up: shown, but read again next time.
    public let state: TaskHistoryState?
    public let tasks: [NexdoTask]

    /// Every page of the history. A task that is open again belongs to the open list.
    public init(reading rows: [NexdoTask], active: Set<String>, state: TaskHistoryState) {
        self.init(rows, active: active, state: state)
    }
    private init(_ rows: [NexdoTask], active: Set<String>, state: TaskHistoryState) {
        var seen = active
        tasks = rows.filter { seen.insert($0.id).inserted }
        self.state = tasks.count == state.total ? state : nil
    }

    /// This history brought up to date with the tasks changed since. Nil when the count shows that something else
    /// happened, such as a deletion, or when a name changed: then only a complete reading will do.
    public func updated(with changes: [NexdoTask], active: Set<String>, state now: TaskHistoryState) -> TaskHistory? {
        guard let state, state.labels == now.labels else { return nil }
        let result = TaskHistory(changes + tasks, active: active, state: now)
        return result.state == nil ? nil : result
    }
}

public enum TaskList {
    public static func finished(_ tasks: [NexdoTask]) -> [NexdoTask] { tasks.filter { $0.isDone || $0.status == "CANCELLED" } }

    /// One list in the order of the complete one: by status, then by deadline with undated tasks last.
    public static func merged(active: [NexdoTask], history: [NexdoTask]) -> [NexdoTask] {
        let open = Set(active.map(\.id))
        return ordered(active + history.filter { !open.contains($0.id) })
    }
    public static func ordered(_ tasks: [NexdoTask]) -> [NexdoTask] {
        tasks.enumerated().sorted { a, b in
            if a.element.status != b.element.status { return a.element.status < b.element.status }
            // Server dates are UTC in one fixed format, so their text sorts as time does.
            switch (a.element.dueAt, b.element.dueAt) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.offset < b.offset
            }
        }.map(\.element)
    }
}
