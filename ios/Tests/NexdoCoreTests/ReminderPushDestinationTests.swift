import XCTest
import NexdoCore

final class ReminderPushDestinationTests: XCTestCase {
    func testRoutes() {
        let owner = String(repeating: "a", count: 64)
        XCTAssertEqual(ReminderPushDestination(remote: "reminder", kind: "task", itemID: "task_1", owner: owner)?.path, "/api/tasks/task_1")
        XCTAssertEqual(ReminderPushDestination(remote: "reminder", kind: "event", itemID: "event-1", owner: owner)?.path, "/api/calendar/events/event-1")
        XCTAssertNil(ReminderPushDestination(remote: "notification", kind: "task", itemID: "task_1", owner: owner))
        XCTAssertNil(ReminderPushDestination(remote: "reminder", kind: "task", itemID: "../other", owner: owner))
        XCTAssertNil(ReminderPushDestination(remote: "reminder", kind: "event", itemID: "event-1", owner: "wrong"))
        XCTAssertNil(ReminderPushDestination(remote: "reminder", kind: "shopping", itemID: "event-1", owner: owner))
    }
}
