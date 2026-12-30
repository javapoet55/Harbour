import Foundation
import CryptoKit

/// Decide readiness from captured PCM, not elapsed recorder time or a decibel meter.
/// Silent frames can prompt the user to speak, but never start recognition.
struct TaskVoiceSignal {
    enum Event { case ready, speech, pause, restart, silent, none }
    private var elapsed = 0.0
    private var ready = false
    private var voiced = 0.0
    private var speechDuration = 0.0
    private var quietDuration = 0.0
    private var floor: Float = -60
    private let retry: Bool
    private let askMode: Bool

    private let minimumSpeech: Double

    init(retry: Bool = false, shortAnswer: Bool = false, askMode: Bool = false) {
        self.askMode = askMode
        self.retry = retry
        // A single "no" can be shorter than a normal task utterance.
        minimumSpeech = shortAnswer ? 0.16 : 0.32
    }

    // An audio engine can start successfully without ever delivering a buffer.
    // Give Ask users time to speak after the greeting on noise-suppressed routes.
    var startupTimeout: Double { retry ? 6 : (askMode ? 4 : 1.5) }
    var startupFailure: Event { ready ? .none : (retry ? .silent : .restart) }

    mutating func sample(seconds: Double, rms: Float, peak: Float) -> Event {
        guard seconds > 0, rms.isFinite, peak.isFinite else { return .none }
        elapsed += seconds
        if !ready {
            // Even quiet room noise is enough to open the gate. Never reject
            // a completed utterance on the basis of a speech threshold.
            if peak > 0 {
                ready = true
                return .ready
            }
            return elapsed >= startupTimeout ? startupFailure : .none
        }
        let average = 20 * log10(max(rms, 0.0000001))
        let threshold = min(-32, max(-55, floor + 10))
        floor = min(average, floor * 0.93 + average * 0.07)
        if average > threshold {
            voiced += seconds
            quietDuration = 0
            speechDuration += seconds
            return voiced >= 0.12 ? .speech : .none
        }
        voiced = 0
        quietDuration += seconds
        // Some recognizers deliver no words until endAudio(). A sustained
        // utterance followed by quiet can finish capture, never create a task.
        guard quietDuration >= 0.9 else { return .none }
        let ended = speechDuration >= minimumSpeech
        speechDuration = 0
        return ended ? .pause : .none
    }
}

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

/// Match complete replies only. A correction like "No, make that noon"
/// or a task containing "no" still belongs to the planner.
enum TaskFollowUpAnswer {
    case decline, accept, next, other

    init(_ transcript: String) {
        let phrase = transcript.lowercased().replacingOccurrences(of: "’", with: "'")
            .split { !$0.isLetter && !$0.isNumber && $0 != "'" }.joined(separator: " ")
        switch phrase {
        case "no", "nope", "nah", "no thanks", "no thank you", "no i'm good",
             "no that's all", "no that's it", "no nothing else", "nothing else",
             "that's all", "that's it", "that's all thanks", "that's all thank you",
             "i'm done", "i'm good", "all done", "done", "no more", "no more tasks":
            self = .decline
        case "next", "next task", "next please", "next task please", "please next", "please next task":
            self = .next
        case "yes", "yep", "yeah", "yes please", "sure", "one more":
            self = .accept
        default:
            self = .other
        }
    }
}

/// Speak the saved time in the account's calendar, including near midnight.
enum SpokenTaskConfirmation {
    static func when(_ date: Date, timeZone: String, now: Date = Date()) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
        let time = date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: calendar.timeZone))
        if calendar.isDate(date, inSameDayAs: now) { return "today at " + time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
           calendar.isDate(date, inSameDayAs: tomorrow) { return "tomorrow at " + time }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: calendar.timeZone))
    }
}

/// One welcome per presentation, including microphone retries and resumes.
struct SpokenTaskWelcome {
    private var greeted = false

