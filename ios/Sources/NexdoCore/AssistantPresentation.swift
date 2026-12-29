import Foundation

extension AssistantTurn {
    /// Prefer the server's ordered response sections. Older/non-briefing responses
    /// retain their actual data in cards rather than disappearing or showing invented zeros.
    public var displaySections: [Section] {
        if let sections = visual.sections, !sections.isEmpty {
            return sections.map { section in
                Section(title: section.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "next step" ? "AI Response" : section.title, items: section.items)
            }
        }
        var sections: [Section] = []
        if let items = visual.appointments, !items.isEmpty { sections.append(Section(title: "Calendar appointments", items: items)) }
        if let items = visual.tasks, !items.isEmpty { sections.append(Section(title: "Tasks", items: items)) }
        if let items = visual.overdue, !items.isEmpty { sections.append(Section(title: "Overdue", items: items)) }
        if let next = visual.next, !next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { sections.append(Section(title: "AI Response", items: [next])) }
        // The summary is no longer a separate introduction. Preserve answers
        // from servers that supply only a summary or spoken text.
        if sections.isEmpty {
            let answer = visual.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? spoken : visual.summary
            if !answer.isEmpty { sections.append(Section(title: "AI Response", items: [answer])) }
        }
        return sections
    }
}

/// Legacy prose is not evidence of an actionable task or a schedule conflict.
public enum BriefContent {
    /// Only split the exact server-generated Today summary, never arbitrary AI prose.
    public static func todayCommitmentCounts(title: String, item: String) -> (appointments: Int, tasks: Int)? {
        guard title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "today at a glance",
              let pattern = try? NSRegularExpression(pattern: #"^\s*(\d+)\s+calendar appointments?\s*·\s*(\d+)\s+open tasks?\s*$"#, options: .caseInsensitive),
              let match = pattern.firstMatch(in: item, range: NSRange(item.startIndex..., in: item)),
              let appointmentsRange = Range(match.range(at: 1), in: item),
              let tasksRange = Range(match.range(at: 2), in: item),
              let appointments = Int(item[appointmentsRange]), let tasks = Int(item[tasksRange]) else { return nil }
        return (appointments, tasks)
    }

    public static func isUseful(_ text: String) -> Bool {
        let value = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "’", with: "'")
        if value.isEmpty { return false }
        return !["none detected", "nothing to report", "no tasks", "no open focus", "no matching actionable", "no calendar appointment", "no hard,", "no conflicts", "no schedule conflicts", "there's no overloaded", "the main risk is drift", "the main live planning focus", "past contact and admin tasks", "task calendar link(s) changed outside", "their current calendar blocks are protected"].contains { value.contains($0) }
    }
    /// A bullet that says there is nothing ("No deadlines appear to fall today."): shown, but not an item to count.
    public static func isEmptyStatement(_ text: String) -> Bool {
        let value = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "^\\d+[.)]\\s*", with: "", options: .regularExpression)
        return ["no ", "none ", "none.", "nothing ", "there are no ", "there is no ", "there's no ", "there aren't any ", "there isn't any ",
                "you have no ", "you don't have any ", "you do not have any "].contains { value.hasPrefix($0) }
    }
    /// What a section's badge and its page count: its items, leaving out bullets that only say there is nothing.
    /// Counting every bullet put "Upcoming Deadlines 2" over "No deadlines appear to fall today".
    public static func itemCount(_ items: [String]) -> Int { items.filter { !isEmptyStatement($0) }.count }
    public static func taskTitleMatches(_ title: String, text: String) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "^\\d+[.)]\\s*", with: "", options: .regularExpression)
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return false }
        return value.caseInsensitiveCompare(name) == .orderedSame ||
            value.range(of: "^" + NSRegularExpression.escapedPattern(for: name) + "(?:\\s+[—–-]\\s+|[:,.]\\s+|\\s+is\\s+)", options: [.regularExpression, .caseInsensitive]) != nil
    }
}

/// Read-only fallback for an assistant that sent a separate task card without
/// a conversation ID. Never turn a saved answer into an action or an approval.
struct AskTaskReadback {
    private let items: [String]
    private var offset = 0
    private let expires: Date

