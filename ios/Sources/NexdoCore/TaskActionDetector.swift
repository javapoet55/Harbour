import Foundation

/// Conservative English V1 parser. Missing/ambiguous times remain unscheduled.
public struct DeterministicTaskActionDetector: TaskActionDetector {
    public init() {}
    public func detect(title: String, now: Date = Date(), timeZone: TimeZone = .current) -> DetectedTaskAction? {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^(?:(?:I need to|I have to|I want to|please|remind me to)\s+)"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"^send (?:an? )?email to\s+"#, with: "email ", options: [.regularExpression, .caseInsensitive])
        guard let regex = try? NSRegularExpression(pattern: #"^(contact|call|email|message|text|follow\s+up\s+with)\s+(.+)$"#, options: .caseInsensitive),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let verbRange = Range(match.range(at: 1), in: text), let tailRange = Range(match.range(at: 2), in: text) else { return nil }
        let verb = text[verbRange].lowercased()
        let explicit = Self.explicitDestination(text)
        let tail = explicit.map { $0.recipient.name + $0.suffix } ?? String(text[tailRange])
        guard tail.range(of: #"^(?:at|about|regarding|today|tomorrow|tonight|on)\b"#, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
        // A name also ends at "to", "for", "by", "before" or "after", so "Call electrician to fix the wiring" names the electrician.
        let separators = #"\s+(?:to\b|for\b|by\b|before\b|after\b|at\b|about\b|regarding\b|on\b|today\b|tomorrow\b|tonight\b|this\b|next\b|monday\b|tuesday\b|wednesday\b|thursday\b|friday\b|saturday\b|sunday\b)"#
        let nameEnd = tail.range(of: separators, options: [.regularExpression, .caseInsensitive])?.lowerBound ?? tail.endIndex
        let name = String(tail[..<nameEnd]).trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
        guard !name.isEmpty, name.count <= 100, name.split(separator: " ").count <= 5,
              name.rangeOfCharacter(from: .letters) != nil else { return nil }
        let intent: TaskActionIntent = verb == "call" ? .call : verb == "email" ? .email : ["message", "text"].contains(verb) ? .message : verb.hasPrefix("follow") ? .followUp : .contact
        let channel: TaskActionChannel? = intent == .call ? .call : intent == .email ? .email : intent == .message ? .message : nil
        let suffix = String(tail[nameEnd...])
        var context: String?
        if let about = suffix.range(of: #"\b(?:about|regarding|to|for)\s+"#, options: [.regularExpression, .caseInsensitive]) {
            var value = String(suffix[about.upperBound...])
            if let time = value.range(of: #"\s+(?:at\s+\d|tomorrow\b|tonight\b|on\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))"#, options: [.regularExpression, .caseInsensitive]) {
                value = String(value[..<time.lowerBound])
            }
            value = value.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
            if !value.isEmpty { context = value }
        }
        return DetectedTaskAction(intent: intent, contactName: name, preferredAction: channel,
                                  scheduledAt: parseTime(suffix, now: now, timeZone: timeZone), context: context)
    }


    /// A single explicit address in the recipient portion, never a number from the task context.
    private static func explicitDestination(_ title: String) -> (recipient: TaskActionRecipient, suffix: String)? {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^(?:(?:I need to|I have to|I want to|please|remind me to)\s+)"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"^send (?:an? )?email to\s+"#, with: "email ", options: [.regularExpression, .caseInsensitive])
        guard let verb = text.range(of: #"^(?:call|email)\s+"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        let email = text[verb].lowercased().hasPrefix("email")
        let tail = String(text[verb.upperBound...])
        let end = tail.range(of: #"\s+(?:about\b|regarding\b|to\b|for\b|at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|today\b|tomorrow\b|tonight\b|on\b|this\b|next\b|monday\b|tuesday\b|wednesday\b|thursday\b|friday\b|saturday\b|sunday\b)"#, options: [.regularExpression, .caseInsensitive])?.lowerBound ?? tail.endIndex
        let destination = String(tail[..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"[.,;]+$"#, with: "", options: .regularExpression)
        let pattern = email
            ? #"(?:^|[\s(<])([A-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+)[)>]?$"#
            : #"(?:^|\s|\()(\+?(?:\(\d{3}\)|\d)[\d ().-]*\d)\)?$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let match = regex.firstMatch(in: destination, range: NSRange(destination.startIndex..., in: destination)),
              let address = Range(match.range(at: 1), in: destination),
              let full = Range(match.range, in: destination) else { return nil }
        let value = String(destination[address])
        let namePart = String(destination[..<full.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"[(:,\s-]+$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+(?:at|with)(?:\s+(?:phone(?: number)?|number|email(?: address)?|address))?$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard namePart.range(of: #"[\d@]|\b(?:or|and|ext|extension)\b"#, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
        if !email {
            let digits = value.filter(\.isNumber)
            let valid = value.hasPrefix("+") ? (8...15).contains(digits.count) : (digits.count == 7 || digits.count == 10 || (digits.count == 11 && digits.hasPrefix("1")))
            guard valid else { return nil }
        }
        let name = namePart.isEmpty ? (email ? "there" : "Phone number") : namePart
        return (TaskActionRecipient(name: name, phone: email ? "" : value, email: email ? value : ""), String(tail[end...]))
    }

    public static func explicitTaskRecipient(_ title: String) -> TaskActionRecipient? {
        explicitDestination(title)?.recipient
    }

    /// The name to look up in Contacts: a leading "the", "a", "an", "my", "our" or "your" is dropped, so "the plumber"
    /// finds a contact saved as "Plumber". Cards and notifications keep the name as written ("Contact the plumber").
    public static func contactSearchName(_ name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let stripped = trimmed.replacingOccurrences(of: #"^(?:the|a|an|my|our|your)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
        return stripped.isEmpty ? trimmed : stripped
    }

    /// Whether `name` reads as a person ("Asha", "Mom", "Ravi Kumar") rather than a business or a role ("the
    /// plumber", "a dentist", "Bob's Plumbing", "City Dental"). A person's task needs no business search, so the
    /// action goes straight to Contacts instead of asking the task agent first (which failed offline for "Call Asha").
    /// Anything unclear counts as a business, which keeps the business check.
    public static func isPersonalName(_ name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, contactSearchName(trimmed) == trimmed else { return false }
        let words = trimmed.split(whereSeparator: { $0 == " " || $0 == "-" }).map(String.init)
        guard (1...3).contains(words.count), !trimmed.contains(where: \.isNumber),
              words.allSatisfy({ $0.first?.isUppercase == true }) else { return false }
        let lower = trimmed.lowercased()
        return !businessWords.contains { lower.contains($0) }
    }
    private static let businessWords = ["plumb", "electric", "clean", "repair", "service", "shop", "store", "market", "clinic", "dental",
        "dentist", "doctor", "hospital", "salon", "spa", "garage", "auto", "mechanic", "contractor", "handyman", "roof", "gutter", "pest",
        "movers", "moving", "landscap", "lawn", "pharmacy", "bank", "insurance", "office", "company", "inc", "llc", "ltd", "corp",
        "'s ", "’s ", "&", " and "]

    private func parseTime(_ value: String, now: Date, timeZone: TimeZone) -> Date? {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        let lower = value.lowercased()
        var hour: Int?; var minute = 0
        let pattern = #"\bat\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b"#
        if let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
           let match = re.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
           let h = Range(match.range(at: 1), in: value), let meridian = Range(match.range(at: 3), in: value),
           let number = Int(value[h]), (1...12).contains(number) {
            if let m = Range(match.range(at: 2), in: value) { minute = Int(value[m]) ?? 0 }
            guard minute < 60 else { return nil }
            hour = number % 12 + (value[meridian].lowercased().hasPrefix("p") ? 12 : 0)
        } else if lower.contains("morning") { hour = 9 }
        else if lower.contains("afternoon") { hour = 14 }
        else if lower.contains("tonight") || lower.contains("evening") { hour = 19 }
        let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
        var day = calendar.startOfDay(for: now)
        var explicitDay = false
        if lower.contains("tomorrow") { day = calendar.date(byAdding: .day, value: 1, to: day)!; explicitDay = true }
        else if let index = weekdays.firstIndex(where: { lower.range(of: "\\b" + $0 + "\\b", options: .regularExpression) != nil }) {
            var delta = (index + 1 - calendar.component(.weekday, from: now) + 7) % 7
            if lower.contains("next ") && delta == 0 { delta = 7 }
            day = calendar.date(byAdding: .day, value: delta, to: day)!; explicitDay = true
            if hour == nil { hour = 9 }
        } else if lower.contains("today") || lower.contains("tonight") { explicitDay = true }
        guard let hour else { return nil }
        guard var result = calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) else { return nil }
        if !explicitDay && result <= now { result = calendar.date(byAdding: .day, value: 1, to: result)! }
        return result
    }
}

public enum TaskActionClarification {
    public static func isCandidate(_ title: String) -> Bool {
        let words = title.split(whereSeparator: { $0.isWhitespace })
        let workVerbs = ["finish", "write", "draft", "review", "read", "prepare", "submit", "send", "pay", "buy", "book", "schedule", "research", "complete", "practice", "study", "walk", "clean", "exercise", "build", "fix", "plan", "outline", "create", "go"]
        return !words.isEmpty && words.count <= 4 && title.count <= 100
            && !workVerbs.contains(words.first?.lowercased() ?? "")
            && DeterministicTaskActionDetector().detect(title: title) == nil
    }
    public static func nextStepTitle(_ text: String) -> String? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.count <= 200, value.split(whereSeparator: { $0.isWhitespace }).count >= 2 else { return nil }
        return value
    }
    public static func title(verb: String, contact: String) -> String? {
        let name = contact.trimmingCharacters(in: .whitespacesAndNewlines)
        guard ["Call", "Message", "Email"].contains(verb), !name.isEmpty, name.count <= 100 else { return nil }
        let result = "\(verb) \(name)"
        guard DeterministicTaskActionDetector().detect(title: result) != nil else { return nil }
        return result
    }
}