    mutating func take(profileName: String, calendarOnly: Bool = false) -> String? {
        guard !greeted else { return nil }
        greeted = true
        let first = ProfileName.firstName(from: profileName) ?? ""
        let usable = first.count <= 40 && first.first?.isLetter == true &&
            first.allSatisfy { $0.isLetter || "-’'".contains($0) }
        let name = usable ? first : "there"
        if calendarOnly { return "Hi \(name)! What event would you like to add?" }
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
    // Older servers omit this for ordinary AM/PM and scheduling clarifications.
    var resetPending: Bool? = nil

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

/// A reply to the overlap prompt is a local command, never a planner request.
enum CalendarConflictChoice: Equatable {
    case save, dictateAgain, cancel, unclear

    static func duplicatePrompt(times: [String], retry: Bool) -> String {
        if retry { return "Please say a different time with A M or P M, or say cancel." }
        let choices = times.isEmpty ? "" : " I found " + times.joined(separator: " or ") + "."
        return "That event is already on your calendar at that time." + choices +
            " What other time would you like? You can also say cancel."
    }

    static let prompt = "That time conflicts. I couldn’t confirm a nearby opening. What other time would you like? Say a time with AM or PM, save anyway, or cancel."
    static let retry = "Please say a different time with AM or PM, save anyway, or cancel."

    init(_ words: String) {
        let command = words.lowercased().split { $0.isWhitespace || $0.isPunctuation }.joined(separator: " ")
        switch command {
        case "save anyway", "save it anyway", "yes save anyway", "yes save it anyway", "save anyway please":
            self = .save
        case "dictate again", "try again", "start over", "change the time", "reschedule":
            self = .dictateAgain
        case "cancel", "cancel it", "no", "stop", "never mind", "nevermind", "don t save", "do not save":
            self = .cancel
        default: self = .unclear
        }
    }
}

// Working-hour suggestions can be empty for evening appointments. Query only
// the window needed to check full-length alternatives around the requested time.
struct NearbyCalendarTimes {
    private let start: Date
    private let duration: TimeInterval
    private let from: Date
    private let to: Date

    init?(_ event: SpokenCalendarPlan.Appointment, zone: TimeZone, now: Date = Date()) {
        guard let start = ServerDate.parse(event.startAt), let end = ServerDate.parse(event.endAt) else { return nil }
        self.init(start: start, end: end, zone: zone, now: now)
    }

    init?(start: Date, end: Date, zone: TimeZone, now: Date = Date()) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard start > now, end > start, let day = calendar.dateInterval(of: .day, for: start),
              end <= day.end else { return nil }
        self.start = start
        duration = end.timeIntervalSince(start)
        from = max(now, day.start, start.addingTimeInterval(-10800))
        to = min(day.end, end.addingTimeInterval(10800))
    }

    static func clockReply(_ words: String, original: Date, zone: TimeZone) -> Date? {
        let hours = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
        let text = words.lowercased()
            .replacingOccurrences(of: #"(?<=\d)\.(?=\d{2}\b|\d{2}[ap])"#, with: ":", options: .regularExpression)
            .replacingOccurrences(of: ".", with: "")
            .split(whereSeparator: \.isWhitespace)
            .map { word in hours.firstIndex(of: String(word)).map { String($0 + 1) } ?? String(word) }
            .joined(separator: " ").trimmingCharacters(in: .punctuationCharacters)
        guard let match = text.wholeMatch(of: #/(?:(?:at|try|make it|how about|change it to|move it to) )?(0?[1-9]|1[0-2])(?::([0-5][0-9]))? ?([ap]) ?m(?: instead| please)?/#),
              let hour = Int(match.1) else { return nil }
        let minute = match.2.flatMap { Int($0) } ?? 0
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let clock = hour % 12 + (match.3 == "p" ? 12 : 0)
        guard let start = calendar.date(bySettingHour: clock, minute: minute, second: 0,
                                        of: original, matchingPolicy: .strict),
              calendar.isDate(start, inSameDayAs: original),
              !calendar.isDate(start, equalTo: original, toGranularity: .minute),
              calendar.date(bySettingHour: clock, minute: minute, second: 0, of: original,
                            matchingPolicy: .strict, repeatedTimePolicy: .last) == start else { return nil }
        return start
    }

    var arguments: [String: String] {
        let iso = ISO8601DateFormatter()
        return ["from": iso.string(from: from), "to": iso.string(from: to)]
    }

    private struct Schedule: Decodable {
        struct Event: Decodable { let startAt, endAt: String }
        struct TaskBlock: Decodable { let startAt: String; let durationMin: Int }
        let success: Bool
        let events: [Event]
        let tasks: [TaskBlock]
        let warnings: [String]?
        let truncated: Bool?
    }

    func suggestions(_ data: Data, focusUntil: Date?, now: Date = Date()) -> [String] {
        guard let schedule = try? JSONDecoder().decode(Schedule.self, from: data),
              schedule.success, schedule.truncated != true, schedule.warnings?.isEmpty != false else { return [] }
        var busy: [DateInterval] = []
        for event in schedule.events {
            guard let a = ServerDate.parse(event.startAt), let b = ServerDate.parse(event.endAt), b > a else { return [] }
            busy.append(DateInterval(start: a, end: b))
        }
        for task in schedule.tasks {
            guard let a = ServerDate.parse(task.startAt), task.durationMin > 0 else { return [] }
            busy.append(DateInterval(start: a, duration: Double(task.durationMin) * 60))
        }
        // An unexplained conflict may be an active focus session on another device.
        guard busy.contains(where: { $0.start < start.addingTimeInterval(duration) && $0.end > start })
                || (focusUntil ?? now) > start else { return [] }
        var candidates: [Date] = []
        let earliest = max(from, focusUntil ?? now, now)
        var time = Date(timeIntervalSince1970: ceil(earliest.timeIntervalSince1970 / 900) * 900)
        while time.addingTimeInterval(duration) <= to {
            let finish = time.addingTimeInterval(duration)
            if time > now, time != start, !busy.contains(where: { $0.start < finish && $0.end > time }) {
                candidates.append(time)
            }
            time.addTimeInterval(900)
        }
        let earlier = candidates.last { $0 < start }
        let later = candidates.first { $0 > start }
        var picks = [earlier, later].compactMap { $0 }
        if let first = picks.first, picks.count == 1 {
            let others = candidates.filter { abs($0.timeIntervalSince(first)) >= duration }
            if let next = earlier == nil ? others.first : others.last { picks.append(next) }
        }
        let iso = ISO8601DateFormatter()
        return picks.sorted().map { iso.string(from: $0) }
    }
}

/// Calendar drafts never inherit task defaults, identifiers, or conflict approval.
struct SpokenCalendarPlan: Decodable, Sendable {
    enum Action: String, Decodable { case review, clarify, finish }
    let action: Action
    let title, startAt, endAt, location, notes, question: String?

    struct Appointment: Encodable, Sendable {
        let title, startAt, endAt, location, notes: String
        var allowScheduleConflict: Bool?

        func moving(to instant: String, minutes: Int? = nil, now: Date = Date()) -> Appointment? {
            guard let start = ServerDate.parse(startAt), let end = ServerDate.parse(endAt),
                  let proposed = ServerDate.parse(instant), proposed > now else { return nil }
            let duration = minutes.map { TimeInterval($0 * 60) } ?? end.timeIntervalSince(start)
            guard duration > 0, duration <= 7 * 86400 else { return nil }
            let finish = ISO8601DateFormatter().string(from: proposed.addingTimeInterval(duration))
            return Appointment(title: title, startAt: instant, endAt: finish, location: location, notes: notes)
        }

        // Only a final, unambiguous clock reply may change the draft. Keep
        // the original local day, duration and details. Never inherit approval.
        func movingAfterDuplicate(_ words: String, in zone: TimeZone, now: Date = Date()) -> Appointment? {
            guard let original = ServerDate.parse(startAt),
                  let date = NearbyCalendarTimes.clockReply(words, original: original, zone: zone) else { return nil }
            return moving(to: ISO8601DateFormatter().string(from: date), now: now)
        }

        func displayRange(in zone: TimeZone) -> String? {
            guard let start = ServerDate.parse(startAt), let end = ServerDate.parse(endAt) else { return nil }
            var calendar = Calendar.current
            calendar.timeZone = zone
            let sameDay = calendar.isDate(start, inSameDayAs: end)
            let full = Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: zone)
            let time = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)
            return start.formatted(full) + " – " + end.formatted(sameDay ? time : full)
        }
    }

    func appointment(now: Date = Date()) throws -> Appointment {
        guard action == .review, let title = title?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty, title.count <= 200, let startAt, let endAt,
              let start = ServerDate.parse(startAt), let end = ServerDate.parse(endAt),
              start > now, end > start, end.timeIntervalSince(start) <= 7 * 86400,
              (location ?? "").count <= 200, (notes ?? "").count <= 1000
        else { throw VoiceTaskValidationError.invalid }
        return Appointment(title: title, startAt: startAt, endAt: endAt,
                           location: location ?? "", notes: notes ?? "")
    }
}

/// One replaceable recording in the app's purgeable, non-backed-up cache.
struct AskWelcomeCache: Sendable {
    let file: URL
    var checking: Self { Self(file: file.appendingPathExtension("checking")) }
    static let checkingLine = "Checking…"
    static var device: Self? {
        #if os(iOS)
        return Self(file: URL.cachesDirectory.appendingPathComponent("ask-welcome-v1"))
        #else
        return nil
        #endif
    }

