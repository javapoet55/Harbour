import Foundation
import UserNotifications

/// How often Important Moments are read and their reminders scheduled: `bash ios/scripts/check-moments.sh`.
@MainActor final class NotificationCentreDouble {
    static let shared = NotificationCentreDouble()
    static func current() -> NotificationCentreDouble { shared }
    struct Settings { var authorizationStatus: UNAuthorizationStatus }
    struct Delivered { let request: UNNotificationRequest }
    var status = UNAuthorizationStatus.authorized, pending: [UNNotificationRequest] = [], delivered: [Delivered] = []
    var added = 0, removed = 0
    func notificationSettings() async -> Settings { Settings(authorizationStatus: status) }
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool { true }
    func pendingNotificationRequests() async -> [UNNotificationRequest] { pending }
    func deliveredNotifications() async -> [Delivered] { delivered }
    func add(_ request: UNNotificationRequest) async throws { added += 1; pending.removeAll { $0.identifier == request.identifier }; pending.append(request) }
    func removePendingNotificationRequests(withIdentifiers ids: [String]) { removed += ids.count; pending.removeAll { ids.contains($0.identifier) } }
    func removeDeliveredNotifications(withIdentifiers ids: [String]) { delivered.removeAll { ids.contains($0.request.identifier) } }
    func forget() { added = 0; removed = 0 }
}
enum TaskActionServiceError: Error { case notificationsDenied }
enum TaskActionCoordinator { static func ownerKey(_ id: String) -> String { "key-" + id } }
@MainActor final class ManageFestivalModel { init(group: MomentDisplayGroup, store: ImportantMomentsStore) {} }

private final class Moments: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var plans: [(id: String, date: Date)] = []
    nonisolated(unsafe) static var reads = 0
    nonisolated(unsafe) static var failing = false
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.reads += 1
        let format = ISO8601DateFormatter()
        let plans: [[String: Any]] = Self.plans.map { ["id": $0.id, "draftID": "d", "channel": "copy", "recipient": "", "subject": "", "body": "", "scheduledAtUTC": format.string(from: $0.date), "timeZoneID": "UTC",
            "status": "AWAITING_CONFIRMATION", "idempotencyKey": $0.id, "automaticDelivery": false, "repeatYearly": false, "reminderOffset": 0] }
        let moment: [String: Any] = ["id": "m", "type": "birthday", "title": "Birthday", "firstName": "", "phone": "", "email": "", "occurrenceDate": "2099-01-01", "nextOccurrence": "2099-01-01", "timeZoneID": "UTC", "source": "manual", "sourceKey": "k",
            "yearly": false, "enabled": true, "drafts": [["id": "d", "momentID": "m", "tone": "", "body": "", "personalContext": "", "status": "READY", "generationVersion": 1, "plans": plans]]]
        let value: [String: Any] = ["moments": [moment], "emailConfigured": false, "automaticEmailEnabled": false]
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Self.failing ? 503 : 200, httpVersion: "HTTP/1.1", headerFields: [:])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: value))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main struct MomentStoreChecks {
    static func expect(_ condition: @autoclosure () -> Bool, _ message: String) { precondition(condition(), message) }
    @MainActor static func main() async throws {
        let centre = NotificationCentreDouble.shared
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Moments.self]
        let store = ImportantMomentsStore(api: try APIClient(baseURL: URL(string: "https://nexdo.test")!, configuration: configuration))
        let now = Date(), hour = 3600.0
        Moments.plans = [("one", now.addingTimeInterval(30 * hour)), ("two", now.addingTimeInterval(31 * hour)), ("three", now.addingTimeInterval(32 * hour))]
        await store.activate("qa")
        expect(Moments.reads == 1 && centre.added == 3 && centre.pending.count == 3, "Signing in did not schedule the reminders")

        // An hour with the app open and nothing happening. Midnight, which is a reason to read, is kept out of it.
        Moments.reads = 0; centre.forget()
        let day = MomentDates.day(now, zone: "UTC"), local = MomentDates.day(now, zone: TimeZone.current.identifier)
        for minute in 1...14 {
            let later = now.addingTimeInterval(Double(minute) * 60)
            guard MomentDates.day(later, zone: "UTC") == day, MomentDates.day(later, zone: TimeZone.current.identifier) == local else { break }
            await store.refreshIfDue(now: later)
        }
        expect(Moments.reads == 0, "Read \(Moments.reads) times in a quiet quarter of an hour")
        await store.refreshIfDue(now: now.addingTimeInterval(16 * 60))
        expect(Moments.reads == 1 && centre.added == 0 && centre.removed == 0, "An unchanged list was scheduled again")
        for _ in 0..<5 { await store.refresh() }
        print("  five more readings without a change: \(centre.added) scheduled, \(centre.removed) removed")
        expect(centre.added == 0 && centre.removed == 0, "An unchanged list was scheduled again")

        // A changed time, a permission withdrawn and granted again, and a change of account all reschedule.
        Moments.plans[0].date += hour
        await store.refresh()
        expect(centre.added == 3 && centre.pending.count == 3, "A new time was not scheduled")
        centre.status = .denied; await store.refresh()
        expect(centre.pending.isEmpty, "Reminders stayed after permission was withdrawn")
        centre.status = .authorized; await store.refresh()
        expect(centre.pending.count == 3, "Reminders did not come back with permission")
        await store.activate("other")
        expect(centre.pending.count == 3 && centre.pending.allSatisfy { $0.content.userInfo["momentOwner"] as? String == "key-other" }, "Reminders kept the old account")

        // A fired reminder leaves the pending list by itself: the rest are left alone and its banner is cleared.
        Moments.plans[1].date = Date().addingTimeInterval(1)
        await store.refresh()
        try await Task.sleep(for: .milliseconds(1200))
        let fired = centre.pending.first { $0.content.userInfo["momentID"] as? String == "two" }!
        centre.pending.removeAll { $0 === fired }; centre.delivered = [.init(request: fired)]
        centre.forget(); Moments.reads = 0
        await store.refreshIfDue()
        expect(Moments.reads == 1 && centre.added == 0 && centre.removed == 0 && centre.delivered.isEmpty && centre.pending.count == 2, "Passing a reminder rebuilt the others")

        // Other reminders take their places first, up to what iPhone allows.
        centre.pending += (0..<59).map { UNNotificationRequest(identifier: "nexdo.action.\($0)", content: UNNotificationContent(), trigger: nil) }
        await store.refresh()
        expect(centre.pending.count == 60 && store.error?.contains("Only the next 1 ") == true, "The limit was not kept: \(centre.pending.count)")

        // A failed reading is tried again the next minute.
        Moments.failing = true; await store.refresh(); Moments.reads = 0
        await store.refreshIfDue()
        expect(Moments.reads == 1 && store.error != nil, "A failed reading waited a quarter of an hour")
        await store.activate(nil)
        expect(!centre.pending.contains { $0.identifier.hasPrefix("nexdo.moment.") }, "Signing out left reminders behind")
        print("Moment store checks passed")
    }
}
