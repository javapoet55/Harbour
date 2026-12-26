import Foundation

// Keep mutable Foundation formatters private to each rendering thread.
enum CalendarText {
    private static var cache: NSCache<NSString, DateFormatter> {
        let dictionary = Thread.current.threadDictionary
        let key = "com.nexdo.calendar.dateFormats"
        if let value = dictionary[key] as? NSCache<NSString, DateFormatter> { return value }
        let value = NSCache<NSString, DateFormatter>()
        value.countLimit = 64
        dictionary[key] = value
        return value
    }

    static func string(_ date: Date, calendar: Calendar, pattern: String, localized: Bool = false) -> String {
        let locale = Locale.current
        let key = "\(locale.identifier)|\(calendar.identifier)|\(calendar.timeZone.identifier)|\(localized)|\(pattern)" as NSString
        let formats = cache
        if let existing = formats.object(forKey: key) { return existing.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        if localized { formatter.setLocalizedDateFormatFromTemplate(pattern) }
        else { formatter.dateFormat = pattern }
        formats.setObject(formatter, forKey: key)
        return formatter.string(from: date)
    }
}

/// The manual editor uses elapsed minutes, even for a meeting that crosses midnight or a DST boundary.
public struct ManualEventSchedule {
    public private(set) var start: Date
    public var end: Date

    public init(start: Date) {
        self.start = start
        end = start.addingTimeInterval(30 * 60)
    }

    public var minutes: Int { Int((end.timeIntervalSince(start) / 60).rounded()) }
    public var isValid: Bool { end > start && end.timeIntervalSince(start) <= 7 * 86400 }

    public mutating func moveStart(to date: Date) {
        let duration = end.timeIntervalSince(start)
        start = date
        end = date.addingTimeInterval(duration > 0 ? duration : 30 * 60)
    }

    public mutating func selectDuration(_ minutes: Int) {
        end = start.addingTimeInterval(TimeInterval(minutes) * 60)
    }
}

/// Calendar dates use the event's zone; durations measure elapsed time even across DST.
public struct EventDayCard {
    public let month, day, date, range, detail: String

    public init?(startAt: String, endAt: String, allDay: Bool, zone: TimeZone) {
        guard let start = ServerDate.parse(startAt), let end = ServerDate.parse(endAt), end >= start else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        func format(_ instant: Date, _ template: String) -> String {
            CalendarText.string(instant, calendar: calendar, pattern: template, localized: true)
        }
        month = format(start, "MMM").uppercased()
        day = format(start, "d")
        // All-day end dates are exclusive. A timed event ending at midnight still shows both dates.
        let last = allDay && end > start ? end.addingTimeInterval(-1) : end
        let singleDay = calendar.isDate(start, inSameDayAs: last)
        date = singleDay ? format(start, "EEEEyMMMd") : format(start, "yMMMd") + " – " + format(last, "yMMMd")
        let changesOffset = zone.secondsFromGMT(for: start) != zone.secondsFromGMT(for: end)
        let clock = changesOffset ? "jmmz" : "jmm"
        range = allDay ? "All day" : format(start, clock) + " – " + format(end, clock)
        let name = zone.localizedName(for: .generic, locale: .current) ?? zone.identifier.replacingOccurrences(of: "_", with: " ")
        let zoneText = changesOffset ? name : name + " (" + format(start, "z") + ")"
        if allDay {
            detail = zoneText
        } else {
            let duration = DateComponentsFormatter()
            duration.allowedUnits = [.hour, .minute]
            duration.unitsStyle = .short
            let length = duration.string(from: end.timeIntervalSince(start)) ?? ""
            detail = length.isEmpty ? zoneText : length + " · " + zoneText
        }
    }
}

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