    private func digest(owner: String, line: String, audio: Data) -> Data {
        var hash = SHA256()
        hash.update(data: Data("marin-v1\0\(owner)\0\(line)\0".utf8))
        hash.update(data: audio)
        return Data(hash.finalize())
    }

    func load(owner: String, line: String) -> Data? {
        guard let data = try? Data(contentsOf: file), data.count > 32 else { return nil }
        let audio = Data(data.dropFirst(32))
        guard data.prefix(32) == digest(owner: owner, line: line, audio: audio) else {
            clear()
            return nil
        }
        return audio
    }

    func save(_ audio: Data, owner: String, line: String) {
        guard audio.count > 44, audio.count <= 480_044, audio.starts(with: "RIFF".utf8),
              audio[8..<12].elementsEqual("WAVE".utf8) else { return }
        let data = digest(owner: owner, line: line, audio: audio) + audio
        try? data.write(to: file, options: [.atomic, .completeFileProtection])
    }

    func clear() { try? FileManager.default.removeItem(at: file) }
}

enum AskReplyVoice: String {
    case standard, realtime

    // Keep the whole answer together for screening. The Realtime endpoint
    // accepts at most 500 UTF-16 units. Never split a line to evade that check.
    func forReply(_ text: String) -> Self {
        text.utf16.count <= 500 ? self : .standard
    }

