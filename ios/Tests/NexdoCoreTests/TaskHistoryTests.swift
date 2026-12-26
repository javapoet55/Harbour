import Foundation
import Testing
@testable import NexdoCore

private func task(_ id: String, _ status: String = "COMPLETED", due: String? = nil, title: String = "Task") -> NexdoTask {
    NexdoTask(id: id, title: title, status: status, priority: "NORMAL", durationMin: 30, notes: nil, startAt: nil, dueAt: due)
}
private func state(_ total: Int, _ latest: String? = "2026-12-20T10:00:00.000Z", labels: String = "a") -> TaskHistoryState {
    TaskHistoryState(total: total, latest: latest, labels: labels)
}

@Test func mergedTasksKeepTheOrderOfTheCompleteList() {
    // As the server's complete list sorts them: status, then deadline, undated last, ties as received.
    let complete = [task("x", "CANCELLED", due: "2026-12-01T00:00:00.000Z"), task("c1", due: "2026-11-01T00:00:00.000Z"), task("c2", due: "2026-12-01T00:00:00.000Z"), task("c3"),
                    task("i", "INBOX"), task("w", "IN_PROGRESS", due: "2026-12-02T00:00:00.000Z"),
                    task("p1", "PLANNED", due: "2026-12-01T00:00:00.000Z"), task("p2", "PLANNED", due: "2026-12-03T00:00:00.000Z"), task("p3", "PLANNED"), task("p4", "PLANNED")]
    let open = complete.filter { !["COMPLETED", "CANCELLED"].contains($0.status) }
    // History arrives most recently changed first, whatever its deadlines.
    let history = ["c3", "x", "c2", "c1"].map { id in complete.first { $0.id == id }! }
    #expect(TaskList.merged(active: open, history: history).map(\.id) == complete.map(\.id))
    #expect(TaskList.finished(complete).map(\.id) == ["x", "c1", "c2", "c3"])
}

@Test func reopenedTasksLeaveTheHistory() {
    let merged = TaskList.merged(active: [task("a", "PLANNED")], history: [task("a"), task("b")])
    #expect(merged.map(\.id) == ["b", "a"])
    #expect(merged.map(\.status) == ["COMPLETED", "PLANNED"])
}

@Test func historyIsTrustedOnlyWhenItAddsUp() {
    #expect(TaskHistory(reading: [task("a"), task("b"), task("b")], active: [], state: state(2)).state == state(2))
    #expect(TaskHistory(reading: [task("a")], active: [], state: state(2)).state == nil)
    #expect(TaskHistory(reading: [], active: [], state: state(0, nil)).state == state(0, nil))
}

@Test func changesSinceUpdateTheHistory() throws {
    let saved = TaskHistory(reading: [task("a", title: "Old"), task("b"), task("c")], active: [], state: state(3))
    // "a" was renamed, "d" finished and "c" reopened: three again, and the newer row wins.
    let now = state(3, "2026-12-21T10:00:00.000Z")
    let updated = try #require(saved.updated(with: [task("d"), task("a", title: "New")], active: ["c"], state: now))
    #expect(updated.tasks.map(\.id) == ["d", "a", "b"])
    #expect(updated.tasks[1].title == "New")
    #expect(updated.state == now)
}

@Test func onlyACompleteReadingExplainsDeletionsAndRenamedLabels() {
    let saved = TaskHistory(reading: [task("a"), task("b"), task("c")], active: [], state: state(3))
    #expect(saved.updated(with: [], active: [], state: state(2)) == nil)
    // One deleted while another finished leaves the total as it was, and still does not add up.
    #expect(saved.updated(with: [task("d")], active: [], state: state(3, "2026-12-21T10:00:00.000Z")) == nil)
    #expect(saved.updated(with: [], active: [], state: state(3, labels: "b")) == nil)
    let doubtful = TaskHistory(reading: [task("a")], active: [], state: state(2))
    #expect(doubtful.updated(with: [task("b")], active: [], state: state(2)) == nil)
}

@Test func taskListsDecodeWithAndWithoutHistory() throws {
    func read(_ json: String) throws -> TasksResponse { try JSONDecoder().decode(TasksResponse.self, from: Data(json.utf8)) }
    #expect(try read(#"{"tasks":[],"timeZone":"UTC"}"#).history == nil)
    let page = try read(#"{"tasks":[],"history":{"total":4,"latest":null,"labels":"0a"},"nextCursor":"x_y"}"#)
    #expect(page.history == TaskHistoryState(total: 4, latest: nil, labels: "0a"))
    #expect(page.nextCursor == "x_y")
    #expect(try read(#"{"tasks":[],"history":{"total":0,"latest":null,"labels":""},"nextCursor":null}"#).nextCursor == nil)
}

@Test func agendasAreComparedOnTheDaysTheyShare() {
    func event(_ id: String, _ start: String, _ end: String, title: String = "Event") -> CalendarEvent {
        CalendarEvent(id: id, title: title, startAt: start, endAt: end, allDay: false, notes: nil, location: nil, timeZone: nil, source: nil, connectionId: nil, completedAt: nil)
    }
    func planned(_ id: String, _ start: String, status: String = "PLANNED") -> NexdoTask {
        NexdoTask(id: id, title: "T", status: status, priority: "NORMAL", durationMin: 30, notes: nil, startAt: start, dueAt: nil)
    }
    func agenda(_ days: [String], _ tasks: [NexdoTask], _ events: [CalendarEvent], zone: String = "America/Los_Angeles") -> Agenda {
        Agenda(timeZone: zone, range: .init(days: days), tasks: tasks, events: events, overdue: [])
    }
    let shared = [event("trip", "2026-12-18T18:00:00Z", "2026-12-21T18:00:00Z"), event("lunch", "2026-12-20T20:00:00Z", "2026-12-20T21:00:00Z")]
    let one = agenda(["2026-12-20"], [planned("a", "2026-12-20T18:00:00Z")], shared)
    let five = agenda(["2026-12-20", "2026-12-21", "2026-12-22"], [planned("b", "2026-12-22T18:00:00Z"), planned("a", "2026-12-20T18:00:00Z")],
                      shared.reversed() + [event("later", "2026-12-22T18:00:00Z", "2026-12-22T19:00:00Z")])
    #expect(one.agrees(with: five) == true)
    #expect(five.agrees(with: one) == true)
    // 7:30 pm in Los Angeles is already the next day in UTC and still belongs to the 20th.
    #expect(one.agrees(with: agenda(five.range.days, five.tasks, five.events + [event("evening", "2026-12-21T03:30:00Z", "2026-12-21T04:00:00Z")])) == false)
    #expect(one.agrees(with: agenda(five.range.days, [planned("a", "2026-12-20T18:00:00Z", status: "COMPLETED")], shared)) == false)
    #expect(one.agrees(with: agenda(five.range.days, five.tasks, [shared[0], event("lunch", "2026-12-20T20:00:00Z", "2026-12-20T21:00:00Z", title: "Moved")])) == false)
    #expect(one.agrees(with: agenda(five.range.days, five.tasks, five.events, zone: "UTC")) == false)
    #expect(one.agrees(with: agenda(["2027-01-01"], [], [])) == nil)
    #expect(one.agrees(with: agenda([], [], [])) == nil)
}