    /// Whole questions only. Filters, edits and proposals stay with the assistant.
    static func asksToday(_ text: String) -> Bool {
        let phrase = SpokenTurn(text).phrase
            .replacingOccurrences(of: #"^(?:please |can you |could you |would you )+| please$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"^tell me (?=how many )"#, with: "", options: .regularExpression)
        return [
            #"^(?:how many|what|which) (?:open |pending )?tasks?(?: (?:do )?i have| (?:i have|ive) got| have i got| are there| are on my list| are scheduled| are left)?(?: for)? today$"#,
            #"^(?:what are|whatre|which are|list|show|read|tell)(?: me)?(?: all)?(?: my| the)? (?:open |pending )?tasks?(?: for)? today$"#,
            #"^(?:do i have|are there)(?: any)? (?:open |pending )?tasks?(?: for)? today$"#,
            #"^(?:whats|what is) on my (?:task|to do) list(?: for)? today$"#,
            #"^(?:(?:list|read|show me) )?(?:my )?(?:tasks? (?:for )?today|todays tasks?)$"#
        ].contains { phrase.range(of: $0, options: .regularExpression) != nil }
    }

    static func todayTurn(_ today: ScheduleIntelligenceResponse.Today, now: Date = Date()) -> AssistantTurn? {
        guard today.day == CalendarDates(timeZone: today.timeZone).key(now),
              let zone = TimeZone(identifier: today.timeZone) else { return nil }
        let time = DateFormatter()
        time.timeZone = zone
        time.timeStyle = .short
        let rows = today.timeline.filter { $0.kind == "task" }.map { item in
            guard !item.allDay, let date = ServerDate.parse(item.startAt) else { return item.title }
            return item.title + (item.deadlineOnly ? ", due at " : " at ") + time.string(from: date)
        }
        guard today.tasks == rows.count else { return nil }
        let summary = rows.isEmpty ? "You have no open tasks for today." :
            "You have \(rows.count) open \(rows.count == 1 ? "task" : "tasks") for today."
        return AssistantTurn(createdTaskId: nil, spoken: summary,
            visual: .init(summary: summary, sections: nil, tasks: rows),
            contextActionId: nil, confirmation: nil, executive: nil)
    }

    init?(_ turn: AssistantTurn, question: String, now: Date = Date()) {
        guard turn.confirmation == nil, turn.createdTaskId == nil, turn.executive == nil else { return nil }
        let summary = turn.spoken.isEmpty ? turn.visual.summary : turn.spoken
        guard summary.range(of: #"\b(?:[0-9]+|one|two|three|four|five|six|seven|eight|nine|ten) (?:open |pending |scheduled )?tasks?\b"#, options: [.regularExpression, .caseInsensitive]) != nil,
              question.range(of: #"\b(?:tasks?|to[ -]?dos?|today|schedule|agenda)\b"#, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        let sections = (turn.visual.sections ?? []).filter {
            $0.title.range(of: #"\btasks?\b"#, options: [.regularExpression, .caseInsensitive]) != nil
        }
        let rows = turn.visual.tasks ?? []
        items = (rows.isEmpty ? sections.flatMap(\.items) : rows)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard !items.isEmpty else { return nil }
        expires = now.addingTimeInterval(30 * 60)
    }

    enum Request { case repeatList, more, item(Int) }
    static func request(_ query: String) -> Request? {
        let words = SpokenTurn(query).phrase
        switch words {
        case "what are those", "what are they", "what are the two tasks", "what are the 2 tasks", "what are those 2 tasks", "what are those two", "what are those 2", "what are my tasks", "what are these", "what were those", "which ones",
             "what are those tasks", "what are the tasks", "what are those two tasks", "what are the names",
             "list them", "read them", "tell me both", "tell me what they are", "read those tasks",
             "what time are they", "when are they due": return .repeatList
        case "more", "next", "continue", "keep going", "read the rest": return .more
        default:
            for (index, word) in ["first", "second", "third", "fourth", "fifth"].enumerated() {
                if ["what is the \(word) one", "whats the \(word) one", "what is the \(word) task",
                    "when is the \(word) one", "what time is the \(word) one", "read the \(word) one"].contains(words) {
                    return .item(index)
                }
            }
            return nil
        }
    }

    private func page(_ start: Int) -> String {
        let rows = items.dropFirst(start).prefix(3)
        return rows.map { ".!?".contains($0.last ?? " ") ? $0 : $0 + "." }.joined(separator: " ")
            + (start + rows.count < items.count ? " Say “more” to hear the rest." : "")
    }

    func includingNames(in summary: String) -> String {
        guard !items.prefix(3).contains(where: { summary.localizedCaseInsensitiveContains($0) }) else { return summary }
        return summary + " " + page(0)
    }

    mutating func answer(_ request: Request, now: Date = Date()) -> String? {
        guard now < expires else { return nil }
        switch request {
        case .repeatList: offset = 0
        case .more:
            guard offset + 3 < items.count else { return "That’s the end of the list." }
            offset += 3
        case .item(let index):
            return items.indices.contains(index) ? items[index] : "There’s no such task on that list."
        }
        return page(offset)
    }
}
