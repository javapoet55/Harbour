import Foundation

public enum ProfileName {
    public static func firstName(from fullName: String) -> String? {
        fullName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: { $0.isWhitespace })
            .first
            .map(String.init)
    }
}

public struct Profile: Decodable, Sendable {
    public let id: String
    public let name: String
    public let email: String
    public let timeZone: String
    public var shoppingAgentEnabled: Bool? = nil
    public var photo: String? = nil
    public var preference: ProfilePreferences? = nil
    public var nextAction: NextActionPreference? = nil
}
public struct ProfileResponse: Decodable, Sendable { public let user: Profile }
public struct VoiceUsage: Codable, Equatable, Sendable {
    public let month:String
    public let usedSeconds:Int
    public let limitMinutes:Int
    public let remainingSeconds:Int
    public let asOf:String
    public var progress:Double {min(1,max(0,Double(usedSeconds)/Double(max(1,limitMinutes*60))))}
    /// A billing month is a calendar label, not an instant to convert to device time.
    public static func monthName(_ value: String, locale: Locale = .current) -> String? {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count == 4, parts[1].count == 2,
              let year = Int(parts[0]), year > 0,
              let month = Int(parts[1]), (1...12).contains(month) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = Calendar(identifier: .gregorian)
        return formatter.monthSymbols[month - 1]
    }
}
public struct PasswordResetResponse: Decodable, Sendable {
    public let message: String
    public let delivered: Bool
}
public struct TaskCategoryMetadata: Codable, Sendable {
    public let name: String
}
public struct NexdoTask: Codable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let status: String
    public let priority: String
    public let durationMin: Int
    public let notes: String?
    public let startAt: String?
    public let dueAt: String?
    public var syncVersion: String? = nil
    public var category: TaskCategoryMetadata? = nil
    public var completedAt: String? = nil
    public var projectId: String? = nil
    public var energyLevel: String? = nil
    public var splittable: Bool? = nil
    public var critical: Bool? = nil
    public var minFocusMin: Int? = nil
    public var timeZone: String? = nil
    public var subtasks: [TaskStep]? = nil
    public var recurrence: TaskRecurrence? = nil
    public var reminderAt: String? = nil
    public var lifeReminderType: String? = nil
    public var lifeReminderConfidence: Double? = nil
    public var originalUserText: String? = nil
    public var isDone: Bool { status == "COMPLETED" }
    public var lifeReminderLabel: String? {
        switch lifeReminderType {
        case "returnItem": "Return"
        case "bill": "Bill"
        case "expiration": "Expires"
        case "maintenance": "Maintenance"
        case "subscription": "Subscription"
        case "renewal": "Renewal"
        case "general": "Reminder"
        default: nil
        }
    }
}
public struct TasksResponse: Decodable, Sendable {
    public let tasks: [NexdoTask]
    //public let timeZone: String
    public let timeZone: String?
    /// With `scope=active` and `scope=history`: where the finished tasks stand. Absent from older servers, which
    /// answer every scope with the complete list.
    public var activeVersions: [String]? = nil
    public var history: TaskHistoryState? = nil
    public var nextCursor: String? = nil
}
public struct CalendarEvent: Codable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let startAt: String
    public let endAt: String
    public let allDay: Bool?
    public let notes: String?
    public let location: String?
    public let timeZone: String?
    public let source: String?
    public let connectionId: String?
    public let completedAt: String?
}

public struct Agenda: Codable, Sendable {
    public struct Range: Codable, Sendable { public let days: [String] }
    public let timeZone: String
    public let range: Range
    public let tasks: [NexdoTask]
    public let events: [CalendarEvent]
    public let overdue: [NexdoTask]
    public var syncVersion: String? = nil

    func replacingEvent(id: String, with replacement: CalendarEvent?) -> Agenda {
        var updated = events.filter { $0.id != id }
        if let replacement { updated.append(replacement) }
        return Agenda(timeZone: timeZone, range: range, tasks: tasks, events: updated, overdue: overdue)
    }