    static func greeting(_ name: String) -> String {
        "Hi \(safeFirstName(name) ?? "there"), how may I help you?"
    }

    static func farewell(_ name: String) -> String {
        safeFirstName(name).map { "Bye, \($0)!" } ?? "Bye!"
    }

    // Only vary the spoken line. Keep names in captions and the profile intact.
    static func warmFarewell(_ line: String, name: String) -> String {
        guard let first = safeFirstName(name), let last = first.last,
              line == farewell(name) || line == taskFarewell(name) else { return line }
        let ending = last.lowercased()
        let goodbye = ["a", "i", "o", "u"].contains(ending)
            ? "Bye, \(first)\(String(repeating: ending, count: 3))!"
            : "Byee, \(first)!"
        return String(line.dropLast(farewell(name).count)) + goodbye
    }

    static func calendarCheckIn(_ name: String) -> String {
        "Hi \(safeFirstName(name) ?? "there"), are you there?"
    }

    static func taskFarewell(_ name: String) -> String {
        "You’re all set. " + farewell(name)
    }

    private static func safeFirstName(_ name: String) -> String? {
        guard let first = ProfileName.firstName(from: name), first.count <= 40,
              first.first?.isLetter == true,
              first.allSatisfy({ $0.isLetter || "-’'".contains($0) }) else { return nil }
        return first
    }
}

/// Only whole commands control a session. "No, I meant Tuesday" is a correction.
struct SpokenTurn {
    let phrase: String
    init(_ text: String) {
        phrase = text.lowercased().filter { $0 != "'" && $0 != "’" && $0 != "." }
            .split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }
    func interrupts(_ spoken: String) -> Bool {
        let output = Set(SpokenTurn(spoken).phrase.split(separator: " "))
        let input = phrase.split(separator: " ")
        guard !input.isEmpty, !output.isEmpty else { return false }
        if endsSession || ["stop", "stop talking", "cancel", "no", "yes", "wait", "pause", "actually", "correction", "hold on", "one moment"].contains(phrase) {
            return input.allSatisfy { !output.contains($0) }
        }
        return input.filter { !output.contains($0) }.count >= 2
    }
    func option(count: Int) -> (index: Int, minutes: Int?)? {
        var words = phrase
        var minutes: Int?
        if let range = words.range(of: #" (?:but |and )?(?:make it |make that |for )?([0-9]{1,4}) minutes?$"#, options: .regularExpression) {
            guard let value = words[range].split(separator: " ").compactMap({ Int($0) }).first, (1...1440).contains(value) else { return nil }
            minutes = value
            words.removeSubrange(range)
        }
        switch words {
        case "first", "the first one", "first one", "option one", "option 1":
            return count >= 1 ? (0, minutes) : nil
        case "second", "the second one", "second one", "option two", "option 2", "later", "the later one":
            return count == 2 ? (1, minutes) : nil
        case "earlier", "the earlier one": return count == 2 ? (0, minutes) : nil
        default: return nil
        }
    }
    // Only consume a whole sign-off. A polite lead-in can still contain a request.
    // Keep standalone thanks specific to Ask AI, outside task/calendar prompts.
    var endsAskSession: Bool {
        if endsSession { return true }
        var rest = phrase[...]
        for prefix in ["okay ", "ok ", "alright "] where rest.hasPrefix(prefix) {
            rest = rest.dropFirst(prefix.count)
            break
        }
        let closings = ["thank you very much", "thank you so much", "thank you", "thanks so much", "thanks",
                        "i am done", "im done", "all done", "thats all", "that is all", "goodbye", "good bye", "bye"]
        while !rest.isEmpty {
            guard let closing = closings.first(where: { rest == $0 || rest.hasPrefix($0 + " ") }) else { return false }
            rest = rest.dropFirst(closing.count).drop(while: { $0 == " " })
            if rest.isEmpty || rest == "for now" { return true }
        }
        return false
    }

