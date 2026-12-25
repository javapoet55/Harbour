import Foundation
import Testing
@testable import NexdoCore

@Test func manualEventPreservesLengthWhenMovingAndChangingDays() throws {
    let late = try #require(ServerDate.parse("2026-12-26T07:45:00Z"))
    var event = ManualEventSchedule(start: late)
    #expect(event.minutes == 30)
    #expect(event.end == ServerDate.parse("2026-12-26T08:15:00Z"))
    for minutes in [15, 60, 45, 30] {
        event.selectDuration(minutes)
        event.moveStart(to: late.addingTimeInterval(3600))
        #expect(event.end.timeIntervalSince(event.start) == Double(minutes * 60))
    }
    event.end = event.start
    #expect(!event.isValid)
    event.selectDuration(7 * 1440)
    #expect(event.isValid)
    event.selectDuration(7 * 1440 + 1)
    #expect(!event.isValid)
}

@Test func eventDayCardUsesLocalDayAndExclusiveAllDayEnd() throws {
    let zone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let start = "2026-12-25T08:00:00Z"
    let end = "2026-12-26T08:00:00Z"
    let day = try #require(EventDayCard(startAt: start, endAt: end, allDay: true, zone: zone))
    #expect(day.range == "All day")
    #expect(!day.date.contains(" – "))
    let midnight = try #require(EventDayCard(startAt: "2026-12-26T07:30:00Z", endAt: end, allDay: false, zone: zone))
    #expect(midnight.day == day.day)
    #expect(midnight.date.contains(" – "))
    #expect(midnight.range != day.range)
    #expect(EventDayCard(startAt: "bad", endAt: end, allDay: false, zone: zone) == nil)
}

@Test func calendarKeywordSearchHandlesCaseAccentsAndWhitespace() {
    #expect(CalendarSearch.matches("Café with Alex", query: " CAFE \n"))
    #expect(CalendarSearch.matches("Call roofing company", query: "roofing"))
    #expect(CalendarSearch.matches("Team meeting", query: "  \n"))
    #expect(!CalendarSearch.matches("Team meeting", query: "dentist"))
}

@Test func calendarWeekCrossesYearAndUsesMonday() {
    let dates = CalendarDates(timeZone: "America/Los_Angeles")
    let week = dates.week(ServerDate.parse("2027-01-01T20:00:00Z")!)
    #expect(week.map(dates.key) == ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"])
}
@Test func monthIncludesAdjacentDaysAndSixWeekMonths() {
    let dates = CalendarDates(timeZone: "Asia/Kolkata")
    let september = dates.month(ServerDate.parse("2026-09-07T12:00:00Z")!)
    #expect(september.count == 35)
    #expect(dates.key(september.first!) == "2026-08-30")
    #expect(dates.key(september.last!) == "2026-10-03")
    #expect(dates.month(ServerDate.parse("2026-08-15T12:00:00Z")!).count == 42)
    #expect(dates.month(ServerDate.parse("2028-02-15T12:00:00Z")!).contains { dates.key($0) == "2028-02-29" })
}
@Test func calendarArithmeticSurvivesDST() {
    let dates = CalendarDates(timeZone: "America/Los_Angeles")
    let start = ServerDate.parse("2026-03-08T08:00:00Z")!
    let next = dates.addingDays(1, to: start)
    #expect(dates.key(next) == "2026-03-09")
    #expect(next.timeIntervalSince(start) == 23 * 3600)
    #expect(Set(dates.week(start).map(dates.key)).count == 7)
}
@Test func taskAppearsOnScheduledDayAndSeparateDeadline() {
    let dates = CalendarDates(timeZone: "America/Los_Angeles")
    var task = NexdoTask(id: "test", title: "Test", status: "PLANNED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T16:00:00Z", dueAt: "2026-09-09T01:00:00Z")
    #expect(dates.taskOccurs(task, on: ServerDate.parse("2026-09-07T12:00:00Z")!))
    #expect(dates.taskOccurs(task, on: ServerDate.parse("2026-09-08T12:00:00Z")!))
    #expect(!dates.taskOccurs(task, on: ServerDate.parse("2026-09-09T12:00:00Z")!))
    task = NexdoTask(id: "test", title: "Test", status: "COMPLETED", priority: "NORMAL", durationMin: 30, notes: nil, startAt: "2026-09-07T16:00:00Z", dueAt: nil)
    #expect(!dates.taskOccurs(task, on: ServerDate.parse("2026-09-07T12:00:00Z")!))
}

@Test func todayWindowChangesAtAccountMidnightWithoutAnAgendaReload() {
    let zone = "America/Los_Angeles"
    let dates = CalendarDates(timeZone: zone)
    let before = ServerDate.parse("2026-09-10T06:59:59Z")!
    let after = before.addingTimeInterval(1)
    let old = NexdoTask(id: "a", title: "Old", status: "PLANNED", priority: "NORMAL",
                        durationMin: 30, notes: nil, startAt: nil, dueAt: "2026-09-10T06:59:59Z")
    let next = NexdoTask(id: "b", title: "New", status: "PLANNED", priority: "NORMAL",
                         durationMin: 30, notes: nil, startAt: "2026-09-10T07:00:00Z", dueAt: nil)
    func visible(_ date: Date) -> [String] {
        let days = dates.todayWindow(at: date, count: 1)
        return [old, next].filter { $0.todayPlacement(days: days, accountZone: zone) != nil }.map(\.id)
    }
    #expect(visible(before) == ["a"])
    #expect(visible(after) == ["b"])
    #expect(dates.todayWindow(at: after, count: 5).contains("2026-09-14"))
    #expect(dates.todayWindow(at: after, count: 3) == ["2026-09-10", "2026-09-11", "2026-09-12"])
    #expect(dates.todayWindow(at: ServerDate.parse("2026-11-01T07:00:00Z")!, count: 3) == ["2026-11-01", "2026-11-02", "2026-11-03"])
}

@Test func agendaTimestampFormatsPreserveFractionalSecondsOffsetsAndLocalDay() {
    let plain = ServerDate.parse("2026-09-10T06:59:59Z")!
    let fraction = ServerDate.parse("2026-09-09T23:59:59.123-07:00")!
    #expect(abs(fraction.timeIntervalSince(plain) - 0.123) < 0.001)
    #expect(ServerDate.day("2026-09-10T06:59:59Z", timeZone: "America/Los_Angeles") == "2026-09-09")
    #expect(ServerDate.parse("invalid") == nil)
}

@Test func todayRangeSwitchesKeepAllFiveHundredLocalDeadlines() {
    let zone = "America/Los_Angeles"
    let dates = CalendarDates(timeZone: zone)
    let start = ServerDate.parse("2026-09-10T06:59:00Z")!
    let rows = (0..<500).map { i in
        NexdoTask(id: String(i), title: "Deadline", status: "PLANNED", priority: "NORMAL",
                  durationMin: 30, notes: nil, startAt: nil,
                  dueAt: dates.addingDays(i % 5, to: start).ISO8601Format())
    }
    let elapsed = ContinuousClock().measure {
        for count in [1, 3, 5, 1, 3, 5] {
            let days = dates.todayWindow(at: start, count: count)
            let times = rows.compactMap { $0.todayPlacement(days: days, accountZone: zone) }
                .compactMap { ServerDate.parse($0.timestamp) }.sorted()
            #expect(times.count == count * 100)
            #expect(times.last == dates.addingDays(count - 1, to: start))
        }
    }
    print("500 deadlines across six Today range switches took \(elapsed)")
}
