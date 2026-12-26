import Foundation
import Testing
@testable import NexdoCore

private func at(_ value: String) -> Date { ServerDate.parse(value)! }
private func plan(_ id: String, _ time: String, automatic: Bool = false, status: String = "AWAITING_CONFIRMATION", offset: Int = 0, channel: String = "messages") -> [String: Any] {
    ["id": id, "draftID": "d", "channel": channel, "recipient": "", "subject": "", "body": "", "scheduledAtUTC": time, "timeZoneID": "UTC",
     "status": status, "idempotencyKey": id, "automaticDelivery": automatic, "repeatYearly": false, "reminderOffset": offset]
}
private func moment(_ plans: [[String: Any]] = [], zone: String = "UTC", enabled: Bool = true, snoozed: String? = nil, settings: String? = nil, day: String = "2026-12-28") throws -> ImportantMoment {
    var raw: [String: Any] = ["id": "m", "type": "birthday", "title": "Birthday", "firstName": "", "phone": "", "email": "", "occurrenceDate": day, "nextOccurrence": day,
                              "timeZoneID": zone, "source": "manual", "sourceKey": "k", "yearly": false, "enabled": enabled,
                              "drafts": [["id": "d", "momentID": "m", "tone": "", "body": "", "personalContext": "", "status": "READY", "generationVersion": 1, "plans": plans]]]
    raw["snoozedUntil"] = snoozed; raw["festivalSettings"] = settings
    return try JSONDecoder().decode(ImportantMoment.self, from: JSONSerialization.data(withJSONObject: raw))
}
private let utc = TimeZone(identifier: "UTC")!
private func due(_ moments: [ImportantMoment], read: String?, now: String) -> Bool {
    MomentRefresh.isDue(moments, lastRead: read.map(at), now: at(now), timeZone: utc)
}

@Test func quietMomentsAreReadFourTimesAnHour() throws {
    let quiet = [try moment([plan("p", "2026-12-28T18:00:00Z")])]
    let start = at("2026-12-26T12:00:00Z")
    var last = start, reads = 0
    for minute in 1...60 {
        let now = start.addingTimeInterval(Double(minute) * 60)
        if MomentRefresh.isDue(quiet, lastRead: last, now: now, timeZone: utc) { reads += 1; last = now }
    }
    #expect(reads == 4)
    #expect(due(quiet, read: nil, now: "2026-12-26T12:00:00Z"))
    // A clock set back must not stop the readings.
    #expect(due(quiet, read: "2026-12-26T13:00:00Z", now: "2026-12-26T12:00:00Z"))
}

@Test func theClockReachingAMomentBringsItUpToDate() throws {
    // The time to send, and the hour before it.
    let send = [try moment([plan("p", "2026-12-26T12:05:00Z", offset: 60)])]
    #expect(!due(send, read: "2026-12-26T12:03:30Z", now: "2026-12-26T12:04:30Z"))
    #expect(due(send, read: "2026-12-26T12:04:30Z", now: "2026-12-26T12:05:00Z"))
    #expect(!due(send, read: "2026-12-26T12:05:00Z", now: "2026-12-26T12:06:00Z"))
    #expect(due(send, read: "2026-12-26T11:04:30Z", now: "2026-12-26T11:05:30Z"))
    // Midnight, here and where the moment is.
    #expect(due([], read: "2026-12-26T23:59:30Z", now: "2026-12-27T00:00:30Z"))
    #expect(due([try moment(zone: "Asia/Tokyo")], read: "2026-12-26T14:59:30Z", now: "2026-12-26T15:00:30Z"))
    #expect(!due([try moment()], read: "2026-12-26T14:59:30Z", now: "2026-12-26T15:00:30Z"))
    #expect(due([try moment(snoozed: "2026-12-26T12:05:00.000Z")], read: "2026-12-26T12:04:30Z", now: "2026-12-26T12:05:30Z"))
}

@Test func anAutomaticWishIsWatchedUntilItIsSent() throws {
    func sending(_ status: String, _ now: String) throws -> Bool {
        due([try moment([plan("p", "2026-12-26T12:00:00Z", automatic: true, status: status, channel: "email")])], read: "2026-12-26T12:01:00Z", now: now)
    }
    #expect(try sending("SCHEDULED", "2026-12-26T12:02:00Z"))
    #expect(try sending("SENDING", "2026-12-26T12:02:00Z"))
    #expect(try !sending("SENT", "2026-12-26T12:02:00Z"))
    #expect(try !sending("SCHEDULED", "2026-12-26T12:11:00Z"))
}

@Test func remindersListWhatIsStillAhead() throws {
    let now = at("2026-12-26T12:00:00Z")
    let reminders = MomentReminder.upcoming([try moment([
        plan("late", "2026-12-27T12:00:00Z", offset: 60), plan("soon", "2026-12-26T12:30:00Z", offset: 60, channel: "copy"),
        plan("gone", "2026-12-26T11:00:00Z"), plan("sent", "2026-12-28T11:00:00Z", status: "SENT"),
        plan("automatic", "2026-12-29T11:00:00Z", automatic: true, status: "SCHEDULED"),
    ])], now: now)
    #expect(reminders == [
        MomentReminder(id: "soon", date: at("2026-12-26T12:30:00Z"), body: "Your wish is ready. Open Nexdo to send it."),
        MomentReminder(id: "late", date: at("2026-12-27T11:00:00Z"), body: "Your scheduled wish is due in one hour."),
        MomentReminder(id: "late", date: at("2026-12-27T12:00:00Z"), body: "Your wish is ready. Open Nexdo, then tap Send in Messages."),
    ])
    #expect(MomentReminder.upcoming([try moment([plan("p", "2026-12-27T12:00:00Z")], enabled: false)], now: now).isEmpty)
    #expect(reminders[0].signature(owner: "a") != reminders[0].signature(owner: "b"))
    #expect(reminders[1].signature(owner: "a") != reminders[2].signature(owner: "a"))
}
