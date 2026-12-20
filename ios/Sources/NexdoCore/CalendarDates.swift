import Foundation

public enum CalendarSearch {
    public static func matches(_ title: String, query: String) -> Bool {
        let keyword = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return keyword.isEmpty || title.localizedStandardContains(keyword)
    }
}

/// Calendar arithmetic in the account timezone, shared by all native calendar modes.
public struct CalendarDates {
    public let calendar: Calendar
    public init(timeZone: String) {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: timeZone) ?? .current
        value.firstWeekday = 2
        calendar = value
    }
    public func key(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }
    /// Always anchor Today to the live account day, even while an old agenda is cached.
    public func todayWindow(at now: Date, count: Int) -> Set<String> {
        Set((0..<max(0, count)).map { key(addingDays($0, to: now)) })
    }

    public func addingDays(_ count: Int, to date: Date) -> Date {
        calendar.date(byAdding: .day, value: count, to: date)!
    }
    public func week(_ date: Date) -> [Date] {
        let start = addingDays(-((calendar.component(.weekday, from: date) + 5) % 7), to: calendar.startOfDay(for: date))
        return (0..<7).map { addingDays($0, to: start) }
    }
    public func month(_ date: Date) -> [Date] {
        let first = calendar.dateInterval(of: .month, for: date)!.start
        let offset = calendar.component(.weekday, from: first) - 1
        let start = addingDays(-offset, to: first)
        let count = ((offset + calendar.range(of: .day, in: .month, for: first)!.count + 6) / 7) * 7
        return (0..<count).map { addingDays($0, to: start) }
    }
    public func taskOccurs(_ task: NexdoTask, on date: Date, completedOnly: Bool = false) -> Bool {
        guard task.isDone == completedOnly, task.status != "CANCELLED" else { return false }
        return [task.startAt, task.dueAt].compactMap { $0 }.contains { ServerDate.day($0, timeZone: calendar.timeZone.identifier) == key(date) }
    }
}

/// Events have no completion flag: their exclusive end time determines completion.
public enum CalendarEventFilter {
    public static func matches(_ event: CalendarEvent, day: String, timeZone: String, completedOnly: Bool, now: Date = Date()) -> Bool {
        guard ServerDate.occurs(event, on: day, timeZone: timeZone) else { return false }
        guard completedOnly else { return true }
        return event.completedAt != nil
    }
}

extension NexdoTask {
    /// The agenda selects both timestamps in the account zone. Keep one row per task,
    /// preferring its planned time only if that time is inside the displayed range.
    public func todayPlacement(days: Set<String>, accountZone: String) -> (timestamp: String, deadlineOnly: Bool)? {
        guard !isDone, status != "CANCELLED" else { return nil }
        if let startAt, let day = ServerDate.day(startAt, timeZone: accountZone), days.contains(day) {
            return (startAt, false)
        }
        if let dueAt, let day = ServerDate.day(dueAt, timeZone: accountZone), days.contains(day) {
            return (dueAt, true)
        }
        return nil
    }
}