    /// Whether two readings show the same things on the days both cover; nil when they share no day.
    func agrees(with other: Agenda) -> Bool? {
        let days = Set(range.days).intersection(other.range.days).sorted()
        let calendar = CalendarDates(timeZone: timeZone).calendar
        guard let first = days.first, let last = days.last,
              let end = calendar.date(byAdding: .day, value: 1, to: MomentDates.date(last, zone: timeZone)) else { return nil }
        let span = MomentDates.date(first, zone: timeZone)..<end
        return timeZone == other.timeZone && shown(in: span) == other.shown(in: span)
    }
    private func shown(in span: Swift.Range<Date>) -> Set<[String?]> {
        func within(_ value: String?) -> Bool { value.flatMap(ServerDate.parse).map(span.contains) ?? false }
        let events = events.filter { event in
            guard let start = ServerDate.parse(event.startAt), let end = ServerDate.parse(event.endAt) else { return true }
            return start < span.upperBound && max(end, start.addingTimeInterval(0.001)) > span.lowerBound
        }.map { ["event", $0.id, $0.title, $0.startAt, $0.endAt, $0.allDay?.description, $0.notes, $0.location, $0.source, $0.connectionId, $0.completedAt] }
        let tasks = tasks.filter { within($0.startAt) || within($0.dueAt) }
            .map { ["task", $0.id, $0.title, $0.status, $0.priority, String($0.durationMin), $0.notes, $0.startAt, $0.dueAt, $0.critical?.description, $0.projectId] }
        return Set(events + tasks)
    }
}
public struct WeatherResponse: Decodable, Sendable {
    public struct Current: Decodable, Sendable {
        public let temperature: Double
        public let weatherCode: Int?

        enum CodingKeys: String, CodingKey {
            case temperature = "temperature_2m"
            case weatherCode = "weather_code"
        }

        public var conditionSymbol: String {
            switch weatherCode ?? -1 {
            case 0: return "sun.max.fill"
            case 1, 2: return "cloud.sun.fill"
            case 3: return "cloud.fill"
            case 45, 48: return "cloud.fog.fill"
            case 51...57: return "cloud.drizzle.fill"
            case 61...67, 80...82: return "cloud.rain.fill"
            case 71...77, 85, 86: return "cloud.snow.fill"
            case 95...99: return "cloud.bolt.rain.fill"
            default: return "thermometer.medium"
            }
        }
    }
    public let current: Current
    public let daily: Daily?
    public let timezone: String?

    public struct Daily: Decodable, Sendable {
        public let time: [String]
        public let weatherCode: [Int?]
        public let high: [Double?]
        public let low: [Double?]
        public let rain: [Int?]
        enum CodingKeys: String, CodingKey {
            case time
            case weatherCode = "weather_code"
            case high = "temperature_2m_max"
            case low = "temperature_2m_min"
            case rain = "precipitation_probability_max"
        }
        public var days: [Day] {
            time.indices.prefix(5).map { index in
                Day(id: time[index], code: weatherCode.indices.contains(index) ? weatherCode[index] : nil,
                    high: high.indices.contains(index) ? high[index] : nil,
                    low: low.indices.contains(index) ? low[index] : nil,
                    rain: rain.indices.contains(index) ? rain[index] : nil)
            }
        }
    }
    public struct Day: Identifiable, Sendable {
        public let id: String
        public let code: Int?
        public let high: Double?
        public let low: Double?
        public let rain: Int?
        public var symbol: String { Current(temperature: 0, weatherCode: code).conditionSymbol }
        public var condition: String {
            switch code ?? -1 {
            case 0: "Clear"
            case 1, 2: "Partly cloudy"
            case 3: "Cloudy"
            case 45, 48: "Fog"
            case 51...57: "Drizzle"
            case 61...67, 80...82: "Rain"
            case 71...77, 85, 86: "Snow"
            case 95...99: "Thunderstorms"
            default: "Conditions unavailable"
            }
        }
    }
}
public struct ScheduleIntelligenceResponse: Decodable, Sendable {
    public struct Today: Decodable, Sendable {
        public struct TimelineItem: Decodable, Identifiable, Sendable {
            public let id: String
            public let sourceId: String
            public let kind: String
            public let title: String
            public let startAt: String
            public let endAt: String?
            public let allDay: Bool
            public let deadlineOnly: Bool
            public let past: Bool
        }
        public struct AttentionItem: Decodable, Identifiable, Sendable, Hashable {
            public let id: String
            public let label: String
            public let title: String
            public let explanation: String
            public let recommendedAction: String
            public let kind: String
            public let taskId: String?
            public let taskIds: [String]?
            public let requiredMinutes: Int?
            public let deadlineAt: String?
        }
        public struct Recommendation: Decodable, Sendable {
            public let title: String
            public let explanation: String
            public let additionalAdvice: String?
            public let kind: String
            public let taskId: String?
        }