    var endsSession: Bool {
        ["im done for now", "i am done for now", "thats all for now", "goodbye", "good bye",
         "bye", "bye bye", "stop listening", "end conversation", "cancel", "never mind", "nevermind",
         "im done", "i am done", "thats all", "that is all", "thats all thanks", "thats all thank you", "all done", "cancel that request"].contains(phrase)
    }
    var recall: Bool { ["what did you save", "what did you add", "what did i just add"].contains(phrase) }
    var undo: Bool { ["undo", "undo that", "undo the last one", "undo last"].contains(phrase) }
    var unfinished: Bool {
        guard let last = phrase.split(separator: " ").last else { return true }
        return ["at", "and", "with", "actually", "um", "uh", "for", "to", "on", "until", "meant", "around", "from"].contains(last)
    }
    struct Timing {
        var answer = 450, normal = 950, fragment = 1900, hesitation = 2300
    }
    func pauseMS(expectingAnswer: Bool, timing: Timing = Timing()) -> Int {
        if unfinished { return timing.hesitation }
        if endsSession || (expectingAnswer && ["am", "pm", "yes", "no", "no thanks", "nope", "noon", "midnight"].contains(phrase)) {
            return timing.answer
        }
        let last = phrase.split(separator: " ").last
        let numbers = "one two three four five six seven eight nine ten eleven twelve thirty fifteen forty twenty".split(separator: " ")
        if phrase.last?.isNumber == true || last.map({ numbers.contains($0) }) == true
            || (!expectingAnswer && !phrase.contains(" ")) { return timing.fragment }
        return timing.normal
    }
}

struct SpokenDraft {
    enum Field { case period, time, date, details }
    struct Answer { let field: Field; let value: String }
    private(set) var answers: [Answer] = []
    private(set) var field = Field.details
    private(set) var question: String?
    private(set) var revision = 0
    var misses = 0
    // Legacy API only. Keep the original request intact even after repeated misses.
    var pending: String? { answers.isEmpty ? nil : answers.map(\.value).joined(separator: " ") }
    mutating func clarify(_ text: String, question: String) -> Bool {
        let words = SpokenTurn(question).phrase.split(separator: " ")
        let next: Field
        if words.contains("am") && words.contains("pm") { next = .period }
        else if words.contains("date") || words.contains("day") { next = .date }
        else if words.contains("time") { next = .time }
        else { next = .details }
        if self.question != nil && field == next { misses += 1 } else { misses = 0 }
        guard misses < 2, answers.count < 8, (pending?.utf16.count ?? -1) + 1 + text.utf16.count <= 1000 else { return false }
        answers.append(Answer(field: field, value: text))
        revision += 1
        self.question = question
        field = next
        return true
    }
}

/// Session-local, read-only history. Never feed a receipt back into a write.
struct VoiceTurnMemory {
    private var entries: [(id: String, text: String)] = []
    mutating func remember(_ text: String, id: String) {
        entries.removeAll { $0.id == id }
        entries.append((id, text))
        if entries.count > 8 { entries.removeFirst() }
    }
    func recall(_ turn: SpokenTurn) -> String? {
        guard !entries.isEmpty else { return nil }
        switch turn.phrase {
        case "repeat that", "say that again", "repeat your answer", "what was the last one":
            return entries.last?.text
        case "what was the first one", "repeat the first one": return entries.first?.text
        case "what was the second one", "repeat the second one":
            return entries.count < 2 ? "I only have one item so far." : entries[1].text
        case "what was the previous one", "repeat the previous one":
            return entries.dropLast().last?.text ?? "There is no earlier item."
        case "what did you save", "what did you add", "what did i just add", "recap this session":
            return entries.suffix(3).map(\.text).joined(separator: " ")
        default: return nil
        }
    }
}

extension SpokenTurn {
    // Preserve thinking time on fragments. Shorten only definite turn boundaries.
    var quickReply: Bool {
        endsSession || recall || ["stop", "stop talking", "wait", "repeat that", "say that again"].contains(phrase)
    }
}
