import Foundation
import Testing
@testable import NexdoCore

private func page(_ ids: [String], next: String?) -> ExecutionPage {
    ExecutionPage(aiUsage: nil, analytics: nil, counts: ["waiting": ids.count],
                  items: ids.map { id in
                      .init(id: id, agent: "email", taskId: id, title: "Test", detail: "",
                            category: "waiting", createdAt: "", taskAvailable: false, reviewUrl: nil)
                  }, nextCursor: next)
}

@Test func olderExecutionsAppendAcrossOverlappingPages() {
    let initial = page(["a", "b"], next: "first")
    let more = initial.appending(page(["b", "c", "c"], next: "second"))
    #expect(more.nextCursor == "second")
    let last = more.appending(page(["d"], next: nil))
    #expect(last.items.map(\.id) == ["a", "b", "c", "d"])
    #expect(last.counts == initial.counts)
    #expect(last.nextCursor == nil)
}

@Test func repeatedExecutionCursorStopsLoading() {
    let initial = page(["a"], next: "cursor")
    #expect(initial.appending(page(["a"], next: "cursor")).nextCursor == nil)
}

@Test func calendarMutationPreservesUnrelatedRows() throws {
    func event(_ id: String, _ title: String) -> CalendarEvent {
        CalendarEvent(id: id, title: title, startAt: "2026-12-19T18:00:00Z", endAt: "2026-12-19T19:00:00Z",
                      allDay: false, notes: nil, location: nil, timeZone: "UTC", source: nil,
                      connectionId: nil, completedAt: nil)
    }
    let task = NexdoTask(id: "a", title: "Task", status: "PLANNED", priority: "NORMAL",
                         durationMin: 15, notes: nil, startAt: nil, dueAt: nil)
    let initial = Agenda(timeZone: "UTC", range: .init(days: ["2026-12-19"]), tasks: [task],
                         events: [event("a", "Before"), event("b", "Keep")], overdue: [task])
    let updated = initial.replacingEvent(id: "a", with: event("a", "After"))
    #expect(updated.events.map(\.title) == ["Keep", "After"])
    let deleted = updated.replacingEvent(id: "a", with: nil)
    #expect(deleted.events.map(\.id) == ["b"])
    #expect(deleted.tasks.map(\.id) == ["a"])
    #expect(deleted.overdue.map(\.id) == ["a"])
}