        public let day: String
        public let timeZone: String
        public let commitments: Int
        public let appointments: Int
        public let tasks: Int
        public let overdue: Int
        public let availableMinutes: Int
        public let timeline: [TimelineItem]
        public let attention: [AttentionItem]
        public let recommendation: Recommendation
    }

    public let today: Today
}
public struct AssistantTurn: Decodable, Sendable {
    public let createdTaskId: String?
    public struct Executive: Decodable, Sendable {
        public struct Change: Decodable, Sendable {
            public let taskId: String
            public let title: String
            public let before: String?
            public let after: String
            public let durationMin: Int
            public let reason: String
        }
        public let proposedScheduleChanges: [Change]
    }
    public struct Section: Decodable, Sendable { public let title: String; public let items: [String]; public init(title: String, items: [String]) { self.title = title; self.items = items } }
    public struct Visual: Decodable, Sendable { public let summary: String; public let sections: [Section]?; public let tasks: [String]?; public var appointments: [String]? = nil; public var overdue: [String]? = nil; public var next: String? = nil }
    public struct Confirmation: Decodable, Sendable { public let actionId: String; public let prompt: String }
    public let spoken: String
    public let visual: Visual
    public let contextActionId: String?
    public let confirmation: Confirmation?
    public let executive: Executive?
}
public struct AssistantRequest: Encodable, Sendable {
    public let transcript: String
    public let contextActionId: String?
    public let confirmActionId: String?
    public let rejectActionId: String?
    public init(transcript: String, contextActionId: String? = nil, confirmActionId: String? = nil, rejectActionId: String? = nil) {
        self.transcript = transcript
        self.contextActionId = contextActionId
        self.confirmActionId = confirmActionId
        self.rejectActionId = rejectActionId
    }
}
public enum ServerDate {
    public static func time(_ value: String, timeZone: String) -> String {
        guard let date = parse(value), let zone = TimeZone(identifier: timeZone) else { return "Time unavailable" }
        return date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone))
    }
    // An event ending exactly at midnight does not occupy the following day.
    public static func occurs(_ event: CalendarEvent, on day: String, timeZone: String) -> Bool {
        // Device all-day events retain their calendar dates even when the profile uses another zone.
        let timeZone = event.isDeviceCalendarEvent && event.allDay == true ? (event.timeZone ?? timeZone) : timeZone
        guard TimeZone(identifier: timeZone) != nil,
              let end = parse(event.endAt), let beginning = parse(event.startAt), end > beginning else { return false }
        let dates = CalendarDates(timeZone: timeZone)
        return dates.key(beginning) <= day && dates.key(end.addingTimeInterval(-0.001)) >= day
    }
    public static func parse(_ value: String) -> Date? {
        // Value-style parsing avoids allocating two formatters per comparison in large agendas.
        if let instant = try? Date.ISO8601FormatStyle(includingFractionalSeconds: value.contains(".")).parse(value) {
            return instant
        }
        // Keep support for older payloads accepted only by Foundation's legacy formatter.
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
    public static func day(_ value: String, timeZone: String) -> String? {
        guard let date = parse(value), let zone = TimeZone(identifier: timeZone) else { return nil }
        return CalendarDates(timeZone: zone.identifier).key(date)
    }
}

public struct TaskStep: Codable, Identifiable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var completedAt: String?
    public var sortOrder: Int
}

public struct TaskRecurrence: Codable, Equatable, Sendable {
    public var frequency: String
    public var interval: Int
    public var byWeekday: String?
    public var until: String?
    public var count: Int?
}
