import Foundation

/// A reminder this device shows by itself for a moment or a scheduled wish.
public struct MomentReminder: Equatable, Sendable {
    public let id: String
    public let date: Date
    public let body: String
    public init(id: String, date: Date, body: String) { self.id = id; self.date = date; self.body = body }
    /// Identifies an already scheduled notification with the same account, time and words.
    public func signature(owner: String) -> String { "\(owner)|\(id)|\(Int64((date.timeIntervalSince1970 * 1000).rounded()))|\(body)" }

    /// Every reminder still ahead, soonest first.
    public static func upcoming(_ moments: [ImportantMoment], now: Date) -> [MomentReminder] {
        var result: [MomentReminder] = []
        var preparedGroups = Set<String>()
        for moment in moments where moment.enabled {
            if let settings = FestivalSettings.read(moment.festivalSettings), settings.preparationMinutes > 0, preparedGroups.insert(settings.groupID).inserted {
                let draftTime = settings.draftSendDate.flatMap { ISO8601DateFormatter().date(from: $0) }
                let sameDayDraft = draftTime.flatMap { MomentDates.day($0, zone: moment.timeZoneID) == moment.nextOccurrence ? $0 : nil }
                if let occurrenceTime = moment.upcomingDelivery?.date ?? sameDayDraft ?? FestivalValidation.instant(day: moment.nextOccurrence, hour: 8, minute: 0, zone: moment.timeZoneID),
                   let when = settings.preparationDate(occurrence: occurrenceTime, zone: moment.timeZoneID), when > now {
                    result.append(MomentReminder(id: moment.id, date: when, body: "Review your upcoming wish."))
                }
            }
        }
        let enabledDrafts = Set(moments.filter(\.enabled).flatMap { $0.drafts.map(\.id) })
        for plan in moments.flatMap({ $0.drafts.flatMap { $0.plans ?? [] } }) where plan.editable && enabledDrafts.contains(plan.draftID) {
            let date = plan.date
            if !plan.automaticDelivery && date > now {
                result.append(MomentReminder(id: plan.id, date: date, body: plan.channel == "messages" ? "Your wish is ready. Open Nexdo, then tap Send in Messages." : "Your wish is ready. Open Nexdo to send it."))
            }
            if plan.reminderOffset == 60 && date.addingTimeInterval(-3600) > now {
                result.append(MomentReminder(id: plan.id, date: date.addingTimeInterval(-3600), body: "Your scheduled wish is due in one hour."))
            }
        }
        return result.sorted { $0.date < $1.date }
    }
}

/// While the app stays open, Important Moments are read again after a quarter of an hour, or as soon as the clock
/// itself changes what they show.
public enum MomentRefresh {
    public static let interval: TimeInterval = 15 * 60
    /// How long an automatic wish may take to report that it was sent.
    static let sending: TimeInterval = 10 * 60

    public static func isDue(_ moments: [ImportantMoment], lastRead: Date?, now: Date, timeZone: TimeZone = .current) -> Bool {
        guard let lastRead, lastRead <= now, now.timeIntervalSince(lastRead) < interval else { return true }
        func passed(_ date: Date?) -> Bool { date.map { $0 > lastRead && $0 <= now } ?? false }
        // A new day changes "today", "In 3 days" and which occurrence comes next.
        if Set(moments.map(\.timeZoneID) + [timeZone.identifier]).contains(where: { MomentDates.day(lastRead, zone: $0) != MomentDates.day(now, zone: $0) }) { return true }
        if moments.contains(where: { passed($0.snoozedUntil.flatMap(ServerDate.parse)) }) { return true }
        for plan in moments.flatMap({ $0.drafts.flatMap { $0.plans ?? [] } }) {
            let date = plan.date
            if passed(date) { return true }
            if plan.automaticDelivery, ["SCHEDULED", "SENDING"].contains(plan.status), date <= now, now.timeIntervalSince(date) < sending { return true }
        }
        return MomentReminder.upcoming(moments, now: lastRead).contains { $0.date <= now }
    }
}
